//! What `attome promote`, `attome config push` and `attome changeset` share:
//! planning a configuration folder as one changeset on a deployment, and
//! applying a plan to its end (its backup, the additions, then the
//! removals).

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Value, json};

use crate::cmd::config_cmd::{BUNDLE_FILE, OBJECTS_DIR, call, send};
use crate::cmd::login::Auth;

/// How long an apply, or the backup before it, may take before the command
/// stops waiting. The work goes on in the server.
const WAIT: Duration = Duration::from_secs(4 * 3600);
const POLL: Duration = Duration::from_secs(2);

// ── The folder ──────────────────────────────────────────────────────────────

/// A file name for an object's name: what a file system may refuse becomes
/// `%XX`. The file holds the real name.
fn file_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        if matches!(
            c,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '%'
        ) || c.is_control()
        {
            let mut bytes = [0u8; 4];
            for byte in c.encode_utf8(&mut bytes).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    if out.starts_with('.') || out.ends_with(['.', ' ']) {
        out.push('_');
    }
    out
}

/// The `.json` files under `dir`, in path order; none when it is absent.
fn json_files(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        if !dir.is_dir() {
            continue;
        }
        let entries =
            std::fs::read_dir(&dir).map_err(|error| format!("read {}: {error}", dir.display()))?;
        for entry in entries {
            let path = entry
                .map_err(|error| format!("read {}: {error}", dir.display()))?
                .path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|ext| ext == "json") {
                found.push(path);
            }
        }
    }
    found.sort();
    Ok(found)
}

fn write(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("create {}: {error}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    std::fs::write(path, text + "\n").map_err(|error| format!("write {}: {error}", path.display()))
}

/// Writes an exported configuration to `dir`: `bundle.json`, and one file
/// per model object under `objects/`, so a review sees one form per file. An
/// object file of an earlier pull the export no longer has is removed.
/// Answers how many objects it holds.
pub(crate) fn write_folder(dir: &Path, mut configuration: Value) -> Result<usize, String> {
    let objects = configuration
        .as_object_mut()
        .and_then(|map| map.remove("model_objects"))
        .and_then(|list| match list {
            Value::Array(items) => Some(items),
            _ => None,
        })
        .unwrap_or_default();
    write(&dir.join(BUNDLE_FILE), &configuration)?;
    let root = dir.join(OBJECTS_DIR);
    let mut written = BTreeSet::new();
    for object in &objects {
        let part = |key: &str| file_name(object[key].as_str().unwrap_or_default());
        let path = root
            .join(part("kind"))
            .join(part("app"))
            .join(part("name") + ".json");
        if !written.insert(path.to_string_lossy().to_lowercase()) {
            return Err(format!(
                "two objects would share the file {}: rename one of them",
                path.display()
            ));
        }
        write(&path, object)?;
    }
    for path in json_files(&root)? {
        if !written.contains(&path.to_string_lossy().to_lowercase()) {
            std::fs::remove_file(&path)
                .map_err(|error| format!("remove {}: {error}", path.display()))?;
        }
    }
    Ok(objects.len())
}

/// The configuration a folder holds, its object files put back.
pub(crate) fn read_folder(dir: &Path) -> Result<Value, String> {
    let read = |path: &Path| -> Result<Value, String> {
        let text = std::fs::read_to_string(path)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))
    };
    let mut configuration = read(&dir.join(BUNDLE_FILE))?;
    let mut objects = Vec::new();
    for path in json_files(&dir.join(OBJECTS_DIR))? {
        let object = read(&path)?;
        for key in ["kind", "app", "name", "schema_version", "doc"] {
            if object.get(key).is_none() {
                return Err(format!("{}: no `{key}`", path.display()));
            }
        }
        objects.push(object);
    }
    if !objects.is_empty() {
        configuration["model_objects"] = Value::Array(objects);
    }
    Ok(configuration)
}

// ── Plan ────────────────────────────────────────────────────────────────────

/// What a plan may do beyond adding and changing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Allow {
    /// `--allow-retire`: remove what the configuration does not have.
    pub removals: bool,
    /// `--replace-local`: replace what was changed on the target in an
    /// emergency window, or on a production target itself, and never pulled
    /// into the configuration.
    pub replace_local: bool,
}

/// Plans `configuration` as one changeset on the server. A dry run stores
/// nothing, so its plan cannot be applied.
pub(crate) async fn plan(
    url: &str,
    auth: &Auth,
    configuration: &Value,
    allow: Allow,
    dry_run: bool,
) -> Result<Value, String> {
    send(
        url,
        auth,
        reqwest::Method::POST,
        "/changesets/from-configuration",
        Some(json!({
            "configuration": configuration,
            "allow_removals": allow.removals,
            "replace_local_changes": allow.replace_local,
            "dry_run": dry_run,
        })),
    )
    .await
}

