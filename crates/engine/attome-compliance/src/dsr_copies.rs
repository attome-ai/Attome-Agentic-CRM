//! The files that answering a person's access and portability requests leaves
//! in the file store, one folder for each request. A copy made last month
//! holds everything an erasure empties today, and can be downloaded from the
//! request that asked for it, so an erasure takes it away too. What was
//! copied, and the checksum of what was handed over, stay on record with that
//! request.

use attome_core::EngineState;
use attome_types::AppError;
use serde_json::Value;
use uuid::Uuid;

use crate::dsr_subject::Reference;

/// What an erasure's evidence, and the erasure ledger, call such a copy.
pub(crate) const COPIES: &str = "dsr_copy";

/// Where the files of one request are.
fn folder(request_type: &str, request_id: Uuid) -> String {
    format!("dsr-exports/{request_type}/{request_id}")
}

/// Where a request's file of one record type, or of another list, is.
pub(crate) fn object_key(request_type: &str, request_id: Uuid, name: &str) -> String {
    format!("{}/{name}.ndjson", folder(request_type, request_id))
}

/// The stored file one entry of a request's evidence names. An export that
/// found nothing names a file it never wrote, without a checksum. Pure.
pub(crate) fn file_of(entry: &Value) -> Option<&str> {
    let text = |key: &str| entry.get(key).and_then(Value::as_str);
    text("checksum").filter(|sum| !sum.is_empty())?;
    text("object_key")
}

/// What one request for a copy left behind.
pub(crate) struct EarlierCopy {
    pub(crate) request_id: Uuid,
    files: Vec<String>,
    /// The request's evidence once its files are gone; `None` when it has none.
    evidence: Option<String>,
}

impl EarlierCopy {
    /// `None` when no file is there and the evidence names none. Pure.
    fn new(request_id: Uuid, files: Vec<String>, evidence: Option<&str>) -> Option<Self> {
        let mut entries: Option<Vec<Value>> =
            evidence.and_then(|text| serde_json::from_str(text).ok());
        let named = entries.iter().flatten().any(|one| file_of(one).is_some());
        if files.is_empty() && !named {
            return None;
        }
        for entry in entries.iter_mut().flatten() {
            if let Some(entry) = entry.as_object_mut() {
                entry.remove("object_key");
            }
        }
        Some(Self {
            request_id,
            files,
            evidence: entries.map(|entries| Value::Array(entries).to_string()),
        })
    }
}

/// A request for a copy: its id, its type and its evidence.
type Asked = (Uuid, String, Option<String>);

/// What these requests left behind. One that failed half way has files and
/// no evidence yet.
async fn left_by(state: &EngineState, asked: Vec<Asked>) -> Result<Vec<EarlierCopy>, AppError> {
    let mut copies = Vec::new();
    for (id, request_type, evidence) in asked {
        let files =
            attome_storage::mirror::list_prefix(&state.base.storage, &folder(&request_type, id))
                .await
                .map_err(AppError::internal)?
                .into_iter()
                .map(|file| file.key)
                .collect();
        copies.extend(EarlierCopy::new(id, files, evidence.as_deref()));
    }
    Ok(copies)
}

/// The copies made for the person `reference` names, however they were
/// written in the request that asked for one.
pub(crate) async fn find(
    state: &EngineState,
    reference: &Reference,
) -> Result<Vec<EarlierCopy>, AppError> {
    let asked: Vec<(String, Uuid, String, Option<String>)> = sqlx::query_as(
        "SELECT subject_reference, id, request_type, evidence_ref FROM dsr_request \
          WHERE request_type IN ('access', 'portability')",
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let theirs = asked
        .into_iter()
        .filter(|(subject, ..)| Reference::new(state, subject).names_the_same(reference))
        .map(|(_, id, request_type, evidence)| (id, request_type, evidence))
        .collect();
    left_by(state, theirs).await
}

/// Deletes the files, before anything is written about it: an erasure is
/// never on record as done while one of them can still be downloaded. One
/// that is gone already is no fault, so an erasure can be tried again.
pub(crate) async fn delete_files(
    state: &EngineState,
    copies: &[EarlierCopy],
) -> Result<(), AppError> {
    for file in copies.iter().flat_map(|copy| &copy.files) {
        attome_storage::mirror::delete_object(&state.base.storage, file)
            .await
            .map_err(AppError::internal)?;
    }
    Ok(())
}

/// Has the requests that asked for them offer the files no more.
pub(crate) async fn take_off_record(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    copies: &[EarlierCopy],
) -> Result<(), AppError> {
    for copy in copies {
        sqlx::query(
            "UPDATE dsr_request SET evidence_ref = $2, updated_at = NOW(), \
                    row_version = row_version + 1 WHERE id = $1 AND $2 IS NOT NULL",
        )
        .bind(copy.request_id)
        .bind(copy.evidence.as_deref())
        .execute(&mut **tx)
        .await
        .map_err(AppError::internal)?;
    }
    Ok(())
}

/// Takes the copies of these requests away once more: a backup from before
/// the erasure brings back the files and the evidence that names them.
/// Answers how many it found.
pub(crate) async fn take_away_again(
    state: &EngineState,
    requests: &[Uuid],
) -> Result<usize, AppError> {
    if requests.is_empty() {
        return Ok(0);
    }
    let brought_back: Vec<Asked> = sqlx::query_as(
        "SELECT id, request_type, evidence_ref FROM dsr_request \
          WHERE id = ANY($1) AND evidence_ref LIKE '%\"object_key\"%'",
    )
    .bind(requests)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let copies = left_by(state, brought_back).await?;
    if !copies.is_empty() {
        delete_files(state, &copies).await?;
        let mut tx = attome_db::tx::begin(&state.base.db).await?;
        take_off_record(&mut tx, &copies).await?;
        tx.commit().await.map_err(AppError::internal)?;
    }
    Ok(copies.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_that_is_taken_away_leaves_what_was_handed_over_on_record() {
        let id = Uuid::nil();
        let contact = object_key("access", id, "contact");
        assert!(contact.starts_with(&folder("access", id)));
        let evidence = serde_json::json!([
            {"entity_logicalname": "contact", "object_key": contact, "checksum": "ab", "exported_rows": 2},
            {"entity_logicalname": "memory", "object_key": object_key("access", id, "memory"), "checksum": "", "exported_rows": 0},
        ])
        .to_string();
        let copy = EarlierCopy::new(id, vec![contact], Some(&evidence)).expect("a file is stored");
        let left = copy.evidence.expect("it stays on record");
        assert_eq!(
            serde_json::from_str::<Value>(&left).expect("still JSON"),
            serde_json::json!([
                {"entity_logicalname": "contact", "checksum": "ab", "exported_rows": 2},
                {"entity_logicalname": "memory", "checksum": "", "exported_rows": 0},
            ])
        );

        // The first try deleted the file and could not say so.
        assert!(EarlierCopy::new(id, Vec::new(), Some(&evidence)).is_some());
        // Nothing is left to take away.
        assert!(EarlierCopy::new(id, Vec::new(), Some(&left)).is_none());
        assert!(EarlierCopy::new(id, Vec::new(), None).is_none());
        // A copy that failed half way: a file nobody was told of.
        let orphan = EarlierCopy::new(id, vec!["a file".to_owned()], None).expect("a file");
        assert_eq!(orphan.evidence, None);
    }
}
