//! A22-T2: `attome promote` moves a configuration folder to a named
//! environment, a target from `attome login` (T4-T1).
//!
//! ```text
//! attome promote --dir <dir> --to <target> [--copy <target>] [--at <rfc3339>]
//!                [--only <entity,...>] [--allow-retire] [--replace-local] [--report <file>]
//!                [--yes] [--confirm-target <name>]
//! ```
//!
//! It plans the difference between the folder and `--to` as one changeset
//! and prints one summary. Without `--yes` that is all it does. With it, it
//! refuses a blocked plan, applies the change to `--copy` first when one is
//! named (a masked copy of that environment, `attome scratch create`; a
//! failure there stops the promotion), waits until `--at`, and applies it to
//! `--to` (`cmd::release`): a production target backs up first and applies
//! nothing a person did not see planned. Without `--copy` the summary says
//! the change was not tested on a copy. `--report` writes what changed, the
//! copy's result and how the apply ended.
//!
//! A change made on a production target itself, or in an emergency window, that the
//! folder does not have blocks the plan: `attome config pull` it into the
//! folder, or replace it with `--replace-local`.
//!
//! After the apply it checks the target: the server is ready, nothing is left
//! to change, every entity the change touched can be read, and the customer
//! tests pass. A failure is reported with the command that takes the change
//! back (`attome promote undo`, [`super::promote_undo`]); nothing is undone
//! on its own.
//!
//! `--only` (A22-T3) promotes the named entities with their fields, the
//! entities their lookups need, their queries, views, relationships, rules
//! and state models, and the forms, pages and flows built on them, and
//! leaves everything else on the target alone. Environment variable values
//! never travel: each deployment keeps its own.

#![allow(
    clippy::print_stdout,
    reason = "a command-line command reports to standard output"
)]

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{Value, json};

use crate::cmd::login::{credentials, is_production};
use crate::cmd::release;

const USAGE: &str = "usage: attome promote --dir <dir> --to <target> [--copy <target>] [--at <rfc3339>] [--only <entity,...>] [--allow-retire] [--replace-local] [--report <file>] [--yes] [--confirm-target <name>]";

/// Whether a model object's document names one of `entities`. Pure.
fn names_entity(doc: &Value, entities: &BTreeMap<String, Value>) -> bool {
    match doc {
        Value::String(text) => text
            .strip_prefix("@entity:")
            .is_some_and(|name| entities.contains_key(name)),
        Value::Array(items) => items.iter().any(|v| names_entity(v, entities)),
        Value::Object(map) => map.values().any(|v| names_entity(v, entities)),
        _ => false,
    }
}

/// The configuration holding `only`, what their lookups need, and what is
/// built on them, marked partial. Pure.
pub fn select(bundle: &Value, only: &[String]) -> Result<Value, String> {
    let entities = bundle["entities"].as_array().cloned().unwrap_or_default();
    let named = |name: &str| {
        entities
            .iter()
            .find(|entity| entity["logicalname"] == name)
            .cloned()
    };
    let mut chosen: BTreeMap<String, Value> = BTreeMap::new();
    let mut waiting: Vec<String> = only.to_vec();
    while let Some(name) = waiting.pop() {
        if chosen.contains_key(&name) {
            continue;
        }
        let entity =
            named(&name).ok_or_else(|| format!("--only: no entity `{name}` in the bundle"))?;
        for attribute in entity["attributes"].as_array().into_iter().flatten() {
            if let Some(target) = attribute["lookup_entity"].as_str()
                && named(target).is_some()
            {
                waiting.push(target.to_owned());
            }
        }
        chosen.insert(name, entity);
    }
    let among = |list: &str, keep: &dyn Fn(&Value) -> bool| -> Value {
        Value::Array(
            bundle[list]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| keep(item))
                .cloned()
                .collect(),
        )
    };
    let has = |value: &Value| value.as_str().is_some_and(|name| chosen.contains_key(name));
    let mut selected = json!({
        "format": bundle["format"],
        "requires": bundle["requires"],
        "partial": true,
        "entities": chosen.values().collect::<Vec<_>>(),
        "queries": among("queries", &|query| has(&query["entity"])),
        "views": among("views", &|view| has(&view["entity"])),
        "relationships": among("relationships", &|relation| {
            has(&relation["entity_a"]) && has(&relation["entity_b"])
        }),
        "rules": among("rules", &|rule| has(&rule["entity_logicalname"])),
        "state_models": among("state_models", &|model| has(&model["entity_logicalname"])),
        "entity_settings": among("entity_settings", &|item| has(&item["entity"])),
        "model_objects": among("model_objects", &|object| names_entity(&object["doc"], &chosen)),
    });
    for key in ["name", "version"] {
        if !bundle[key].is_null() {
            selected[key] = bundle[key].clone();
        }
    }
    Ok(selected)
}

/// A parsed `attome promote`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromoteArgs {
    pub dir: PathBuf,
    pub to: String,
    pub copy: Option<String>,
    pub at: Option<DateTime<Utc>>,
    pub allow: release::Allow,
    /// A22-T3: the entities to promote; empty promotes the whole folder.
    pub only: Vec<String>,
    pub report: Option<PathBuf>,
    pub yes: bool,
    pub confirm_target: Option<String>,
}

