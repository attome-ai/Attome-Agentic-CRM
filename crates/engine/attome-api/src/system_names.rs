//! What the rows of the platform's own tables are called. The audit trail
//! records a role given to somebody as one row that ties the two together; an
//! id says nothing about it, "Sales manager — Sara Ahmed" does.

use std::collections::{HashMap, HashSet};

use attome_core::{EngineState, quote_ident};
use attome_server::{authz::AdminArea, security::SecurityContext};
use attome_types::AppError;
use uuid::Uuid;

/// Who may read these names: whoever looks after access or data, or reads what
/// was recorded about it.
const READERS: [AdminArea; 6] = [
    AdminArea::Audit,
    AdminArea::Compliance,
    AdminArea::Roles,
    AdminArea::Users,
    AdminArea::Security,
    AdminArea::Integrations,
];

/// Tables whose rows have a name of their own.
const NAMED: [&str; 8] = [
    "access_review",
    "approval_policy",
    "approval_process",
    "data_domain",
    "field_security_profile",
    "permission_set",
    "position",
    "webportal_role",
];

/// One side of a tie: the column that points at it, and its table.
type Side = (&'static str, &'static str);

/// Tables whose rows tie two things together: the table, what was given, and
/// who or what it was given to.
const TIES: [(&str, Side, Side); 12] = [
    (
        "user_account_mm_role",
        ("role_ref", "role"),
        ("user_ref", "user_account"),
    ),
    (
        "user_account_mm_team",
        ("team_ref", "team"),
        ("user_ref", "user_account"),
    ),
    (
        "user_account_mm_position",
        ("position_ref", "position"),
        ("user_ref", "user_account"),
    ),
    (
        "user_account_mm_organization",
        ("organization_ref", "organization"),
        ("user_ref", "user_account"),
    ),
    (
        "user_account_mm_privilege",
        ("privilege_ref", "privilege"),
        ("user_ref", "user_account"),
    ),
    (
        "role_mm_privilege",
        ("privilege_ref", "privilege"),
        ("role_ref", "role"),
    ),
    ("role_mm_team", ("role_ref", "role"), ("team_ref", "team")),
    (
        "role_mm_entity_access",
        ("entity_ref", "entity_info"),
        ("role_ref", "role"),
    ),
    (
        "role_mm_field_security_profile",
        ("profile_ref", "field_security_profile"),
        ("role_ref", "role"),
    ),
    (
        "approval_delegation",
        ("from_user", "user_account"),
        ("to_user", "user_account"),
    ),
    (
        "impersonation_consent",
        ("subject_ref", "user_account"),
        ("actor_ref", "user_account"),
    ),
    (
        "impersonation_session",
        ("subject_ref", "user_account"),
        ("actor_ref", "user_account"),
    ),
];

/// The columns the rows of `table` are named by: the second where the first is
/// empty, the same one twice where there is no other.
fn name_columns(table: &str) -> (&'static str, &'static str) {
    match table {
        "user_account" => ("user_name", "email"),
        "entity_info" => ("name", "logicalname"),
        _ => ("name", "name"),
    }
}

/// The query for the names of a table's rows by their ids; `None` for a table
/// this module does not name. Only the constants above are written into it.
fn query_for(table: &str) -> Option<String> {
    if let Some(named) = NAMED.iter().find(|named| **named == table) {
        return Some(format!(
            "SELECT id, name::text FROM {} WHERE id = ANY($1)",
            quote_ident(named)
        ));
    }
    let (tie, given, to) = TIES.iter().find(|(tie, ..)| *tie == table)?;
    let (given_name, given_else) = name_columns(given.1);
    let (to_name, to_else) = name_columns(to.1);
    Some(format!(
        "SELECT t.id, concat_ws(' — ', \
                COALESCE(NULLIF(btrim(g.{given_name}), ''), g.{given_else}), \
                COALESCE(NULLIF(btrim(w.{to_name}), ''), w.{to_else})) \
           FROM {tie} t \
           LEFT JOIN {given} g ON g.id = t.{given_ref} \
           LEFT JOIN {to} w ON w.id = t.{to_ref} \
          WHERE t.id = ANY($1)",
        given_name = quote_ident(given_name),
        given_else = quote_ident(given_else),
        to_name = quote_ident(to_name),
        to_else = quote_ident(to_else),
        tie = quote_ident(tie),
        given = quote_ident(given.1),
        given_ref = quote_ident(given.0),
        to = quote_ident(to.1),
        to_ref = quote_ident(to.0),
    ))
}

