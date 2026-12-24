//! What a request would change, as a person reads it: a field by its name, a
//! choice by its label, a person or another record by its name. The request
//! page, the approval email and the page behind the email's link read it here.

use std::collections::HashSet;

use attome_core::{EngineState, ReaderNames};
use attome_server::security::SecurityContext;
use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    approval_process::ChangedAttribute,
    my_work_names::{people, subjects},
    schema::int_to_type,
};

/// The record type of staff accounts.
const PERSON: &str = "user_account";

/// Completes the changes to a record of type `entity` with each field's name
/// and type, and with the words of a value stored as a code or an id. A record
/// `reader` may not read stays without words.
pub(crate) async fn describe(
    state: &EngineState,
    reader: &SecurityContext,
    entity: &str,
    locale: Option<&str>,
    changes: &mut [ChangedAttribute],
) {
    // The lookups among the changes, by position, with the record type each
    // points at. The registry is let go before their names are read.
    let mut lookups: Vec<(usize, String)> = Vec::new();
    {
        let registry = state.entities.load();
        let Some(schema) = registry
            .get(entity)
            .and_then(|meta| registry.schema(meta.entity_id))
        else {
            return;
        };
        let labels = state.labels.load();
        let deployment = state.deployment_locale();
        let names = ReaderNames::new(&labels, locale, &deployment);
        for (at, change) in changes.iter_mut().enumerate() {
            let Some(field) = schema
                .fields
                .iter()
                .find(|field| field.logicalname.as_deref() == Some(change.attribute.as_str()))
            else {
                continue;
            };
            let given = field
                .display_name
                .clone()
                .unwrap_or_else(|| change.attribute.clone());
            change.label = Some(names.field(entity, &change.attribute, given));
            let field_type = int_to_type(field.field_type_int.unwrap_or(3));
            change.field_type = Some(field_type.to_owned());
            if field_type == "choice" {
                let options = field.options.clone().unwrap_or(Value::Null);
                let word = |code: &str| names.choice(entity, &change.attribute, &options, code);
                change.from_text = choices(&change.from, word);
                change.to_text = choices(&change.to, word);
            } else if field_type == "lookup"
                && let Some(target) = field
                    .lookup_entity_ref
                    .and_then(|id| registry.get_by_id(id))
                    .map(|target| target.logicalname.clone())
                    .or_else(|| field.lookup_entity_ln.clone())
            {
                lookups.push((at, target));
            }
        }
    }
    if lookups.is_empty() {
        return;
    }
    let mut person_ids = HashSet::new();
    let mut records = Vec::new();
    for (at, target) in &lookups {
        let Some(change) = changes.get(*at) else {
            continue;
        };
        for id in [id_of(&change.from), id_of(&change.to)]
            .into_iter()
            .flatten()
        {
            if target == PERSON {
                person_ids.insert(id);
            } else {
                records.push((target.clone(), id));
            }
        }
    }
    let person_ids: Vec<Uuid> = person_ids.into_iter().collect();
    let (persons, records) =
        tokio::join!(people(state, &person_ids), subjects(state, reader, records));
    let persons = persons.unwrap_or_else(|error| {
        tracing::warn!(%error, "the people a request names could not be read");
        std::collections::HashMap::new()
    });
    for (at, target) in lookups {
        let Some(change) = changes.get_mut(at) else {
            continue;
        };
        let name = |value: &Value| {
            let id = id_of(value)?;
            if target == PERSON {
                persons.get(&id).cloned()
            } else {
                records.get(&(target.clone(), id))?.name.clone()
            }
        };
        change.from_text = name(&change.from);
        change.to_text = name(&change.to);
    }
}

/// One change as a sentence part: `Credit limit: 100 → 200`.
pub(crate) fn sentence(change: &ChangedAttribute) -> String {
    let label = change
        .label
        .clone()
        .unwrap_or_else(|| plain(&change.attribute));
    let kind = change.field_type.as_deref();
    format!(
        "{label}: {} → {}",
        written(&change.from, change.from_text.as_deref(), kind),
        written(&change.to, change.to_text.as_deref(), kind),
    )
}

