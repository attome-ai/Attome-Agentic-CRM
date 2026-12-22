//! `attome changeset`: recorded changesets as files in the repository.
//!
//! ```text
//! attome changeset pull --dir <dir> [--id <id>] [--target <name> | --url <url>]
//! attome changeset validate --dir <dir>
//! attome changeset adopt --dir <dir> --yes [--target <name> | --url <url>] [--confirm-target <name>]
//! attome changeset verify --dir <dir> [--dir <dir>] [--target <name> | --url <url>] [-- <replay options>]
//! ```
//!
//! - `pull` writes the changesets closed on a development deployment to
//!   `<dir>/<layer>/<scope>/<NNNN>-<name>.json`, each numbered after the last
//!   file already there; one that has a file (the same id) is left alone.
//! - `validate` checks every file's shape, checksum and order, offline.
//! - `adopt` records the files as applied on the deployment that wrote them,
//!   so a promotion back to it finds nothing to do.
//! - `verify` applies the files to an empty database
//!   ([`super::changeset_replay`]) and compares the result with the
//!   deployment: a change that is missing from the repository is named.

#![allow(
    clippy::print_stdout,
    reason = "a command-line command reports to standard output"
)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use attome_api::changeset::{jcs, plan};
use serde_json::{Value, json};

use crate::cmd::changeset_replay::{ordered_documents, run_with};
use crate::cmd::config_cmd::{call, send};
use crate::cmd::login::{Auth, credentials, is_production};
use crate::cmd::output::{confirm, take_flag, take_value};

const DEFAULT_URL: &str = "http://127.0.0.1:7865";
const USAGE: &str = "usage: attome changeset pull --dir <dir> [--id <id>]\n       attome changeset validate --dir <dir>\n       attome changeset adopt --dir <dir> --yes [--confirm-target <name>]\n       attome changeset verify --dir <dir> [-- <attome changeset-replay options>]\n  pull, adopt and verify with [--target <name> | --url <url>]";

/// The changeset files under `dir` with their documents.
fn files(dir: &Path) -> Result<Vec<(PathBuf, Value)>, String> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        if !dir.is_dir() {
            continue;
        }
        for entry in
            std::fs::read_dir(&dir).map_err(|error| format!("read {}: {error}", dir.display()))?
        {
            let path = entry
                .map_err(|error| format!("read {}: {error}", dir.display()))?
                .path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|ext| ext == "json") {
                let text = std::fs::read_to_string(&path)
                    .map_err(|error| format!("read {}: {error}", path.display()))?;
                let document = serde_json::from_str(&text)
                    .map_err(|error| format!("{}: {error}", path.display()))?;
                found.push((path, document));
            }
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(found)
}

/// Writes `document` under `dir` as the next changeset of its scope. `None`
/// when a file there already holds it.
fn write_next(dir: &Path, mut document: Value) -> Result<Option<PathBuf>, String> {
    let there = files(dir)?;
    if there.iter().any(|(_, held)| held["id"] == document["id"]) {
        return Ok(None);
    }
    let seq = there
        .iter()
        .filter(|(_, held)| {
            held["layer"] == document["layer"] && held["scope"] == document["scope"]
        })
        .filter_map(|(_, held)| held["seq"].as_i64())
        .max()
        .unwrap_or(0)
        + 1;
    document["seq"] = json!(seq);
    document["checksum"] = json!(jcs::document_checksum(&document)?);
    // Checked before its parts become a path.
    let checked = plan::parse_document(&document).map_err(|errors| errors.join("; "))?;
    let folder = dir.join(checked.layer.as_str()).join(&checked.scope);
    std::fs::create_dir_all(&folder)
        .map_err(|error| format!("create {}: {error}", folder.display()))?;
    let path = folder.join(format!("{seq:04}-{}.json", checked.name));
    let text = serde_json::to_string_pretty(&document).map_err(|error| error.to_string())?;
    std::fs::write(&path, text + "\n")
        .map_err(|error| format!("write {}: {error}", path.display()))?;
    Ok(Some(path))
}

async fn pull(url: &str, auth: &Auth, dir: &Path, id: Option<String>) -> Result<(), String> {
    let get = |path: String| async move { call(url, auth, reqwest::Method::GET, &path).await };
    let ids = match id {
        Some(id) => vec![id],
        None => {
            let mut closed: Vec<(String, String)> = Vec::new();
            for page in 1.. {
                let answer = get(format!(
                    "/api/v1/admin/changesets?status=closed&page={page}&page_size=100"
                ))
                .await?;
                let items = answer["items"].as_array().cloned().unwrap_or_default();
                let last = items.len() < 100;
                closed.extend(items.iter().filter_map(|item| {
                    Some((
                        item["closed_at"].as_str()?.to_owned(),
                        item["id"].as_str()?.to_owned(),
                    ))
                }));
                if last {
                    break;
                }
            }
            closed.sort();
            closed.into_iter().map(|(_, id)| id).collect()
        }
    };
    let mut written = 0;
    for id in &ids {
        let document = get(format!("/api/v1/admin/changesets/{id}/export")).await?;
        if let Some(path) = write_next(dir, document)? {
            println!("wrote {}", path.display());
            written += 1;
        }
    }
    println!(
        "{written} written, {} already in the folder",
        ids.len() - written
    );
    Ok(())
}

