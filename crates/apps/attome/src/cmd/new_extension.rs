//! M17-T2: `attome new extension <name> --kind hook|job|webhook` — a Rust
//! crate for one extension, in the shape `attome dev` builds and uploads:
//! `Cargo.toml` (a `cdylib` for `wasm32-unknown-unknown`, and an `rlib` so
//! `cargo test` runs natively), `src/lib.rs`, `manifest.json` (its grants,
//! and a hook's stage) and a README.
//!
//! `src/lib.rs` keeps the extension's logic in one pure function, `decide`,
//! which the generated unit tests call, and the calling convention around
//! it (`attome_extension::runtime`): `alloc(len) -> ptr` for the host to
//! write the input into, and the kind's export (`on_record`, `on_job`,
//! `on_webhook`) taking `(ptr, len)` and answering the output's pointer and
//! length packed into one `i64`.
//!
//! - `hook`: called at `before_save` on accounts; refuses a new account
//!   with no name and trims the name it is given.
//! - `job`: given `{"kind": "job", "input": {"account_id", "website"}}`,
//!   answers the account update.
//! - `webhook`: given `{"kind": "webhook", "hook", "body": {"company",
//!   "website"}}`, answers a new account.
//!
//! Y10-T7: `--lang js` makes the same extension in JavaScript instead:
//! `src/index.js` holds `decide` and the WASI calling convention Javy
//! builds to (the input JSON on standard input, the answer on standard
//! output), `test/decide.test.js` checks `decide` with `node --test`, and
//! `attome dev` builds it with `javy build` on the developer's machine; the
//! server only loads the WebAssembly. `--lang ts` is refused: Javy takes one
//! JavaScript file. `[--dir <folder>]` (default: the name) must be new or
//! empty.

#![allow(
    clippy::print_stdout,
    reason = "a command-line command reports to standard output"
)]

use std::path::PathBuf;

use serde_json::{Value, json};

use crate::cmd::output::take_value;

const USAGE: &str = "usage: attome new extension <name> --kind hook|job|webhook \
                     [--lang rust|js] [--dir <folder>]";

/// The kinds of extension a project can be made for.
pub const KINDS: [&str; 3] = ["hook", "job", "webhook"];

/// A valid extension name: what `POST /api/v1/admin/extensions` accepts
/// (lower case letters, digits and `_`, starting with a letter, at most 63).
/// Pure.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// The kind's export, the manifest it starts with, its `decide`, its tests,
/// and what it answers when its input is not JSON.
struct KindTemplate {
    export: &'static str,
    manifest: Value,
    decide: &'static str,
    tests: &'static str,
    on_bad_input: &'static str,
    what: &'static str,
    /// Y10-T7: the same `decide`, its tests and its bad-input answer in
    /// JavaScript.
    js_decide: &'static str,
    js_tests: &'static str,
    js_on_bad_input: &'static str,
}

