//! T4-T2: `attome config pull|plan|push` — a deployment's configuration as a
//! folder, through its admin API as the signed-in person (`--target`, T4-T1)
//! or an API key (`--url`, `ATTOME_API_KEY`).
//!
//! The folder holds `bundle.json` (`GET /api/v1/admin/metadata/export`) and
//! `objects/`, one file per published form, page, flow and other model
//! object. It names things and never holds an id, so the same folder fits
//! every deployment.
//!
//! - `pull --out <dir>` writes the folder.
//! - `plan --dir <dir> [--allow-retire] [--replace-local]` shows what the folder would change
//!   and changes nothing; on the deployment the folder came from it shows
//!   what changed there since.
//! - `push --dir <dir> [--allow-retire] [--replace-local]` plans the difference as one
//!   changeset, shows it, and applies it (`cmd::release`), forms and flows
//!   included.
//!
//! `push` writes, so it needs `--yes`, and on a production target
//! `--confirm-target <name>` (T4-T5).

#![allow(
    clippy::print_stdout,
    reason = "a command-line command reports to standard output"
)]

use std::path::PathBuf;

use serde_json::{Value, json};

use crate::cmd::login::{Auth, credentials};
use crate::cmd::release;

const DEFAULT_URL: &str = "http://127.0.0.1:7865";
pub(crate) const BUNDLE_FILE: &str = "bundle.json";
pub(crate) const OBJECTS_DIR: &str = "objects";
const USAGE: &str = "usage: attome config pull --out <dir>\n       attome config plan --dir <dir> [--allow-retire] [--replace-local]\n       attome config push --dir <dir> [--allow-retire] [--replace-local] [--yes] [--confirm-target <name>]\n  each with [--target <name> | --url <url>] [--json]";

/// A parsed `attome config` command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigCommand {
    Pull { out: PathBuf },
    Plan { dir: PathBuf },
    Push { dir: PathBuf },
}

impl ConfigCommand {
    /// The name `--yes` confirms, when the command writes. Pure.
    fn writes(&self) -> Option<&'static str> {
        match self {
            Self::Push { .. } => Some("config push"),
            _ => None,
        }
    }
}

/// Parses what follows `attome config`, the shared options already taken. Pure.
pub fn parse(words: &[String]) -> Result<ConfigCommand, String> {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    match words.as_slice() {
        ["pull", "--out", out] => Ok(ConfigCommand::Pull { out: out.into() }),
        ["plan", "--dir", dir] => Ok(ConfigCommand::Plan { dir: dir.into() }),
        ["push", "--dir", dir] => Ok(ConfigCommand::Push { dir: dir.into() }),
        _ => Err(USAGE.to_owned()),
    }
}

/// Q21-T1: `url` is the operator's own server, named on the command line.
fn client(url: &str) -> Result<attome_outbound::http::Outbound, String> {
    let purpose = attome_outbound::http::Purpose::public("cli-config").with_private_urls([url]);
    attome_outbound::http::client(purpose, |b| b.timeout(std::time::Duration::from_secs(120)))
        .map_err(|error| format!("build the HTTP client: {error}"))
}

pub(crate) async fn send(
    url: &str,
    auth: &Auth,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    request(
        url,
        auth,
        method,
        &format!("/api/v1/admin/metadata{path}"),
        body,
    )
    .await
}

/// A call of any path of the server.
pub(crate) async fn call(
    url: &str,
    auth: &Auth,
    method: reqwest::Method,
    path: &str,
) -> Result<Value, String> {
    request(url, auth, method, path, None).await
}