/// The labels of a choice, or of several; `None` when one has no label.
fn choices(value: &Value, word: impl Fn(&str) -> Option<String>) -> Option<String> {
    match value {
        Value::String(code) => word(code),
        Value::Array(codes) if !codes.is_empty() => codes
            .iter()
            .map(|code| code.as_str().and_then(&word))
            .collect::<Option<Vec<_>>>()
            .map(|words| words.join(", ")),
        _ => None,
    }
}

fn id_of(value: &Value) -> Option<Uuid> {
    value.as_str()?.parse().ok()
}

/// A value for an email, where nothing else can write it out.
fn written(value: &Value, words: Option<&str>, kind: Option<&str>) -> String {
    if let Some(words) = words {
        return words.to_owned();
    }
    match value {
        Value::Null => "nothing".to_owned(),
        Value::Bool(yes) => if *yes { "yes" } else { "no" }.to_owned(),
        Value::String(text) if text.trim().is_empty() => "nothing".to_owned(),
        Value::String(text) => match kind {
            Some("choice") => plain(text),
            Some("lookup") if id_of(value).is_some() => "another record".to_owned(),
            Some("date") => text
                .get(..10)
                .and_then(|day| day.parse::<NaiveDate>().ok())
                .map_or_else(|| text.clone(), |day| day.format("%-d %b %Y").to_string()),
            Some("date_time") => text.parse::<DateTime<Utc>>().map_or_else(
                |_| text.clone(),
                |at| at.format("%-d %b %Y, %H:%M UTC").to_string(),
            ),
            _ => text.clone(),
        },
        Value::Array(all) => all
            .iter()
            .map(|one| written(one, None, kind))
            .collect::<Vec<_>>()
            .join(", "),
        other => other.to_string(),
    }
}

/// `credit_limit` as words: `Credit limit`.
fn plain(code: &str) -> String {
    let words = code.replace('_', " ");
    let mut letters = words.trim().chars();
    letters.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(letters).collect()
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn change(kind: &str, from: Value, to: Value) -> ChangedAttribute {
        ChangedAttribute {
            attribute: "due_date".to_owned(),
            label: Some("Due date".to_owned()),
            field_type: Some(kind.to_owned()),
            from,
            to,
            from_text: None,
            to_text: None,
        }
    }

    #[test]
    fn a_change_reads_as_words() {
        assert_eq!(
            sentence(&change("date", Value::Null, json!("2026-12-21"))),
            "Due date: nothing → 21 Dec 2026"
        );
        assert_eq!(
            sentence(&change("choice", json!("in_progress"), json!("closed_won"))),
            "Due date: In progress → Closed won"
        );
        assert_eq!(
            sentence(&change("bool", json!(false), json!(true))),
            "Due date: no → yes"
        );
        let mut named = change("lookup", json!(Uuid::now_v7()), json!(Uuid::now_v7()));
        named.to_text = Some("Al Noor Trading".to_owned());
        assert_eq!(
            sentence(&named),
            "Due date: another record → Al Noor Trading"
        );
    }

    #[test]
    fn a_field_without_a_name_is_written_out() {
        let mut bare = change("number", json!(100), json!(200));
        bare.label = None;
        assert_eq!(sentence(&bare), "Due date: 100 → 200");
    }

    #[test]
    fn several_choices_need_a_label_each() {
        let word = |code: &str| (code != "x").then(|| code.to_uppercase());
        assert_eq!(choices(&json!(["a", "b"]), word), Some("A, B".to_owned()));
        assert_eq!(choices(&json!(["a", "x"]), word), None);
        assert_eq!(choices(&json!([]), word), None);
        assert_eq!(choices(&json!("a"), word), Some("A".to_owned()));
        assert_eq!(choices(&Value::Null, word), None);
    }
}