fn template(kind: &str) -> Option<KindTemplate> {
    Some(match kind {
        "hook" => KindTemplate {
            export: "on_record",
            manifest: json!({
                "entities": { "account": { "read": true, "write": true, "attributes": ["name"] } },
                "hooks": [ { "entity": "account", "stage": "before_save" } ],
            }),
            decide: r#"/// What the hook answers for one account write: a new account with no
/// name is refused, a name with spaces around it is trimmed, anything else
/// goes on. Pure, so `cargo test` checks it without the server.
pub fn decide(input: &Value) -> Value {
    let name = input["values"]["name"].as_str();
    let is_create = input["is_create"].as_bool().unwrap_or(false);
    match name {
        None | Some("") if is_create => json!({ "reject": "A new account needs a name." }),
        Some(name) if name.trim() != name => json!({ "change": { "name": name.trim() } }),
        _ => json!("continue"),
    }
}
"#,
            tests: r#"    #[test]
    fn a_new_account_without_a_name_is_refused() {
        let input = json!({ "stage": "before_save", "entity": "account", "is_create": true, "values": {} });
        assert_eq!(decide(&input), json!({ "reject": "A new account needs a name." }));
    }

    #[test]
    fn a_name_is_trimmed_and_a_clean_one_goes_on() {
        let input = json!({ "stage": "before_save", "entity": "account", "values": { "name": "  Acme " } });
        assert_eq!(decide(&input), json!({ "change": { "name": "Acme" } }));
        let clean = json!({ "stage": "before_save", "entity": "account", "values": { "name": "Acme" } });
        assert_eq!(decide(&clean), json!("continue"));
    }
"#,
            on_bad_input: r#"json!({ "reject": format!("the input is not JSON: {error}") })"#,
            what: "a record hook: called at `before_save` on accounts (manifest.json's `hooks`)",
            js_decide: r#"// What the hook answers for one account write: a new account with no
// name is refused, a name with spaces around it is trimmed, anything else
// goes on. Pure, so `node --test` checks it without the server.
function decide(input) {
  const name = input.values ? input.values.name : undefined;
  if (input.is_create && (name === undefined || name === null || name === "")) {
    return { reject: "A new account needs a name." };
  }
  if (typeof name === "string" && name.trim() !== name) {
    return { change: { name: name.trim() } };
  }
  return "continue";
}
"#,
            js_tests: r#"test("a new account without a name is refused", () => {
  const input = { stage: "before_save", entity: "account", is_create: true, values: {} };
  assert.deepEqual(decide(input), { reject: "A new account needs a name." });
});

test("a name is trimmed and a clean one goes on", () => {
  const input = { stage: "before_save", entity: "account", values: { name: "  Acme " } };
  assert.deepEqual(decide(input), { change: { name: "Acme" } });
  const clean = { stage: "before_save", entity: "account", values: { name: "Acme" } };
  assert.equal(decide(clean), "continue");
});
"#,
            js_on_bad_input: r#"{ reject: "the input is not JSON: " + error.message }"#,
        },
        "job" => KindTemplate {
            export: "on_job",
            manifest: json!({
                "entities": { "account": { "read": true, "write": true, "attributes": ["website"] } },
            }),
            decide: r#"/// What the job answers for its run: the server calls it with
/// `{"kind": "job", "input": ...}`, the input it was queued with (or its
/// schedule's). Given `{"account_id", "website"}` it sets the account's
/// website; with either missing it writes nothing. The server makes the
/// write as the user who queued the run, within the grants. Pure.
pub fn decide(run: &Value) -> Value {
    let input = &run["input"];
    match (input["account_id"].as_str(), input["website"].as_str()) {
        (Some(id), Some(website)) if !id.is_empty() && !website.is_empty() => json!({
            "records": [ { "entity": "account", "id": id, "values": { "website": website } } ]
        }),
        _ => json!("continue"),
    }
}
"#,
            tests: r#"    #[test]
    fn the_job_updates_the_account_it_is_given() {
        let run = json!({ "kind": "job", "input": { "account_id": "0190a0b0-0000-7000-8000-000000000001", "website": "https://acme.example" } });
        let answer = decide(&run);
        assert_eq!(answer["records"][0]["entity"], "account");
        assert_eq!(answer["records"][0]["values"]["website"], "https://acme.example");
    }

    #[test]
    fn a_job_without_an_account_writes_nothing() {
        let run = json!({ "kind": "job", "input": { "website": "https://acme.example" } });
        assert_eq!(decide(&run), json!("continue"));
    }
"#,
            on_bad_input: r#"{
            let _ = error;
            json!("continue")
        }"#,
            what: "a job: run on demand (`POST /api/v1/admin/extensions/<name>/jobs`) or on a \
                   `schedule` in manifest.json",
            js_decide: r#"// What the job answers for its run: the server calls it with
// `{"kind": "job", "input": ...}`, the input it was queued with (or its
// schedule's). Given `{"account_id", "website"}` it sets the account's
// website; with either missing it writes nothing. The server makes the
// write as the user who queued the run, within the grants. Pure.
function decide(run) {
  const input = run.input || {};
  const id = input.account_id;
  const website = input.website;
  if (typeof id === "string" && id !== "" && typeof website === "string" && website !== "") {
    return { records: [{ entity: "account", id, values: { website } }] };
  }
  return "continue";
}
"#,
            js_tests: r#"test("the job updates the account it is given", () => {
  const run = { kind: "job", input: { account_id: "0190a0b0-0000-7000-8000-000000000001", website: "https://acme.example" } };
  const answer = decide(run);
  assert.equal(answer.records[0].entity, "account");
  assert.equal(answer.records[0].values.website, "https://acme.example");
});

