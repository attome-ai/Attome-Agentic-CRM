//! `attome promote undo` takes an applied change back.
//!
//! ```text
//! attome promote undo --to <target> [--changeset <id>] [--keep-later] [--hide-data]
//!                     [--yes] [--confirm-target <name>]
//! ```
//!
//! Without `--changeset` it is the last change applied to the target. It
//! prints what goes back, what was changed again since, which new entities
//! and fields hold data, and what stays. The second and third refuse the
//! undo: `--keep-later` leaves later changes as they are, `--hide-data`
//! removes the new objects anyway (their data stays in the database).
//! Without `--yes` nothing is changed. With it, the undo is applied like any
//! other change: a production target backs up first, and an approval, where
//! the target asks for one, still holds it.

#![allow(
    clippy::print_stdout,
    reason = "a command-line command reports to standard output"
)]

use serde_json::{Value, json};

use crate::cmd::config_cmd::send;
use crate::cmd::login::{Auth, credentials, is_production};
use crate::cmd::release;

const USAGE: &str = "usage: attome promote undo --to <target> [--changeset <id>] [--keep-later] [--hide-data] [--yes] [--confirm-target <name>]";

/// A parsed `attome promote undo`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UndoArgs {
    pub to: String,
    pub changeset: Option<uuid::Uuid>,
    pub keep_later: bool,
    pub hide_data: bool,
    pub yes: bool,
    pub confirm_target: Option<String>,
}

/// Parses what follows `attome promote undo`. Pure.
pub fn parse(args: &[String]) -> Result<UndoArgs, String> {
    use crate::cmd::output::{take_flag, take_value};
    let mut args = args.to_vec();
    let parsed = UndoArgs {
        keep_later: take_flag(&mut args, "--keep-later"),
        hide_data: take_flag(&mut args, "--hide-data"),
        yes: take_flag(&mut args, "--yes"),
        to: take_value(&mut args, "--to")?.ok_or(USAGE)?,
        changeset: take_value(&mut args, "--changeset")?
            .map(|id| {
                id.parse()
                    .map_err(|_| format!("--changeset: `{id}` is not a changeset id"))
            })
            .transpose()?,
        confirm_target: take_value(&mut args, "--confirm-target")?,
    };
    if args.is_empty() {
        Ok(parsed)
    } else {
        Err(USAGE.to_owned())
    }
}