/// Whether the planned configuration is what the deployment already has.
pub(crate) fn is_empty(planned: &Value) -> bool {
    planned["changeset"].is_null()
}

/// Whether a plan made after an apply finds nothing left to do. Reference
/// records do not count: an export carries none, so a plan names them every
/// time and the apply finds them unchanged. Pure.
pub(crate) fn settled(planned: &Value) -> bool {
    operations(planned)
        .iter()
        .all(|(_, op)| op["action"] == "noop" || op["op"] == "upsert_record")
}

pub(crate) fn applicable(planned: &Value) -> bool {
    planned["plan"]["applicable"] == true
}

/// The planned operations, `(phase, operation)`.
fn operations(planned: &Value) -> Vec<(&str, &Value)> {
    planned["plan"]["changesets"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|changeset| changeset["phases"].as_array().into_iter().flatten())
        .flat_map(|phase| {
            let name = phase["phase"].as_str().unwrap_or_default();
            phase["operations"]
                .as_array()
                .into_iter()
                .flatten()
                .map(move |op| (name, op))
        })
        .collect()
}

/// A target as text: `{"entity":"deal","field":"code"}` is `deal.code`. Pure.
fn target_text(target: &Value) -> String {
    let parts: Vec<String> = target
        .as_object()
        .into_iter()
        .flatten()
        .map(|(_, value)| {
            value
                .as_str()
                .map_or_else(|| value.to_string(), str::to_owned)
        })
        .collect();
    parts.join(" / ")
}

/// One planned operation as a line. Pure.
fn line(op: &Value) -> String {
    format!(
        "  {} {}{}{}",
        op["op"].as_str().unwrap_or("?"),
        target_text(&op["target"]),
        if op["risky"] == true {
            "  [check this one]"
        } else {
            ""
        },
        op["undo_leaves"]
            .as_str()
            .map(|left| format!("  [undo: {left}]"))
            .unwrap_or_default()
    )
}

/// The most lines of one kind a summary prints.
const SUMMARY_LINES: usize = 40;

/// The one summary a person reads before a release: what is added or
/// changed, what is removed, what is left behind, what stops it. Pure.
pub(crate) fn summary(planned: &Value) -> String {
    if is_empty(planned) && planned["kept"].as_array().is_none_or(Vec::is_empty) {
        return "nothing to change: the deployment already has this configuration".to_owned();
    }
    let ops = operations(planned);
    let of = |phase: &str| -> Vec<&Value> {
        ops.iter()
            .filter(|(p, op)| *p == phase && op["action"] != "noop")
            .map(|(_, op)| *op)
            .collect()
    };
    let list = |title: &str, lines: Vec<String>, out: &mut Vec<String>| {
        if lines.is_empty() {
            return;
        }
        out.push(format!("{title} ({}):", lines.len()));
        let more = lines.len().saturating_sub(SUMMARY_LINES);
        out.extend(lines.into_iter().take(SUMMARY_LINES));
        if more > 0 {
            out.push(format!("  ... and {more} more"));
        }
    };
    let mut out = Vec::new();
    list(
        "Added or changed",
        of("expand").into_iter().map(line).collect(),
        &mut out,
    );
    list(
        "Removed",
        of("contract").into_iter().map(line).collect(),
        &mut out,
    );
    let mut blocked: Vec<String> = planned["plan"]["changesets"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|c| c["blocked"].as_array().into_iter().flatten())
        .map(|reason| format!("  {}", reason.as_str().unwrap_or("?")))
        .collect();
    blocked.extend(
        ops.iter()
            .filter(|(_, op)| op["action"] == "blocked")
            .map(|(_, op)| {
                format!(
                    "{}: {}",
                    line(op),
                    op["reason"].as_str().unwrap_or("blocked")
                )
            }),
    );
    list("Blocked", blocked, &mut out);
    let kept = |reason: &str| -> Vec<String> {
        planned["kept"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|kept| kept["reason"] == reason)
            .map(|kept| {
                format!(
                    "  {} {}",
                    kept["op"].as_str().unwrap_or("?"),
                    target_text(&kept["target"])
                )
            })
            .collect()
    };
    list(
        "Not in the folder and left as it is; --allow-retire removes it",
        kept("removal_not_allowed"),
        &mut out,
    );
    list(
        "Not in the folder and removed only by hand",
        kept("not_removable"),
        &mut out,
    );
    out.join("\n")
}

// ── Apply ───────────────────────────────────────────────────────────────────

/// How a status that ends reads, or `None` while it runs. Pure.
pub fn finished(status: &str) -> Option<Result<(), String>> {
    match status {
        "succeeded" | "adopted" | "ready" => Some(Ok(())),
        "planned" | "queued" | "claimed" | "applying" | "requested" | "running" => None,
        other => Some(Err(format!("ended {other}"))),
    }
}