async fn adopt(url: &str, auth: &Auth, dir: &Path) -> Result<(), String> {
    let mine: BTreeSet<String> = {
        let mut ids = BTreeSet::new();
        for page in 1.. {
            let answer = call(
                url,
                auth,
                reqwest::Method::GET,
                &format!("/api/v1/admin/changesets?status=closed&page={page}&page_size=100"),
            )
            .await?;
            let items = answer["items"].as_array().cloned().unwrap_or_default();
            ids.extend(
                items
                    .iter()
                    .filter_map(|item| item["id"].as_str().map(str::to_owned)),
            );
            if items.len() < 100 {
                break;
            }
        }
        ids
    };
    // Only what this deployment wrote; another one's file is applied, not adopted.
    let documents: Vec<Value> = ordered_documents(&[dir.to_path_buf()])?
        .into_iter()
        .filter(|document| document["id"].as_str().is_some_and(|id| mine.contains(id)))
        .collect();
    for some in documents.chunks(plan::MAX_PLAN_DOCUMENTS) {
        send(
            url,
            auth,
            reqwest::Method::POST,
            "/changesets/adopt",
            Some(json!({ "changesets": some })),
        )
        .await?;
    }
    println!("{} adopted", documents.len());
    Ok(())
}

fn deployment<T>(
    url: String,
    target: Option<String>,
    work: impl AsyncFnOnce(&str, &Auth) -> Result<T, String>,
) -> Result<T, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("start the runtime: {error}"))?;
    runtime.block_on(async {
        let key = std::env::var("ATTOME_API_KEY").ok();
        let (url, auth) = credentials(url.trim_end_matches('/').to_owned(), key, target).await?;
        work(&url, &auth).await
    })
}

/// `attome changeset`.
pub fn run(args: &[String]) -> Result<ExitCode, String> {
    let mut args = args.to_vec();
    let replay = match args.iter().position(|arg| arg == "--") {
        Some(at) => {
            let rest = args.split_off(at);
            rest.into_iter().skip(1).collect()
        }
        None => Vec::new(),
    };
    let yes = take_flag(&mut args, "--yes");
    let confirm_target = take_value(&mut args, "--confirm-target")?;
    let target = take_value(&mut args, "--target")?;
    let url = take_value(&mut args, "--url")?
        .or_else(|| std::env::var("ATTOME_URL").ok())
        .unwrap_or_else(|| DEFAULT_URL.to_owned());
    let id = take_value(&mut args, "--id")?;
    let dir = PathBuf::from(take_value(&mut args, "--dir")?.ok_or(USAGE)?);
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["pull"] => deployment(url, target, async |url, auth| {
            pull(url, auth, &dir, id).await
        })?,
        ["validate"] => {
            let found = ordered_documents(&[dir])?;
            println!("{} changesets, all well formed and in order", found.len());
        }
        ["adopt"] => {
            let named = target.as_deref().map(|t| (t, is_production(Some(t))));
            confirm("changeset adopt", yes, confirm_target.as_deref(), named)?;
            deployment(url, target, async |url, auth| adopt(url, auth, &dir).await)?;
        }
        ["verify"] => {
            let export = deployment(url, target, async |url, auth| {
                send(url, auth, reqwest::Method::GET, "/export", None).await
            })?;
            let reference =
                std::env::temp_dir().join(format!("attome-export-{}.json", uuid::Uuid::now_v7()));
            std::fs::write(&reference, export.to_string())
                .map_err(|error| format!("write {}: {error}", reference.display()))?;
            let mut words = vec![
                "--changesets".to_owned(),
                dir.to_string_lossy().into_owned(),
                "--reference".to_owned(),
                reference.to_string_lossy().into_owned(),
            ];
            words.extend(replay);
            let code = run_with(words);
            // A leftover export in the temporary folder harms nothing.
            let _ = std::fs::remove_file(&reference);
            return Ok(code);
        }
        _ => return Err(USAGE.to_owned()),
    }
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn document(id: &str, name: &str) -> Value {
        json!({
            "format": "attome-changeset/v1", "id": id, "layer": "project", "scope": "shop",
            "seq": 40, "name": name, "title": name, "requires": { "platform": ">=0.1.0" },
            "author": "dev", "opened_at": "2026-01-01T00:00:00Z",
            "closed_at": "2026-01-01T00:00:00Z", "checksum": "",
            "operations": [{ "seq": 1, "op": "retire_view", "phase": "contract",
                             "target": { "entity": "deal", "view": name } }],
        })
    }

    #[test]
    fn a_pulled_changeset_is_numbered_after_the_last_file_and_written_once() {
        let dir = std::env::temp_dir().join(format!("attome-cs-{}", uuid::Uuid::now_v7()));
        let first = document("01900000-0000-7000-8000-000000000001", "one");
        let second = document("01900000-0000-7000-8000-000000000002", "two");
        let path = write_next(&dir, first.clone())
            .expect("written")
            .expect("new");
        assert!(path.ends_with("project/shop/0001-one.json"), "{path:?}");
        let path = write_next(&dir, second).expect("written").expect("new");
        assert!(path.ends_with("project/shop/0002-two.json"), "{path:?}");
        assert_eq!(write_next(&dir, first), Ok(None));
        assert_eq!(
            ordered_documents(std::slice::from_ref(&dir)).map(|d| d.len()),
            Ok(2)
        );
        std::fs::remove_dir_all(&dir).expect("removed");
    }
}