/// The last change applied to the target, the server's own left out.
async fn last_applied(url: &str, auth: &Auth) -> Result<String, String> {
    let page = send(
        url,
        auth,
        reqwest::Method::GET,
        "/changesets/ledger?layer=project&status=succeeded&page_size=1",
        None,
    )
    .await?;
    page["items"][0]["changeset_id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "nothing was applied to this target".to_owned())
}

/// What an undo plan says to a person. Pure.
fn summary(planned: &Value) -> String {
    let mut out = vec![format!(
        "undoing {}",
        planned["undoes"].as_str().unwrap_or("?")
    )];
    if !planned["changeset"].is_null() {
        out.push(release::summary(planned));
    }
    for (key, title) in [
        (
            "changed_since",
            "Changed again since; --keep-later leaves these as they are",
        ),
        (
            "holds_data",
            "New and in use; --hide-data removes them and keeps their data",
        ),
        ("stays", "Stays"),
    ] {
        let lines: Vec<&str> = planned[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if !lines.is_empty() {
            out.push(format!(
                "{title} ({}):\n  {}",
                lines.len(),
                lines.join("\n  ")
            ));
        }
    }
    out.join("\n")
}

async fn undo(args: &UndoArgs) -> Result<(), String> {
    let (url, auth) = credentials(String::new(), None, Some(args.to.clone())).await?;
    let changeset = match args.changeset {
        Some(id) => id.to_string(),
        None => last_applied(&url, &auth).await?,
    };
    let request = |dry_run: bool| {
        json!({
            "changeset_id": changeset,
            "keep_later_changes": args.keep_later,
            "hide_data": args.hide_data,
            "dry_run": dry_run,
        })
    };
    let post = |dry_run: bool| {
        send(
            &url,
            &auth,
            reqwest::Method::POST,
            "/changesets/undo",
            Some(request(dry_run)),
        )
    };
    let shown = post(true).await?;
    println!("{}: {}", args.to, summary(&shown));
    if shown["applicable"] != true {
        return Err(
            if shown["changeset"].is_null()
                && shown["changed_since"].as_array().is_none_or(Vec::is_empty)
                && shown["holds_data"].as_array().is_none_or(Vec::is_empty)
            {
                "nothing of this change is left to undo".to_owned()
            } else {
                "not undone: see above".to_owned()
            },
        );
    }
    if !args.yes {
        println!("nothing was changed; add --yes to undo it");
        return Ok(());
    }
    let planned = post(false).await?;
    if planned["changeset"]["operations"] != shown["changeset"]["operations"]
        || planned["applicable"] != true
    {
        return Err(format!(
            "not undone: {} changed since the plan above; it is now\n{}",
            args.to,
            summary(&planned)
        ));
    }
    let applied = release::apply(&url, &auth, &planned, None, &|text: &str| {
        println!("{text}")
    })
    .await?;
    println!("{}: {}", args.to, applied.line());
    if !matches!(applied, release::Applied::Done { .. }) {
        return Ok(());
    }
    let outcome = send(
        &url,
        &auth,
        reqwest::Method::GET,
        &format!("/changesets/undo/{changeset}"),
        None,
    )
    .await?;
    let left = outcome["left"].as_i64().unwrap_or(0);
    if left > 0 {
        println!("{left} values were edited since and stay as they are:");
        for value in outcome["values"].as_array().into_iter().flatten() {
            println!(
                "  {}.{} of {}",
                value["entity"].as_str().unwrap_or("?"),
                value["field"].as_str().unwrap_or("?"),
                value["record_id"].as_str().unwrap_or("?")
            );
        }
    }
    let problems = release::check(&url, &auth, &planned).await;
    if problems.is_empty() {
        println!("undone and checked");
        Ok(())
    } else {
        Err(format!(
            "undone, but the check after it failed:\n  {}",
            problems.join("\n  ")
        ))
    }
}

/// `attome promote undo`.
pub fn run(args: &[String]) -> Result<(), String> {
    let args = parse(args)?;
    if args.yes {
        crate::cmd::output::confirm(
            "promote undo",
            args.yes,
            args.confirm_target.as_deref(),
            Some((&args.to, is_production(Some(&args.to)))),
        )?;
    }
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("start the runtime: {error}"))?
        .block_on(undo(&args))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(list: &[&str]) -> Vec<String> {
        list.iter().map(|w| (*w).to_owned()).collect()
    }

    #[test]
    fn undo_arguments_parse() {
        let args = parse(&words(&["--to", "prod", "--hide-data", "--yes"])).expect("arguments");
        assert_eq!(args.to, "prod");
        assert!(args.hide_data && args.yes && !args.keep_later && args.changeset.is_none());
        assert!(parse(&words(&["--yes"])).is_err());
        assert!(parse(&words(&["--to", "prod", "--changeset", "last"])).is_err());
        assert!(parse(&words(&["--to", "prod", "extra"])).is_err());
    }

    #[test]
    fn the_summary_names_what_refuses_and_what_stays() {
        let text = summary(&json!({
            "undoes": "project/promotion/0003-x", "changeset": null,
            "changed_since": ["[\"entities\",\"deal\"]: display_name"],
            "holds_data": ["deal.code"], "stays": [],
        }));
        assert!(
            text.starts_with("undoing project/promotion/0003-x"),
            "{text}"
        );
        assert!(
            text.contains("--keep-later") && text.contains("deal.code"),
            "{text}"
        );
        assert!(!text.contains("Stays"), "{text}");
    }
}