/// Reads `path` until its `status` ends.
pub(crate) async fn wait(url: &str, auth: &Auth, path: &str, what: &str) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + WAIT;
    loop {
        let row = send(url, auth, reqwest::Method::GET, path, None).await?;
        match finished(row["status"].as_str().unwrap_or_default()) {
            Some(Ok(())) => return Ok(()),
            Some(Err(message)) => {
                return Err(format!(
                    "{what} {message}: {}",
                    row["error_message"].as_str().unwrap_or("no reason given")
                ));
            }
            None if tokio::time::Instant::now() >= deadline => {
                return Err(format!(
                    "{what} still runs after {} hours; follow it at {path}",
                    WAIT.as_secs() / 3600
                ));
            }
            None => tokio::time::sleep(POLL).await,
        }
    }
}

/// Asks the server for a backup and waits until it is made and checked.
/// Answers its id.
pub(crate) async fn back_up(url: &str, auth: &Auth) -> Result<String, String> {
    let backup = send(
        url,
        auth,
        reqwest::Method::POST,
        "/backups",
        Some(json!({})),
    )
    .await?;
    let id = backup["id"]
        .as_str()
        .ok_or("the server answered no backup id")?
        .to_owned();
    wait(url, auth, &format!("/backups/{id}"), "the backup").await?;
    Ok(id)
}

/// How a release stands when the command returns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Applied {
    /// Every phase is in place.
    Done { backup: Option<String> },
    /// The phase waits for approval; what follows it was not queued.
    WaitsForApproval {
        phase: &'static str,
        request: String,
    },
}