/// Whether this module names the rows of `table`.
pub(crate) fn covers(table: &str) -> bool {
    NAMED.contains(&table) || TIES.iter().any(|(tie, ..)| *tie == table)
}

/// The names of the rows `refs`, by `(table, id)`: one query per table. A row
/// that is gone is left out, and so is every row for a caller who neither
/// looks after access nor reads what was recorded about it.
pub(crate) async fn names(
    state: &EngineState,
    ctx: &SecurityContext,
    refs: Vec<(String, Uuid)>,
) -> Result<HashMap<(String, Uuid), String>, AppError> {
    let mut found = HashMap::new();
    if refs.is_empty() || !READERS.into_iter().any(|area| area.held_by(ctx)) {
        return Ok(found);
    }
    let mut by_table: HashMap<String, HashSet<Uuid>> = HashMap::new();
    for (table, id) in refs {
        by_table.entry(table).or_default().insert(id);
    }
    for (table, ids) in by_table {
        let Some(sql) = query_for(&table) else {
            continue;
        };
        let ids: Vec<Uuid> = ids.into_iter().collect();
        let rows: Vec<(Uuid, String)> = sqlx::query_as(&sql)
            .bind(&ids)
            .fetch_all(&state.base.db)
            .await
            .map_err(AppError::internal)?;
        found.extend(
            rows.into_iter()
                .map(|(id, name)| ((table.clone(), id), name)),
        );
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tie_is_named_by_what_was_given_and_to_whom() {
        let sql = query_for("user_account_mm_role").expect("a tie");
        assert!(sql.contains(r#"FROM "user_account_mm_role" t"#), "{sql}");
        assert!(
            sql.contains(r#"LEFT JOIN "role" g ON g.id = t."role_ref""#),
            "{sql}"
        );
        assert!(
            sql.contains(r#"LEFT JOIN "user_account" w ON w.id = t."user_ref""#),
            "{sql}"
        );
    }

    #[test]
    fn a_person_is_named_by_their_name_or_else_by_their_email() {
        let person = |side: &str| {
            format!(r#"COALESCE(NULLIF(btrim({side}."user_name"), ''), {side}."email")"#)
        };
        let sql = query_for("user_account_mm_role").expect("a tie");
        assert!(sql.contains(&person("w")), "{sql}");
        assert!(sql.contains(r#"btrim(g."name")"#), "{sql}");
        // Who hands an approval over is a person as much as who takes it.
        let sql = query_for("approval_delegation").expect("a tie");
        assert!(sql.contains(&person("g")), "{sql}");
        assert!(sql.contains(&person("w")), "{sql}");
    }

    #[test]
    fn a_record_type_is_named_by_its_name_or_else_by_its_api_name() {
        let sql = query_for("role_mm_entity_access").expect("a tie");
        let named = r#"COALESCE(NULLIF(btrim(g."name"), ''), g."logicalname")"#;
        assert!(sql.contains(named), "{sql}");
    }

    #[test]
    fn only_the_listed_tables_are_ever_written_into_a_query() {
        assert!(query_for("user_account; DROP TABLE role").is_none());
        assert!(!covers("account"));
        assert!(covers("position"));
        assert!(NAMED.iter().all(|table| query_for(table).is_some()));
        assert!(TIES.iter().all(|(table, ..)| query_for(table).is_some()));
    }
}