pub(crate) async fn request(
    url: &str,
    auth: &Auth,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let mut request =
        crate::cmd::login::in_workspace(client(url)?.request(method, format!("{url}{path}")));
    if let Some(value) = auth {
        request = request.header("authorization", value);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("reach {url}: {error}"))?;
    let status = response.status();
    let body: Value = response
        .json()
        .await
        .map_err(|error| format!("read the response: {error}"))?;
    if status.is_success() {
        Ok(body)
    } else {
        Err(format!("the server answered {status}: {body}"))
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    use crate::cmd::output::{confirm, envelope, take_flag, take_value};
    let mut args = args.to_vec();
    let json = take_flag(&mut args, "--json");
    let yes = take_flag(&mut args, "--yes");
    let allow = release::Allow {
        removals: take_flag(&mut args, "--allow-retire"),
        replace_local: take_flag(&mut args, "--replace-local"),
    };
    let confirm_target = take_value(&mut args, "--confirm-target")?;
    let target = take_value(&mut args, "--target")?;
    let url = take_value(&mut args, "--url")?
        .or_else(|| std::env::var("ATTOME_URL").ok())
        .unwrap_or_else(|| DEFAULT_URL.to_owned());
    let command = parse(&args)?;
    if let Some(action) = command.writes() {
        let named = target
            .as_deref()
            .map(|t| (t, crate::cmd::login::is_production(Some(t))));
        confirm(action, yes, confirm_target.as_deref(), named)?;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("start the runtime: {error}"))?;
    runtime.block_on(async {
        let api_key = std::env::var("ATTOME_API_KEY").ok();
        let (url, auth) =
            credentials(url.trim_end_matches('/').to_owned(), api_key, target).await?;
        let (kind, answer, line) = match command {
            ConfigCommand::Pull { out } => {
                let configuration =
                    send(&url, &auth, reqwest::Method::GET, "/export", None).await?;
                let objects = release::write_folder(&out, configuration)?;
                let line = format!(
                    "pulled the configuration and {objects} form(s), page(s), flow(s) and other \
                     object(s) to {}",
                    out.display()
                );
                let answer = json!({ "objects": objects, "out": out.display().to_string() });
                ("config_pull", answer, line)
            }
            ConfigCommand::Plan { dir } => {
                let configuration = release::read_folder(&dir)?;
                let answer = release::plan(&url, &auth, &configuration, allow, true).await?;
                let line = release::summary(&answer);
                ("config_plan", answer, line)
            }
            ConfigCommand::Push { dir } => {
                let configuration = release::read_folder(&dir)?;
                let planned = release::plan(&url, &auth, &configuration, allow, false).await?;
                let summary = release::summary(&planned);
                if release::is_empty(&planned) {
                    ("config_push", json!({ "plan": planned }), summary)
                } else if release::applicable(&planned) {
                    if !json {
                        println!("{summary}");
                    }
                    let say = |text: &str| {
                        if !json {
                            println!("{text}");
                        }
                    };
                    let applied = release::apply(&url, &auth, &planned, None, &say).await?;
                    let answer = json!({ "plan": planned, "apply": applied.json() });
                    ("config_push", answer, applied.line())
                } else {
                    return Err(format!("not applied\n{summary}"));
                }
            }
        };
        if json {
            println!("{}", envelope(kind, answer));
        } else {
            println!("{line}");
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|w| (*w).to_owned()).collect()
    }

    #[test]
    fn config_commands_parse() {
        assert_eq!(
            parse(&words(&["pull", "--out", "cfg"])),
            Ok(ConfigCommand::Pull { out: "cfg".into() })
        );
        assert_eq!(
            parse(&words(&["push", "--dir", "cfg"])),
            Ok(ConfigCommand::Push { dir: "cfg".into() })
        );
        assert!(parse(&words(&["pull"])).is_err());
        assert!(parse(&words(&["apply"])).is_err());
    }

    #[test]
    fn only_push_needs_confirming() {
        let plan = parse(&words(&["plan", "--dir", "cfg"])).expect("plan");
        assert_eq!(plan.writes(), None);
        let push = parse(&words(&["push", "--dir", "cfg"])).expect("push");
        assert_eq!(push.writes(), Some("config push"));
    }
}