test("a job without an account writes nothing", () => {
  assert.equal(decide({ kind: "job", input: { website: "https://acme.example" } }), "continue");
});
"#,
            js_on_bad_input: r#""continue""#,
        },
        "webhook" => KindTemplate {
            export: "on_webhook",
            manifest: json!({
                "entities": { "account": { "write": true, "attributes": ["name", "website"] } },
            }),
            decide: r#"/// What the webhook answers for one event: the server calls it with
/// `{"kind": "webhook", "hook": <inbound hook name>, "body": <the event>}`
/// after the inbound hook's signature and replay checks. A body
/// `{"company", "website"}` makes a new account; one with no company writes
/// nothing. Pure.
pub fn decide(delivery: &Value) -> Value {
    let event = &delivery["body"];
    let Some(company) = event["company"].as_str().map(str::trim).filter(|c| !c.is_empty()) else {
        return json!("continue");
    };
    let mut values = serde_json::Map::new();
    values.insert("name".into(), json!(company));
    if let Some(website) = event["website"].as_str().filter(|w| !w.is_empty()) {
        values.insert("website".into(), json!(website));
    }
    json!({ "records": [ { "entity": "account", "values": values } ] })
}
"#,
            tests: r#"    #[test]
    fn an_event_with_a_company_creates_an_account() {
        let answer = decide(&json!({ "kind": "webhook", "hook": "crm_signup", "body": { "company": " Acme ", "website": "https://acme.example" } }));
        assert_eq!(answer["records"][0]["values"]["name"], "Acme");
        assert!(answer["records"][0].get("id").is_none(), "a create, not an update");
    }

    #[test]
    fn an_event_without_a_company_writes_nothing() {
        assert_eq!(decide(&json!({ "kind": "webhook", "hook": "crm_signup", "body": { "website": "x" } })), json!("continue"));
    }
"#,
            on_bad_input: r#"{
            let _ = error;
            json!("continue")
        }"#,
            what: "a webhook: called with an inbound hook's event whose handler is \
                   `{\"type\": \"extension\", \"name\": \"<name>\"}`",
            js_decide: r#"// What the webhook answers for one event: the server calls it with
// `{"kind": "webhook", "hook": <inbound hook name>, "body": <the event>}`
// after the inbound hook's signature and replay checks. A body
// `{"company", "website"}` makes a new account; one with no company writes
// nothing. Pure.
function decide(delivery) {
  const event = delivery.body || {};
  const company = typeof event.company === "string" ? event.company.trim() : "";
  if (company === "") {
    return "continue";
  }
  const values = { name: company };
  if (typeof event.website === "string" && event.website !== "") {
    values.website = event.website;
  }
  return { records: [{ entity: "account", values }] };
}
"#,
            js_tests: r#"test("an event with a company creates an account", () => {
  const answer = decide({ kind: "webhook", hook: "crm_signup", body: { company: " Acme ", website: "https://acme.example" } });
  assert.equal(answer.records[0].values.name, "Acme");
  assert.equal(answer.records[0].id, undefined, "a create, not an update");
});

test("an event without a company writes nothing", () => {
  assert.equal(decide({ kind: "webhook", hook: "crm_signup", body: { website: "x" } }), "continue");
});
"#,
            js_on_bad_input: r#""continue""#,
        },
        _ => return None,
    })
}