/// Applies `planned`: the additions first, then the removals once the
/// additions are in place. On the production profile the server is asked for
/// a backup first, and both phases run under it, unless `backup` names one.
pub(crate) async fn apply(
    url: &str,
    auth: &Auth,
    planned: &Value,
    backup: Option<String>,
    say: &dyn Fn(&str),
) -> Result<Applied, String> {
    let mut backup = backup;
    for (phase, key) in [("expand", "apply_ids"), ("contract", "contract_apply_ids")] {
        let ids = planned["plan"][key].as_array().cloned().unwrap_or_default();
        if ids.is_empty() {
            continue;
        }
        let request = |backup: &Option<String>| json!({ "apply_ids": ids, "phase": phase, "backup_ref": backup });
        let first = send(
            url,
            auth,
            reqwest::Method::POST,
            "/changesets/apply",
            Some(request(&backup)),
        )
        .await;
        let accepted = match first {
            // Only the server knows whether it needs one.
            Err(error) if backup.is_none() && error.contains("backup_ref_required") => {
                say("backing up the database first");
                backup = Some(back_up(url, auth).await?);
                send(
                    url,
                    auth,
                    reqwest::Method::POST,
                    "/changesets/apply",
                    Some(request(&backup)),
                )
                .await?
            }
            other => other?,
        };
        if accepted["approval_pending"] == true {
            return Ok(Applied::WaitsForApproval {
                phase,
                request: accepted["approval_request_id"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
            });
        }
        say(if phase == "expand" {
            "applying the additions and changes"
        } else {
            "applying the removals"
        });
        for id in ids.iter().filter_map(Value::as_str) {
            wait(url, auth, &format!("/changesets/ledger/{id}"), "the change").await?;
        }
    }
    Ok(Applied::Done { backup })
}

/// Checks a deployment after `planned` was applied: it is ready, the
/// entities the change touched can be read, and the customer tests pass.
/// Answers what is wrong; a check that cannot run is wrong too.
pub(crate) async fn check(url: &str, auth: &Auth, planned: &Value) -> Vec<String> {
    let mut problems = Vec::new();
    if let Err(error) = call(url, auth, reqwest::Method::GET, "/health/ready").await {
        problems.push(format!("it is not ready: {error}"));
    }
    let entities: BTreeSet<&str> = operations(planned)
        .iter()
        .filter(|(phase, op)| *phase == "expand" && op["action"] != "noop")
        .filter_map(|(_, op)| op["target"]["entity"].as_str())
        .collect();
    let gone: BTreeSet<&str> = operations(planned)
        .iter()
        .filter(|(_, op)| op["op"] == "retire_entity")
        .filter_map(|(_, op)| op["target"]["entity"].as_str())
        .collect();
    for entity in entities.difference(&gone) {
        let path = format!("/api/v1/{entity}?page_size=1");
        if let Err(error) = call(url, auth, reqwest::Method::GET, &path).await {
            problems.push(format!("reading {entity} failed: {error}"));
        }
    }
    match call(
        url,
        auth,
        reqwest::Method::POST,
        "/api/v1/admin/customer-tests/run-all",
    )
    .await
    {
        Ok(run) => problems.extend(
            run["results"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|result| result["passed"] != true)
                .map(|result| {
                    format!(
                        "customer test {} failed: {}",
                        result["name"].as_str().unwrap_or("?"),
                        result["failures"]
                    )
                }),
        ),
        Err(error) => problems.push(format!("the customer tests did not run: {error}")),
    }
    problems
}

impl Applied {
    /// One line for a person.
    pub(crate) fn line(&self) -> String {
        match self {
            Self::Done { backup: Some(id) } => format!("applied; the backup before it is {id}"),
            Self::Done { backup: None } => "applied".to_owned(),
            Self::WaitsForApproval { phase, request } => format!(
                "waiting: the {phase} phase needs a second administrator's approval (request \
                 {request})"
            ),
        }
    }

    pub(crate) fn json(&self) -> Value {
        match self {
            Self::Done { backup } => json!({ "status": "applied", "backup": backup }),
            Self::WaitsForApproval { phase, request } => json!({
                "status": "waits_for_approval", "phase": phase, "approval_request": request,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("attome-release-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).expect("a folder");
        dir
    }

    #[test]
    fn a_folder_holds_one_file_per_object_and_reads_back_the_same() {
        let dir = scratch();
        let configuration = json!({
            "format": "attome-bundle/v1",
            "entities": [],
            "model_objects": [
                { "kind": "form", "app": "customer", "name": "Deal: main", "schema_version": 1,
                  "doc": { "a": 1 } },
                { "kind": "page", "app": "customer", "name": "Home", "schema_version": 1,
                  "doc": {} },
            ],
        });
        assert_eq!(write_folder(&dir, configuration.clone()), Ok(2));
        assert!(
            dir.join("objects/form/customer/Deal%3A main.json")
                .is_file()
        );
        assert_eq!(read_folder(&dir), Ok(configuration.clone()));

        // An object that is gone takes its file with it.
        let mut fewer = configuration;
        fewer["model_objects"]
            .as_array_mut()
            .expect("objects")
            .truncate(1);
        assert_eq!(write_folder(&dir, fewer.clone()), Ok(1));
        assert_eq!(read_folder(&dir), Ok(fewer));
        std::fs::remove_dir_all(&dir).expect("removed");
    }

    #[test]
    fn an_object_file_without_its_name_is_refused() {
        let dir = scratch();
        write(&dir.join(BUNDLE_FILE), &json!({})).expect("bundle");
        write(&dir.join("objects/form/x.json"), &json!({ "kind": "form" })).expect("object");
        assert!(read_folder(&dir).is_err_and(|e| e.contains("no `app`")));
        std::fs::remove_dir_all(&dir).expect("removed");
    }

    #[test]
    fn the_summary_says_what_changes_what_goes_and_what_stops_it() {
        let planned = json!({
            "changeset": {},
            "plan": { "applicable": false, "changesets": [{ "blocked": ["module_off: x"], "phases": [
                { "phase": "expand", "operations": [
                    { "op": "add_field", "target": { "entity": "deal", "field": "code" }, "action": "create" },
                    { "op": "upsert_view", "target": { "entity": "deal", "view": "All" }, "action": "noop" },
                    { "op": "update_field", "target": { "entity": "deal", "field": "x" }, "action": "blocked",
                      "reason": "needs a plan", "risky": true },
                ] },
                { "phase": "contract", "operations": [
                    { "op": "retire_field", "target": { "entity": "deal", "field": "old" }, "action": "retire" },
                ] },
            ] }] },
            "kept": [{ "op": "role", "target": { "role": "Gone" }, "reason": "not_removable" }],
        });
        let text = summary(&planned);
        assert!(
            text.contains("Added or changed (2):\n  add_field deal / code"),
            "{text}"
        );
        assert!(
            text.contains("Removed (1):\n  retire_field deal / old"),
            "{text}"
        );
        assert!(text.contains("Blocked (2):\n  module_off: x"), "{text}");
        assert!(text.contains("needs a plan"), "{text}");
        assert!(
            text.contains("removed only by hand (1):\n  role Gone"),
            "{text}"
        );
        assert!(summary(&json!({ "changeset": null, "kept": [] })).starts_with("nothing"));
    }

    #[test]
    fn a_status_ends_only_when_it_ends() {
        assert_eq!(finished("succeeded"), Some(Ok(())));
        assert_eq!(finished("ready"), Some(Ok(())));
        assert_eq!(finished("applying"), None);
        assert_eq!(finished("requested"), None);
        assert!(matches!(finished("failed"), Some(Err(_))));
    }
}
