//! A document's totals follow its lines.
//!
//! A quote, an order and an invoice keep the sums of their lines, so lists,
//! reports and the printed document read them without adding up. The
//! after-commit hook here ([`TotalsFollowLines`]) keeps those sums right
//! however a line was written: typed in, sent through the API, deleted or
//! restored. An engine says what its document comes to ([`LinedDocument`]).
//! Only amounts that differ are written, so the document's version moves only
//! when one does, and a document whose totals are settled answers `None`.

use std::collections::BTreeSet;
use std::future::Future;
use std::pin::Pin;
use std::str::FromStr;

use attome_core::EngineState;
use attome_core::record_hooks::{
    BatchFuture, HookEvent, HookFuture, HookOutcome, HookStage, RecordHook,
};
use attome_server::security::SecurityContext;
use attome_types::AppError;
use rust_decimal::Decimal;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::entity_mutation::{MutationMode, MutationResult, Principal, update_one_as};
use crate::money::number_of;

/// The amounts to write on a document, and the version they belong to.
#[derive(Debug, Clone, PartialEq)]
pub struct Totals {
    pub row_version: i64,
    pub amounts: Map<String, Value>,
}

/// What a [`LinedDocument`] answers for one document.
pub type TotalsFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Option<Totals>, AppError>> + Send + 'a>>;

/// What a [`LinedDocument`] answers for work it did itself.
pub type FollowFuture<'a> = Pin<Box<dyn Future<Output = Result<(), AppError>> + Send + 'a>>;

/// A document whose amounts follow its lines.
pub trait LinedDocument: Send + Sync + 'static {
    /// The hook's name, for logs.
    fn hook_name(&self) -> &'static str;
    /// The document's record type (`quote`).
    fn document(&self) -> &'static str;
    /// Its lines' record type (`quote_line`).
    fn line(&self) -> &'static str;
    /// The lines' link to it (`quote_ref`).
    fn link(&self) -> &'static str;
    /// The document's own fields that change what it comes to.
    fn deciding(&self) -> &'static [&'static str];

    /// Locks the document, adds its lines up and answers the amounts that
    /// differ from the stored ones: `None` when none does, when the document
    /// is gone, or when its totals are settled.
    fn totals<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        state: &'a EngineState,
        id: Uuid,
    ) -> TotalsFuture<'a>;

    /// The [`Self::deciding`] fields in `moved` changed. By default the
    /// totals follow; a document whose lines depend on one works them out
    /// first.
    fn decided<'a>(
        &'a self,
        state: &'a EngineState,
        id: Uuid,
        _moved: &'a [&'static str],
        actor: Option<Uuid>,
    ) -> FollowFuture<'a> {
        Box::pin(async move { follow(state, self, id, actor).await.map(drop) })
    }
}

/// The document's version before and after its totals were written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Followed {
    pub from: i64,
    pub to: i64,
}

impl Followed {
    /// The version to expect of a document a caller read at `seen`: writing
    /// its totals is not somebody else's change. Pure.
    pub fn version_now(done: Option<Self>, seen: i64) -> i64 {
        done.filter(|d| d.from == seen).map_or(seen, |d| d.to)
    }
}

/// Adds the lines of document `id` up and writes the totals that changed;
/// `None` when they were right already. The hook does this a moment after a
/// line is saved; whatever acts on the totals (sending, confirming) calls it
/// first.
pub async fn follow<D: LinedDocument + ?Sized>(
    state: &EngineState,
    document: &D,
    id: Uuid,
    actor: Option<Uuid>,
) -> Result<Option<Followed>, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let followed = settle(&mut tx, state, document, id, actor).await?;
    if followed.is_some() {
        attome_db::tx::commit(tx).await?;
    }
    Ok(followed)
}

/// [`follow`] inside a transaction that wrote the lines itself.
pub async fn settle<D: LinedDocument + ?Sized>(
    tx: &mut attome_db::Tx<'_>,
    state: &EngineState,
    document: &D,
    id: Uuid,
    actor: Option<Uuid>,
) -> Result<Option<Followed>, AppError> {
    let Some(totals) = document.totals(&mut *tx, state, id).await? else {
        return Ok(None);
    };
    let (entity_id, entity, attrs, _) =
        crate::entity_crud::resolve_entity(state, document.document()).await?;
    let system = SecurityContext::system_synthetic(actor.unwrap_or(Uuid::nil()), "document totals");
    let written = update_one_as(
        tx,
        state,
        Principal::Staff(&system),
        &entity,
        entity_id,
        id,
        &attrs,
        &totals.amounts,
        actor,
        totals.row_version,
        MutationMode::Strict,
    )
    .await?;
    Ok(Some(Followed {
        from: totals.row_version,
        to: version_of(&written).unwrap_or(totals.row_version + 1),
    }))
}

/// The row version a write left its record at.
pub fn version_of(written: &MutationResult) -> Option<i64> {
    written.new_row.as_ref()?.get("row_version")?.as_i64()
}