/// Parses what follows `attome promote`. Pure.
pub fn parse(args: &[String]) -> Result<PromoteArgs, String> {
    use crate::cmd::output::{take_flag, take_value};
    let mut args = args.to_vec();
    let yes = take_flag(&mut args, "--yes");
    let allow = release::Allow {
        removals: take_flag(&mut args, "--allow-retire"),
        replace_local: take_flag(&mut args, "--replace-local"),
    };
    let dir = take_value(&mut args, "--dir")?.ok_or(USAGE)?;
    let to = take_value(&mut args, "--to")?.ok_or(USAGE)?;
    let copy = take_value(&mut args, "--copy")?;
    let at = take_value(&mut args, "--at")?
        .map(|at| {
            DateTime::parse_from_rfc3339(&at)
                .map(|at| at.with_timezone(&Utc))
                .map_err(|_| format!("--at: `{at}` is not an RFC 3339 time"))
        })
        .transpose()?;
    let only: Vec<String> = take_value(&mut args, "--only")?
        .map(|names| {
            names
                .split(',')
                .map(|name| name.trim().to_owned())
                .filter(|name| !name.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let report = take_value(&mut args, "--report")?.map(PathBuf::from);
    let confirm_target = take_value(&mut args, "--confirm-target")?;
    if !args.is_empty() {
        return Err(USAGE.to_owned());
    }
    if copy.as_deref() == Some(to.as_str()) {
        return Err("--copy must not be the target it rehearses".to_owned());
    }
    Ok(PromoteArgs {
        dir: dir.into(),
        to,
        copy,
        at,
        allow,
        only,
        report,
        yes,
        confirm_target,
    })
}

async fn promote(args: &PromoteArgs) -> Result<Value, String> {
    let mut configuration = release::read_folder(&args.dir)?;
    if !args.only.is_empty() {
        configuration = select(&configuration, &args.only)?;
    }
    let (url, auth) = credentials(String::new(), None, Some(args.to.clone())).await?;
    let shown = release::plan(&url, &auth, &configuration, args.allow, true).await?;
    println!("{}:\n{}", args.to, release::summary(&shown));
    let mut report = json!({
        "to": args.to,
        "planned_at": Utc::now(),
        "plan": shown,
        "tested_on_a_copy": false,
    });
    if release::is_empty(&shown) {
        return Ok(report);
    }
    if !release::applicable(&shown) {
        return Err("not promoted: the plan has blocked entries".to_owned());
    }
    if shown["blocking_tests"] == 0 {
        println!(
            "no blocking customer test guards {}: only the plan's own checks stand in the way of a \
             broken change",
            args.to
        );
    }
    if args.copy.is_none() {
        println!("not tested on a copy; --copy <target> applies it to one first");
    }
    if !args.yes {
        println!("nothing was changed; add --yes to apply this");
        return Ok(report);
    }
    let say = |text: &str| println!("{text}");
    if let Some(copy) = &args.copy {
        let (copy_url, copy_auth) = credentials(String::new(), None, Some(copy.clone())).await?;
        let planned =
            release::plan(&copy_url, &copy_auth, &configuration, args.allow, false).await?;
        if !release::is_empty(&planned) {
            if !release::applicable(&planned) {
                return Err(format!(
                    "not promoted: {copy} refuses the change\n{}",
                    release::summary(&planned)
                ));
            }
            println!("{copy}:");
            match release::apply(&copy_url, &copy_auth, &planned, None, &say)
                .await
                .map_err(|error| format!("not promoted: on {copy}, {error}"))?
            {
                release::Applied::Done { .. } => {}
                release::Applied::WaitsForApproval { .. } => {
                    return Err(format!(
                        "not promoted: {copy} holds applies for approval, so the change was not \
                         tested"
                    ));
                }
            }
        }
        // What the copy now has must be what was asked for.
        let after = release::plan(&copy_url, &copy_auth, &configuration, args.allow, true).await?;
        if !release::settled(&after) {
            return Err(format!(
                "not promoted: after the apply {copy} still differs\n{}",
                release::summary(&after)
            ));
        }
        println!("tested on {copy}: applied, and nothing is left to change");
        report["tested_on_a_copy"] = json!(true);
        report["copy"] = json!({ "target": copy, "tested_at": Utc::now() });
    }
    if let Some(at) = args.at {
        let wait = (at - Utc::now()).to_std().unwrap_or(Duration::ZERO);
        println!("applying to {} at {at}", args.to);
        tokio::time::sleep(wait).await;
    }
    // Planned again, stored this time. It must be the change that was shown:
    // the target may have moved while the copy was tested.
    let (url, auth) = credentials(String::new(), None, Some(args.to.clone())).await?;
    let planned = release::plan(&url, &auth, &configuration, args.allow, false).await?;
    if planned["changeset"]["operations"] != shown["changeset"]["operations"]
        || !release::applicable(&planned)
    {
        return Err(format!(
            "not promoted: {} changed since the plan above; it is now\n{}",
            args.to,
            release::summary(&planned)
        ));
    }
    println!("{}:", args.to);
    let applied = release::apply(&url, &auth, &planned, None, &say).await?;
    println!("{}: {}", args.to, applied.line());
    report["changeset"] = planned["changeset"]["id"].clone();
    report["apply"] = applied.json();
    if matches!(applied, release::Applied::Done { .. }) {
        let left = release::plan(&url, &auth, &configuration, args.allow, true).await?;
        let mut problems = release::check(&url, &auth, &planned).await;
        if !release::settled(&left) {
            problems.push(format!(
                "it still differs from the folder\n{}",
                release::summary(&left)
            ));
        }
        report["problems"] = json!(problems);
        if problems.is_empty() {
            println!(
                "checked: ready, nothing left to change, its entities and customer tests pass"
            );
        } else {
            // Told, never undone here: an undo could take new work with it.
            println!(
                "CHECK FAILED on {to}: the change is applied, but\n  {}\nTo take it back: attome \
                 promote undo --to {to} --changeset {}",
                problems.join("\n  "),
                planned["changeset"]["id"].as_str().unwrap_or_default(),
                to = args.to,
            );
        }
    }
    Ok(report)
}

/// `attome promote`.
pub fn run(args: &[String]) -> Result<(), String> {
    if args.first().is_some_and(|word| word == "undo") {
        return crate::cmd::promote_undo::run(&args[1..]);
    }
    let args = parse(args)?;
    if args.yes {
        crate::cmd::output::confirm(
            "promote",
            args.yes,
            args.confirm_target.as_deref(),
            Some((&args.to, is_production(Some(&args.to)))),
        )?;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("start the runtime: {error}"))?;
    let report = runtime.block_on(promote(&args))?;
    if let Some(path) = &args.report {
        let text = serde_json::to_string_pretty(&report).map_err(|error| error.to_string())?;
        std::fs::write(path, text + "\n")
            .map_err(|error| format!("write {}: {error}", path.display()))?;
        println!("report: {}", path.display());
    }
    if report["problems"].as_array().is_some_and(|p| !p.is_empty()) {
        return Err("applied, but the check after it failed".to_owned());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|w| (*w).to_owned()).collect()
    }

    #[test]
    fn promotion_arguments_parse() {
        let args = parse(&words(&[
            "--dir",
            "cfg",
            "--to",
            "prod",
            "--copy",
            "prod-copy",
            "--at",
            "2026-11-01T22:00:00Z",
            "--yes",
        ]))
        .expect("arguments");
        assert_eq!(args.to, "prod");
        assert_eq!(args.copy.as_deref(), Some("prod-copy"));
        assert!(args.at.is_some() && args.yes);
        assert!(parse(&words(&["--dir", "cfg"])).is_err());
        assert!(parse(&words(&["--dir", "c", "--to", "a", "--copy", "a"])).is_err());
        assert!(parse(&words(&["--dir", "c", "--to", "a", "--at", "soon"])).is_err());
    }

    #[test]
    fn selecting_an_entity_brings_what_it_needs_and_nothing_else() {
        let bundle = json!({
            "format": "attome-bundle/v1",
            "requires": {},
            "entities": [
                { "logicalname": "deal", "attributes": [{ "lookup_entity": "account" }] },
                { "logicalname": "account", "attributes": [] },
                { "logicalname": "other", "attributes": [] },
            ],
            "queries": [{ "entity": "deal" }, { "entity": "other" }],
            "views": [{ "entity": "account" }],
            "relationships": [
                { "entity_a": "deal", "entity_b": "account" },
                { "entity_a": "deal", "entity_b": "other" },
            ],
            "roles": [{ "name": "everything" }],
            "rules": [{ "entity_logicalname": "deal" }, { "entity_logicalname": "other" }],
            "model_objects": [
                { "name": "Deal", "doc": { "sections": [{ "entity": "@entity:deal" }] } },
                { "name": "Other", "doc": { "entity": "@entity:other" } },
            ],
        });
        let selected = select(&bundle, &["deal".to_owned()]).expect("selected");
        let names: Vec<&str> = selected["entities"]
            .as_array()
            .expect("entities")
            .iter()
            .filter_map(|e| e["logicalname"].as_str())
            .collect();
        assert_eq!(names, ["account", "deal"], "a lookup brings its target");
        assert_eq!(selected["partial"], true);
        assert_eq!(selected["queries"].as_array().map(Vec::len), Some(1));
        assert_eq!(selected["views"].as_array().map(Vec::len), Some(1));
        assert_eq!(selected["relationships"].as_array().map(Vec::len), Some(1));
        assert_eq!(selected["rules"].as_array().map(Vec::len), Some(1));
        assert_eq!(selected["model_objects"].as_array().map(Vec::len), Some(1));
        assert_eq!(selected["model_objects"][0]["name"], "Deal");
        assert!(selected.get("roles").is_none());
        assert!(select(&bundle, &["nothing".to_owned()]).is_err());
    }
}