const LIB_RS: &str = r#"//! {{NAME}}: an Attome extension, {{WHAT}}.
//!
//! `decide` is the extension; the rest is the calling convention the server
//! uses for a plain WebAssembly module: it writes the input JSON into memory
//! `alloc` hands it, calls `{{EXPORT}}` with its place and length, and reads
//! the answer from the place and length packed into the returned `i64`.

use serde_json::{Value, json};

{{DECIDE}}
/// Room for the host to write `len` bytes of input into.
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: i32) -> i32 {
    let mut buffer = Vec::<u8>::with_capacity(usize::try_from(len).unwrap_or(0));
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr as i32
}

/// The export the server calls: the input at `ptr` (`len` bytes), the
/// answer's place in the high 32 bits of the result and its length in the
/// low 32. Every call runs in a fresh instance, so the answer is never freed.
#[unsafe(no_mangle)]
pub extern "C" fn {{EXPORT}}(ptr: i32, len: i32) -> i64 {
    // SAFETY: the host wrote exactly `len` bytes at `ptr`, a buffer `alloc`
    // returned for that length.
    let input = unsafe {
        std::slice::from_raw_parts(ptr as usize as *const u8, usize::try_from(len).unwrap_or(0))
    };
    let answer = match serde_json::from_slice::<Value>(input) {
        Ok(input) => decide(&input),
        Err(error) => {{ON_BAD_INPUT}},
    };
    let bytes = serde_json::to_vec(&answer).unwrap_or_else(|_| b"\"continue\"".to_vec());
    let out: &'static [u8] = bytes.leak();
    ((out.as_ptr() as usize as u32 as i64) << 32) | i64::from(out.len() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

{{TESTS}}}
"#;

/// Y10-T7: a JavaScript extension's `src/index.js`.
const INDEX_JS: &str = r#"// {{NAME}}: an Attome extension, {{WHAT}}.
//
// `decide` is the extension; the code under it is how the server calls a
// JavaScript extension built with Javy: the input JSON on standard input,
// the answer JSON on standard output. One file: Javy does not bundle
// imports.

{{DECIDE}}
// What the extension answers when its input is not JSON.
function onBadInput(error) {
  return {{ON_BAD_INPUT}};
}

function readInput() {
  const chunks = [];
  let total = 0;
  for (;;) {
    const buffer = new Uint8Array(4096);
    const read = Javy.IO.readSync(0, buffer);
    if (read === 0) {
      break;
    }
    chunks.push(buffer.subarray(0, read));
    total += read;
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return new TextDecoder().decode(all);
}

// Only under Javy: `node --test` loads this file for `decide` alone.
if (typeof Javy !== "undefined") {
  // Standard output carries the answer, so `console.log` writes to
  // standard error, which the extension's run log shows.
  console.log = console.error;
  let input;
  let answer;
  try {
    input = JSON.parse(readInput());
  } catch (error) {
    answer = onBadInput(error);
  }
  if (answer === undefined) {
    answer = decide(input);
  }
  Javy.IO.writeSync(1, new TextEncoder().encode(JSON.stringify(answer)));
}
"#;

/// Y10-T7: a JavaScript extension's `test/decide.test.js`.
const DECIDE_TEST_JS: &str = r#"// `decide`, checked with `node --test` without the server or Javy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const decide = new Function(`${source}\nreturn decide;`)();

{{TESTS}}"#;

/// Y10-T7: the JavaScript project's files, `(path, contents)`. Pure.
pub fn js_extension_project(name: &str, kind: &str) -> Result<Vec<(String, String)>, String> {
    if !valid_name(name) {
        return Err(format!(
            "{name} is not an extension name: lower case letters, digits and `_`, \
             starting with a letter, at most 63 characters"
        ));
    }
    let Some(t) = template(kind) else {
        return Err(format!("--kind is one of {}", KINDS.join(", ")));
    };
    let index_js = INDEX_JS
        .replace("{{NAME}}", name)
        .replace("{{WHAT}}", t.what)
        .replace("{{DECIDE}}", t.js_decide)
        .replace("{{ON_BAD_INPUT}}", t.js_on_bad_input);
    let test_js = DECIDE_TEST_JS.replace("{{TESTS}}", t.js_tests);
    let package = serde_json::to_string_pretty(&json!({
        "name": name,
        "version": "0.1.0",
        "private": true,
        "type": "module",
        "scripts": { "test": "node --test" },
    }))
    .unwrap_or_default()
        + "\n";
    let manifest = serde_json::to_string_pretty(&t.manifest).unwrap_or_default() + "\n";
    let readme = format!(
        "# {name}\n\n\
         An Attome extension in JavaScript: {what}.\n\n\
         - `src/index.js`: `decide` is the extension; the code under it reads the input from\n  \
         standard input and writes the answer to standard output, as Javy builds it.\n\
         - `manifest.json`: what it may touch (entities and attributes, secrets, hosts){hook}. An\n  \
         administrator approves these grants when the extension is published; it reaches nothing else.\n\n\
         ```\n\
         node --test                                  # the logic, in Node\n\
         attome dev . --once --target <deployment>    # build with Javy and upload a draft version\n\
         ```\n\n\
         `attome dev` runs `javy build src/index.js` (install Javy from\n\
         https://github.com/bytecodealliance/javy/releases and put `javy` on the PATH); the server\n\
         runs the WebAssembly it makes. Keep the extension in one file: Javy does not bundle imports.\n\
         `console.log` lines show in the run's log on the extensions screen; a thrown error shows\n\
         with its line (Javy names the file `function.mjs`: it is `src/index.js`).\n\
         `attome dev .` without `--once` rebuilds and uploads on every change. Test a draft with\n\
         `POST /api/v1/admin/extensions/{name}/versions/<v>/test`, then publish it.\n",
        what = t.what,
        hook = if kind == "hook" {
            ", and the stage it runs at"
        } else {
            ""
        },
    );
    Ok(vec![
        ("package.json".into(), package),
        ("src/index.js".into(), index_js),
        ("test/decide.test.js".into(), test_js),
        ("manifest.json".into(), manifest),
        ("README.md".into(), readme),
        (".gitignore".into(), "/target\n".into()),
    ])
}

/// The project's files, `(path, contents)`. Pure.
pub fn extension_project(name: &str, kind: &str) -> Result<Vec<(String, String)>, String> {
    if !valid_name(name) {
        return Err(format!(
            "{name} is not an extension name: lower case letters, digits and `_`, \
             starting with a letter, at most 63 characters"
        ));
    }
    let Some(t) = template(kind) else {
        return Err(format!("--kind is one of {}", KINDS.join(", ")));
    };
    let cargo_toml = format!(
        "[package]\nname = \"{name}\"\nversion = \"0.1.0\"\nedition = \"2024\"\npublish = false\n\n\
         [lib]\n# cdylib: the WebAssembly module; rlib: so `cargo test` runs natively.\n\
         crate-type = [\"cdylib\", \"rlib\"]\n\n\
         [dependencies]\nserde_json = \"1\"\n\n\
         [profile.release]\nopt-level = \"s\"\nlto = true\n\
         # Line tables only, so a failed run names its line in src/.\n\
         debug = \"line-tables-only\"\nstrip = \"none\"\n\n\
         # Its own workspace, so it builds wherever it is checked out.\n[workspace]\n"
    );
    let lib_rs = LIB_RS
        .replace("{{NAME}}", name)
        .replace("{{WHAT}}", t.what)
        .replace("{{EXPORT}}", t.export)
        .replace("{{DECIDE}}", t.decide)
        .replace("{{ON_BAD_INPUT}}", t.on_bad_input)
        .replace("{{TESTS}}", t.tests);
    let manifest = serde_json::to_string_pretty(&t.manifest).unwrap_or_default() + "\n";
    let readme = format!(
        "# {name}\n\n\
         An Attome extension: {what}.\n\n\
         - `src/lib.rs`: `decide` is the extension; the code under it is the calling convention.\n\
         - `manifest.json`: what it may touch (entities and attributes, secrets, hosts){hook}. An\n  \
         administrator approves these grants when the extension is published; it reaches nothing else.\n\n\
         ```\n\
         cargo test                                   # the logic, natively\n\
         rustup target add wasm32-unknown-unknown     # once\n\
         attome dev . --once --target <deployment>    # build and upload a draft version\n\
         ```\n\n\
         `attome dev .` without `--once` rebuilds and uploads on every change. Test a draft with\n\
         `POST /api/v1/admin/extensions/{name}/versions/<v>/test`, then publish it.\n",
        what = t.what,
        hook = if kind == "hook" {
            ", and the stage it runs at"
        } else {
            ""
        },
    );
    Ok(vec![
        ("Cargo.toml".into(), cargo_toml),
        ("src/lib.rs".into(), lib_rs),
        ("manifest.json".into(), manifest),
        ("README.md".into(), readme),
        (".gitignore".into(), "/target\n".into()),
    ])
}

/// `attome new extension …` (`args` after `new`).
pub fn run(args: &[String]) -> Result<(), String> {
    let mut args = args.to_vec();
    let dir = take_value(&mut args, "--dir")?;
    let kind = take_value(&mut args, "--kind")?;
    let lang = take_value(&mut args, "--lang")?;
    let [what, name] = args.as_slice() else {
        return Err(USAGE.to_owned());
    };
    if what != "extension" {
        return Err(USAGE.to_owned());
    }
    let js = match lang.as_deref() {
        None | Some("rust") => false,
        Some("js") => true,
        Some("ts") => {
            return Err(
                "Javy builds one JavaScript file, not TypeScript: use --lang js, or compile \
                 your TypeScript to one JavaScript file first"
                    .to_owned(),
            );
        }
        Some(other) => return Err(format!("--lang is rust or js, not {other}")),
    };
    let Some(kind) = kind else {
        return Err(USAGE.to_owned());
    };
    let files = if js {
        js_extension_project(name, &kind)?
    } else {
        extension_project(name, &kind)?
    };
    let dir = PathBuf::from(dir.unwrap_or_else(|| name.clone()));
    if std::fs::read_dir(&dir).is_ok_and(|mut entries| entries.next().is_some()) {
        return Err(format!("{} exists and is not empty", dir.display()));
    }
    for (path, contents) in &files {
        let path = dir.join(path);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        std::fs::write(&path, contents).map_err(|e| format!("write {}: {e}", path.display()))?;
    }
    println!(
        "wrote a {kind} extension in {} ({} files); `{}` there, then `attome dev .`",
        dir.display(),
        files.len(),
        if js { "node --test" } else { "cargo test" }
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file<'a>(files: &'a [(String, String)], path: &str) -> &'a str {
        &files.iter().find(|(p, _)| p == path).unwrap().1
    }

    #[test]
    fn every_kind_makes_a_project_attome_dev_builds() {
        for kind in KINDS {
            let files = extension_project("erp_sync", kind).unwrap();
            let cargo = file(&files, "Cargo.toml");
            assert_eq!(
                crate::cmd::dev::package_name(cargo).as_deref(),
                Some("erp_sync")
            );
            assert!(cargo.contains("crate-type = [\"cdylib\", \"rlib\"]"));
            let lib = file(&files, "src/lib.rs");
            let export = template(kind).unwrap().export;
            assert!(lib.contains(&format!(
                "pub extern \"C\" fn {export}(ptr: i32, len: i32) -> i64"
            )));
            assert!(lib.contains("pub extern \"C\" fn alloc(len: i32) -> i32"));
            assert!(lib.contains("pub fn decide("));
            assert!(lib.contains("#[test]"));
            assert!(!lib.contains("{{"), "every placeholder is filled: {kind}");
            let manifest: attome_extension::Grants =
                serde_json::from_str(file(&files, "manifest.json")).unwrap();
            assert!(
                attome_extension::grants::check(&manifest).is_empty(),
                "{kind}: {:?}",
                attome_extension::grants::check(&manifest)
            );
            assert!(file(&files, "README.md").contains("attome dev ."));
        }
    }

    #[test]
    fn the_exports_are_the_ones_the_server_calls() {
        assert_eq!(
            template("hook").unwrap().export,
            attome_extension::HOOK_EXPORT
        );
        assert_eq!(
            template("job").unwrap().export,
            attome_extension::kinds::JOB_EXPORT
        );
        assert_eq!(
            template("webhook").unwrap().export,
            attome_extension::kinds::WEBHOOK_EXPORT
        );
    }

    #[test]
    fn a_bad_name_kind_or_language_is_refused() {
        assert!(extension_project("ErpSync", "hook").is_err());
        assert!(extension_project("erp-sync", "hook").is_err());
        assert!(extension_project("erp_sync", "trigger").is_err());
        let args: Vec<String> = ["extension", "x", "--kind", "job", "--lang", "ts"]
            .into_iter()
            .map(String::from)
            .collect();
        let ts = run(&args);
        assert!(ts.unwrap_err().contains("--lang js"));
    }

    /// Y10-T7: each scaffold built by the real Javy and run by the server's
    /// own runtime, with a deployment's default limits. `ATTOME_JAVY` names
    /// the Javy command (CI installs a pinned one); without it this prints
    /// SKIP.
    #[test]
    fn javy_builds_every_scaffold_and_the_runtime_runs_it() {
        let Some(javy) = std::env::var_os("ATTOME_JAVY") else {
            println!("SKIP: ATTOME_JAVY names no Javy command");
            return;
        };
        let runtime = attome_extension::Runtime::shared().unwrap();
        let limits = attome_extension::Limits::default();
        let id = "0190a0b0-0000-7000-8000-000000000001";
        for (kind, calls) in [
            (
                "hook",
                vec![
                    (
                        json!({ "is_create": true, "values": {} }),
                        json!({ "reject": "A new account needs a name." }),
                    ),
                    (
                        json!({ "values": { "name": "  \u{0634}\u{0631}\u{0643}\u{0629} Acme " } }),
                        json!({ "change": { "name": "\u{0634}\u{0631}\u{0643}\u{0629} Acme" } }),
                    ),
                    (json!({ "values": { "name": "Acme" } }), json!("continue")),
                ],
            ),
            (
                "job",
                vec![(
                    json!({ "kind": "job", "input": { "account_id": id, "website": "https://acme.example" } }),
                    json!({ "records": [
                        { "entity": "account", "id": id, "values": { "website": "https://acme.example" } }
                    ] }),
                )],
            ),
            (
                "webhook",
                vec![(
                    json!({ "kind": "webhook", "hook": "crm_signup", "body": { "company": " Acme " } }),
                    json!({ "records": [ { "entity": "account", "values": { "name": "Acme" } } ] }),
                )],
            ),
        ] {
            let folder = std::env::temp_dir().join(format!("attome-javy-{}", uuid::Uuid::now_v7()));
            for (path, text) in js_extension_project("erp_sync", kind).unwrap() {
                let path = folder.join(path);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, text).unwrap();
            }
            let built = crate::cmd::dev::javy_build(&javy, &folder, "erp_sync").unwrap();
            assert!(
                built.status.success(),
                "{kind}: {}",
                String::from_utf8_lossy(&built.stderr)
            );
            let wasm = std::fs::read(crate::cmd::dev::js_wasm_path(&folder, "erp_sync")).unwrap();
            let module = runtime.compile(&wasm).unwrap();
            let export = template(kind).unwrap().export;
            for (input, expected) in calls {
                let (answer, cost) = runtime.call_json_measured(
                    &module,
                    export,
                    input.to_string().as_bytes(),
                    &limits,
                );
                let answer = answer.unwrap_or_else(|e| panic!("{kind} {input}: {e} ({cost:?})"));
                let answer: Value = serde_json::from_slice(&answer).unwrap();
                assert_eq!(answer, expected, "{kind} {input}");
                println!("{kind}: {cost:?}");
            }
            let _ = std::fs::remove_dir_all(&folder);
        }

        // AE2-T4: `console.log` reaches the run's output, and a thrown error
        // names its line in `src/index.js`.
        let folder = std::env::temp_dir().join(format!("attome-javy-{}", uuid::Uuid::now_v7()));
        for (path, text) in js_extension_project("erp_sync", "hook").unwrap() {
            let path = folder.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let index = folder.join("src").join("index.js");
        let text = std::fs::read_to_string(&index).unwrap().replace(
            "function decide(input) {",
            "function decide(input) {\n  console.log(\"deciding\");\n  if (input.boom) {\n    null.boom();\n  }",
        );
        let boom_line = text
            .lines()
            .position(|l| l.contains("null.boom()"))
            .unwrap()
            + 1;
        std::fs::write(&index, &text).unwrap();
        let built = crate::cmd::dev::javy_build(&javy, &folder, "erp_sync").unwrap();
        assert!(
            built.status.success(),
            "{}",
            String::from_utf8_lossy(&built.stderr)
        );
        let wasm = std::fs::read(crate::cmd::dev::js_wasm_path(&folder, "erp_sync")).unwrap();
        let module = runtime.compile(&wasm).unwrap();
        let (answer, cost) = runtime.call_json_measured(
            &module,
            "on_record",
            json!({ "values": { "name": "Acme" } })
                .to_string()
                .as_bytes(),
            &limits,
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&answer.unwrap()).unwrap(),
            json!("continue")
        );
        assert_eq!(cost.output, ["deciding"]);
        assert!(cost.memory_peak_bytes > 0);
        let (answer, cost) = runtime.call_json_measured(
            &module,
            "on_record",
            json!({ "boom": true, "values": {} }).to_string().as_bytes(),
            &limits,
        );
        let error = answer.expect_err("the throw fails the run").to_string();
        let place = attome_extension::source_location(&error)
            .unwrap_or_else(|| panic!("no place in: {error} ({:?})", cost.output));
        assert_eq!(place.line as usize, boom_line, "{error}");
        println!("thrown: {error}");
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn every_kind_makes_a_javascript_project_javy_builds() {
        for kind in KINDS {
            let files = js_extension_project("erp_sync", kind).unwrap();
            let package: Value = serde_json::from_str(file(&files, "package.json")).unwrap();
            assert_eq!(package["name"], "erp_sync");
            let index = file(&files, "src/index.js");
            assert!(index.contains("function decide("), "{kind}");
            assert!(index.contains("Javy.IO.readSync(0, buffer)"));
            assert!(index.contains("Javy.IO.writeSync(1,"));
            assert!(index.contains("if (typeof Javy !== \"undefined\")"));
            assert!(!index.contains("{{"), "every placeholder is filled: {kind}");
            let tests = file(&files, "test/decide.test.js");
            assert!(tests.contains("test(\""), "{kind}");
            assert!(!tests.contains("{{"), "{kind}");
            let manifest: attome_extension::Grants =
                serde_json::from_str(file(&files, "manifest.json")).unwrap();
            assert!(
                attome_extension::grants::check(&manifest).is_empty(),
                "{kind}"
            );
            assert!(file(&files, "README.md").contains("javy build src/index.js"));
            assert_eq!(
                crate::cmd::dev::js_project_name(file(&files, "package.json")).as_deref(),
                Some("erp_sync")
            );
        }
    }
}