/// The amounts of `wanted` that differ from the stored ones, as they are
/// written. Pure.
pub fn differing<const N: usize>(
    wanted: [(&'static str, Decimal); N],
    stored: [Option<String>; N],
) -> Map<String, Value> {
    wanted
        .into_iter()
        .zip(stored)
        .filter(|((_, value), stored)| {
            stored
                .as_deref()
                .and_then(|text| Decimal::from_str(text.trim()).ok())
                != Some(*value)
        })
        .map(|((field, value), _)| (field.to_owned(), number_of(value)))
        .collect()
}

/// The after-commit hook of a document and its lines.
#[derive(Debug, Clone, Copy, Default)]
pub struct TotalsFollowLines<D>(pub D);

/// A document a write touched, and those of its deciding fields that moved.
type Touched = (Uuid, Vec<&'static str>);

/// The documents a write of `event` leaves with other totals. Pure.
fn touched<D: LinedDocument>(document: &D, event: &HookEvent<'_>) -> Vec<Touched> {
    if event.entity == document.document() {
        let moved: Vec<&'static str> = document
            .deciding()
            .iter()
            .copied()
            .filter(|field| {
                event
                    .previous
                    .is_none_or(|previous| previous.get(*field) != event.values.get(*field))
            })
            .collect();
        return match event.record_id {
            Some(id) if !moved.is_empty() && !event.is_create => vec![(id, moved)],
            _ => Vec::new(),
        };
    }
    let parent = |row: &Map<String, Value>| {
        row.get(document.link())
            .and_then(Value::as_str)
            .and_then(|id| Uuid::parse_str(id).ok())
    };
    let now = parent(event.values);
    // A line moved to another document leaves the old one's totals.
    let before = event.previous.and_then(parent).filter(|p| Some(*p) != now);
    now.into_iter()
        .chain(before)
        .map(|id| (id, Vec::new()))
        .collect()
}

impl<D: LinedDocument> TotalsFollowLines<D> {
    async fn follow_all(
        &self,
        state: &EngineState,
        documents: BTreeSet<Touched>,
        actor: Option<Uuid>,
    ) -> Result<(), AppError> {
        for (id, moved) in documents {
            if moved.is_empty() {
                follow(state, &self.0, id, actor).await?;
            } else {
                self.0.decided(state, id, &moved, actor).await?;
            }
        }
        Ok(())
    }
}

impl<D: LinedDocument> RecordHook for TotalsFollowLines<D> {
    fn name(&self) -> &str {
        self.0.hook_name()
    }

    fn entity(&self) -> &str {
        self.0.line()
    }

    fn watches(&self, entity: &str) -> bool {
        entity == self.0.line() || entity == self.0.document()
    }

    fn stage(&self) -> HookStage {
        HookStage::AfterCommit
    }

    fn follows_deletes(&self) -> bool {
        true
    }

    fn run<'a>(&'a self, state: &'a EngineState, event: HookEvent<'a>) -> HookFuture<'a> {
        Box::pin(async move {
            let documents = touched(&self.0, &event).into_iter().collect();
            self.follow_all(state, documents, event.actor).await?;
            Ok(HookOutcome::Continue)
        })
    }

    /// Five hundred imported lines of one document add it up once.
    fn run_batch<'a>(
        &'a self,
        state: &'a EngineState,
        events: &'a [HookEvent<'a>],
    ) -> BatchFuture<'a> {
        Box::pin(async move {
            let documents = events
                .iter()
                .flat_map(|event| touched(&self.0, event))
                .collect();
            let actor = events.first().and_then(|event| event.actor);
            self.follow_all(state, documents, actor).await
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Bill;

    impl LinedDocument for Bill {
        fn hook_name(&self) -> &'static str {
            "test.bill_totals"
        }
        fn document(&self) -> &'static str {
            "bill"
        }
        fn line(&self) -> &'static str {
            "bill_line"
        }
        fn link(&self) -> &'static str {
            "bill_ref"
        }
        fn deciding(&self) -> &'static [&'static str] {
            &["discount_percent", "currency"]
        }
        fn totals<'a>(
            &'a self,
            _conn: &'a mut PgConnection,
            _state: &'a EngineState,
            _id: Uuid,
        ) -> TotalsFuture<'a> {
            Box::pin(async { Ok(None) })
        }
    }

    fn row(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    fn event<'a>(
        entity: &'a str,
        id: Uuid,
        values: &'a Map<String, Value>,
        previous: Option<&'a Map<String, Value>>,
    ) -> HookEvent<'a> {
        HookEvent {
            entity,
            record_id: Some(id),
            is_create: false,
            values,
            previous,
            actor: None,
        }
    }

    #[test]
    fn a_line_moved_to_another_document_touches_both() {
        let (line, from, to) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let before = row(json!({ "bill_ref": from }));
        let after = row(json!({ "bill_ref": to }));
        assert_eq!(
            touched(&Bill, &event("bill_line", line, &after, Some(&before))),
            vec![(to, vec![]), (from, vec![])]
        );
        assert_eq!(
            touched(&Bill, &event("bill_line", line, &after, Some(&after))),
            vec![(to, vec![])]
        );
    }

    #[test]
    fn amounts_already_stored_are_not_written_again() {
        let d = |text: &str| Decimal::from_str(text).unwrap_or_default();
        let patch = differing(
            [("net", d("240")), ("vat", d("28.5")), ("open", d("268.5"))],
            [Some("240.000000".into()), Some("28.50".into()), None],
        );
        assert_eq!(patch.len(), 1);
        assert_eq!(patch["open"], json!(268.5));
    }

    #[test]
    fn writing_the_totals_is_nobody_elses_change() {
        let done = Some(Followed { from: 4, to: 5 });
        assert_eq!(Followed::version_now(done, 4), 5);
        assert_eq!(
            Followed::version_now(done, 3),
            3,
            "read before another change"
        );
        assert_eq!(Followed::version_now(None, 4), 4);
    }

    #[test]
    fn a_document_follows_only_what_changes_its_sum() {
        let id = Uuid::now_v7();
        let old = row(json!({ "name": "A", "discount_percent": 5 }));
        let renamed = row(json!({ "name": "B", "discount_percent": 5 }));
        let cheaper = row(json!({ "name": "A", "discount_percent": 10 }));
        assert!(touched(&Bill, &event("bill", id, &renamed, Some(&old))).is_empty());
        assert_eq!(
            touched(&Bill, &event("bill", id, &cheaper, Some(&old))),
            vec![(id, vec!["discount_percent"])]
        );
    }
}
