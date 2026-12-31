//! Data whose owner asked that it not be used
//! ([`attome_core::processing_restriction`]) is left alone by the assistant,
//! whichever action it takes. Both halves of the rule run where every action
//! runs ([`crate::execute`]), so an action needs no check of its own:
//!
//! - [`check`], before an action: one that names such a record is refused.
//!   Somebody who may not read the record learns nothing about it: the action
//!   goes on and answers them as it always does.
//! - [`leave_out`], after an action that reads: such records are taken out of
//!   the lists it answers with. Its counts stay as they were, so they may
//!   count a record that is not shown.
//!
//! An action that shows records to a model itself leaves them out before
//! ([`usable`], [`usable_events`]). What a customer does with their own
//! records (`customer.*`) is their own wish and is not held up.

use std::collections::HashSet;

use attome_core::EngineState;
use attome_core::processing_restriction::{restricted_among, restricted_records};
use attome_records::entity_crud::timeline::TimelineEntry;
use attome_types::AppError;
use serde_json::Value;
use uuid::Uuid;

use crate::context::ActionContext;
use crate::descriptor::ActionId;

fn refusal() -> AppError {
    AppError::in_words(
        "The person asked that this data not be used, so the assistant leaves it alone.",
        "طلب صاحب هذه البيانات عدم استخدامها، لذلك لا يتعامل معها المساعد.",
    )
}

/// Whether the customer the records belong to runs `action` themselves. Pure.
fn is_the_customers_own(action: ActionId) -> bool {
    action.as_str().starts_with("customer.")
}

fn id_in(value: &Value) -> Option<Uuid> {
    value.as_str().and_then(|text| Uuid::parse_str(text).ok())
}

/// The ids an action's arguments name, alone or in a list. Pure.
fn named(args: &Value) -> Vec<Uuid> {
    let fields = args.as_object().into_iter().flat_map(|args| args.values());
    fields
        .flat_map(|value| match value {
            Value::Array(several) => several.iter().filter_map(id_in).collect(),
            one => Vec::from_iter(id_in(one)),
        })
        .collect()
}

/// Refuses an action whose arguments name a record that may not be used.
pub(crate) async fn check(
    state: &EngineState,
    ctx: &ActionContext,
    action: ActionId,
    args: &Value,
) -> Result<(), AppError> {
    if is_the_customers_own(action) {
        return Ok(());
    }
    for (entity, id) in restricted_records(&state.base.db, &named(args)).await? {
        match attome_records::entity_crud::read_record_bulk(state, &ctx.security, &entity, id).await
        {
            Ok(_) => {
                tracing::info!(%action, %entity, record_id = %id, "action refused: the record may not be used");
                return Err(refusal());
            }
            Err(AppError::NotFound | AppError::Forbidden) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// The record a row of an answer is about: itself, or the one an event of a
/// timeline happened to. Pure.
fn ids_of(row: &Value) -> impl Iterator<Item = Uuid> {
    [
        &row["id"],
        &row["record_id"],
        &row["source_id"],
        &row["source_record"]["id"],
    ]
    .into_iter()
    .filter_map(id_in)
}

/// The ids of every row in the lists of an answer. Pure.
fn rows_of(answer: &Value, ids: &mut Vec<Uuid>) {
    match answer {
        Value::Array(rows) => {
            for row in rows {
                ids.extend(ids_of(row));
                rows_of(row, ids);
            }
        }
        Value::Object(fields) => fields.values().for_each(|value| rows_of(value, ids)),
        _ => {}
    }
}

/// Takes the rows about `alone` out of every list of an answer. Pure.
fn take_out(answer: &mut Value, alone: &HashSet<Uuid>) {
    match answer {
        Value::Array(rows) => {
            rows.retain(|row| !ids_of(row).any(|id| alone.contains(&id)));
            rows.iter_mut().for_each(|row| take_out(row, alone));
        }
        Value::Object(fields) => fields.values_mut().for_each(|value| take_out(value, alone)),
        _ => {}
    }
}

/// Leaves records that may not be used out of what `action` answers.
pub(crate) async fn leave_out(
    state: &EngineState,
    action: ActionId,
    answer: &mut Value,
) -> Result<(), AppError> {
    if is_the_customers_own(action) {
        return Ok(());
    }
    let mut ids = Vec::new();
    rows_of(answer, &mut ids);
    let alone = restricted_among(&state.base.db, &ids).await?;
    if !alone.is_empty() {
        take_out(answer, &alone);
    }
    Ok(())
}

/// Those of `ids` that may be used.
pub(crate) async fn usable(state: &EngineState, ids: &[Uuid]) -> Result<HashSet<Uuid>, AppError> {
    let alone = restricted_among(&state.base.db, ids).await?;
    let ids = ids.iter().copied();
    Ok(ids.filter(|id| !alone.contains(id)).collect())
}

/// The events of a timeline that happened to records that may be used: an
/// account's timeline holds those of its contacts too.
pub(crate) async fn usable_events(
    state: &EngineState,
    mut events: Vec<TimelineEntry>,
) -> Result<Vec<TimelineEntry>, AppError> {
    let about = |event: &TimelineEntry| [event.source_id, event.source_record.id];
    let ids: Vec<Uuid> = events.iter().flat_map(about).collect();
    let usable = usable(state, &ids).await?;
    events.retain(|event| about(event).iter().all(|id| usable.contains(id)));
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn arguments_name_records_alone_or_in_a_list() {
        let (a, b) = (Uuid::now_v7(), Uuid::now_v7());
        assert_eq!(named(&json!({ "entity": "lead", "record_id": a })), [a]);
        assert_eq!(
            named(&json!({ "a_lead": a, "record_ids": [b, "not an id", 3] })),
            [a, b]
        );
        assert!(named(&json!({ "query": "acme", "page": 2 })).is_empty());
        assert!(named(&Value::Null).is_empty());
    }

    #[test]
    fn a_row_that_may_not_be_used_is_taken_out_of_every_list() {
        let (used, alone) = (Uuid::now_v7(), Uuid::now_v7());
        let mut answer = json!({
            "id": alone,
            "items": [{ "record_id": used }, { "record_id": alone }],
            "groups": [{ "name": "x", "rows": [{ "id": alone }, { "id": used }] }],
            "events": [
                { "source_id": used, "source_record": { "entity": "contact", "id": alone } },
            ],
            "words": ["one", 2, null],
        });
        let mut ids = Vec::new();
        rows_of(&answer, &mut ids);
        assert_eq!(ids.iter().filter(|id| **id == alone).count(), 3);
        take_out(&mut answer, &HashSet::from([alone]));
        assert_eq!(
            answer,
            json!({
                "id": alone,
                "items": [{ "record_id": used }],
                "groups": [{ "name": "x", "rows": [{ "id": used }] }],
                "events": [],
                "words": ["one", 2, null],
            })
        );
    }

    #[test]
    fn customers_do_what_they_like_with_their_own_records() {
        assert!(is_the_customers_own(ActionId("customer.record.get")));
        assert!(!is_the_customers_own(ActionId("record.get")));
    }
}
