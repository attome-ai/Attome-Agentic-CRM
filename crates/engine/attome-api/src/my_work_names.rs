//! The names a person's work list shows instead of codes and ids: who asks,
//! what a request is about, and what a request is called.

use std::collections::{HashMap, HashSet};

use attome_core::{EngineState, MyWorkSubject};
use attome_records::entity_crud::{resolve_entity, resolve_visible};
use attome_server::security::SecurityContext;
use attome_types::AppError;
use serde_json::Value;
use uuid::Uuid;

/// What the product's own accounts are called: its imports, flows and jobs.
const PRODUCT: &str = "Attome";

/// Display names of the people `ids`: the account's name, else its email. The
/// product's own accounts are all called by the product's name.
pub(crate) async fn people(
    state: &EngineState,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, String>, AppError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, Option<String>, String)> =
        sqlx::query_as("SELECT id, user_name, email FROM user_account WHERE id = ANY($1)")
            .bind(ids)
            .fetch_all(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .map(|(id, name, email)| (id, person_name(name, email)))
        .collect())
}

/// What a person is called in a list.
fn person_name(name: Option<String>, email: String) -> String {
    if attome_security::accounts::is_reserved_service_email(&email) {
        return PRODUCT.to_owned();
    }
    name.filter(|name| !name.trim().is_empty()).unwrap_or(email)
}

/// The records `refs` points at, by `(record type, id)`: one query per record
/// type, each under the caller's own read access. A record they may not read
/// is left out.
pub(crate) async fn subjects(
    state: &EngineState,
    ctx: &SecurityContext,
    refs: impl IntoIterator<Item = (String, Uuid)>,
) -> HashMap<(String, Uuid), MyWorkSubject> {
    let mut by_entity: HashMap<String, HashSet<Uuid>> = HashMap::new();
    for (entity, id) in refs {
        by_entity.entry(entity).or_default().insert(id);
    }
    let mut out = HashMap::new();
    for (entity, ids) in by_entity {
        let Ok((entity_id, ..)) = resolve_entity(state, &entity).await else {
            continue;
        };
        let ids: Vec<Uuid> = ids.into_iter().collect();
        for (record_id, found) in resolve_visible(state, ctx, entity_id, &ids).await {
            if found.exists {
                out.insert(
                    (entity.clone(), record_id),
                    MyWorkSubject {
                        entity: entity.clone(),
                        record_id,
                        name: found.name.filter(|name| !name.trim().is_empty()),
                    },
                );
            }
        }
    }
    out
}

/// What a request is called: the name its approval process was given, else
/// its action in plain words.
pub(crate) fn request_title(request: &attome_approval::ApprovalRequest) -> String {
    request
        .payload
        .get("process_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map_or_else(|| action_words(&request.action_type), str::to_owned)
}

/// `metadata.changeset_apply` as words: `Changeset apply`.
fn action_words(action_type: &str) -> String {
    let own = action_type
        .rsplit(['.', '/', ':'])
        .next()
        .unwrap_or(action_type);
    let words = own.replace(['_', '-'], " ");
    let words = words.trim();
    let mut letters = words.chars();
    letters.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(letters).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_person_without_a_name_is_shown_by_email_and_the_product_by_its_own() {
        let name = |name: Option<&str>, email: &str| {
            person_name(name.map(str::to_owned), email.to_owned())
        };
        assert_eq!(name(Some("Huda Salem"), "huda@example.com"), "Huda Salem");
        assert_eq!(name(None, "huda@example.com"), "huda@example.com");
        assert_eq!(name(Some("  "), "huda@example.com"), "huda@example.com");
        assert_eq!(name(None, "metric-service@internal.attome"), "Attome");
    }

    #[test]
    fn an_action_code_reads_as_words() {
        assert_eq!(action_words("metadata.changeset_apply"), "Changeset apply");
        assert_eq!(
            action_words("attome-ai/policy-approved:record.update_field"),
            "Update field"
        );
        assert_eq!(action_words("refund"), "Refund");
        assert_eq!(action_words(""), "");
    }
}
