//! `POST /api/v1/names`: the names of people and records a page only knows by
//! id. A change log, a message list or a follow list asks for all its names in
//! one request, so nobody has to read an id.
//!
//! `GET /api/v1/people`: the other direction, a colleague found by name or
//! email, for every field that asks for a person.

use std::collections::{HashMap, HashSet};

use attome_core::{EngineState, ReaderNames};
use attome_server::authz::{Authorized, SelfService};
use attome_types::{AppError, OnePageQuery, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    my_work_names::{people, subjects},
    system_names,
};

/// Most ids one request may name.
const MAX_REFS: usize = 500;

/// The record type of staff accounts.
const PERSON: &str = "user_account";

/// A record known by its id.
#[derive(Debug, Deserialize, ToSchema)]
struct NameRef {
    /// The record type.
    entity: String,
    /// The record's id.
    id: Uuid,
}

#[derive(Debug, Deserialize, ToSchema)]
struct NamesRequest {
    /// The records to name; at most 500.
    #[serde(default)]
    refs: Vec<NameRef>,
    /// The record types to name, by their API names; at most 500.
    #[serde(default)]
    types: Vec<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct LocaleQuery {
    /// The reader's language, such as `ar-SA`; the deployment's own without it.
    pub(crate) locale: Option<String>,
}

/// One record's name.
#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
struct RecordName {
    /// The record type.
    entity: String,
    /// The record's id.
    id: Uuid,
    /// What the record is called; absent when it has no name of its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
struct NamesResponse {
    /// The records found, in no particular order. One the caller may not read,
    /// or that no longer exists, is left out.
    names: Vec<RecordName>,
    /// What each record type asked for is called, by its API name.
    types: HashMap<String, TypeName>,
}

/// What a record type is called.
#[derive(Debug, Serialize, ToSchema)]
struct TypeName {
    /// Its name in the language asked for.
    name: String,
    /// The name it was given when it was made.
    given_name: String,
}

/// The name a record type was given when it was made.
fn given_name(state: &EngineState, entity: &str) -> Option<String> {
    let registry = state.entities.load();
    registry
        .schema(registry.get(entity)?.entity_id)?
        .display_name
        .clone()
}

/// What a record type is called in the reader's language: its translation,
/// else the name it was given.
pub(crate) fn type_name(state: &EngineState, entity: &str, locale: Option<&str>) -> Option<String> {
    let given = given_name(state, entity)?;
    let labels = state.labels.load();
    Some(ReaderNames::new(&labels, locale, &state.deployment_locale()).entity(entity, given))
}

/// Names for ids
///
/// Names a list of records by their ids, each under the caller's own read
/// access, and record types by their API names. A colleague's name is given to
/// every signed-in person. A row that gives access, such as a role given to a
/// person (`user_account_mm_role`), is named by both of its sides for whoever
/// looks after access or reads the audit trail.
#[utoipa::path(
    post,
    path = "/api/v1/names",
    tag = "records",
    params(LocaleQuery),
    request_body = NamesRequest,
    responses(
        (status = 200, description = "Success", body = NamesResponse),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 422, description = "Too many ids", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::ReadOnly,
        None,
        "reads names only",
    )))),
)]
async fn names(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(query): Query<LocaleQuery>,
    Json(request): Json<NamesRequest>,
) -> Result<Json<NamesResponse>, AppError> {
    if request.refs.len() > MAX_REFS || request.types.len() > MAX_REFS {
        return Err(AppError::Validation(format!(
            "at most {MAX_REFS} records and {MAX_REFS} record types can be named at once"
        )));
    }
    let mut person_ids = HashSet::new();
    let mut records = Vec::new();
    let mut system = Vec::new();
    for wanted in request.refs {
        if wanted.entity == PERSON {
            person_ids.insert(wanted.id);
        } else if system_names::covers(&wanted.entity) {
            system.push((wanted.entity, wanted.id));
        } else {
            records.push((wanted.entity, wanted.id));
        }
    }
    let person_ids: Vec<Uuid> = person_ids.into_iter().collect();
    let (persons, found, system) = tokio::join!(
        people(&state, &person_ids),
        subjects(&state, &ctx, records),
        system_names::names(&state, &ctx, system),
    );
    let mut names: Vec<RecordName> = persons?
        .into_iter()
        .map(|(id, name)| RecordName {
            entity: PERSON.to_owned(),
            id,
            name: Some(name),
        })
        .collect();
    names.extend(found.into_values().map(|subject| RecordName {
        entity: subject.entity,
        id: subject.record_id,
        name: subject.name,
    }));
    names.extend(system?.into_iter().map(|((entity, id), name)| RecordName {
        entity,
        id,
        name: Some(name).filter(|name| !name.trim().is_empty()),
    }));
    let types = request
        .types
        .into_iter()
        .filter_map(|entity| {
            let named = TypeName {
                name: type_name(&state, &entity, query.locale.as_deref())?,
                given_name: given_name(&state, &entity)?,
            };
            Some((entity, named))
        })
        .collect();
    Ok(Json(NamesResponse { names, types }))
}

/// A colleague, as a field that asks for a person offers them.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
struct Colleague {
    /// The account's id.
    id: Uuid,
    /// The person's name; the email when they have none.
    name: String,
    /// The email they sign in with.
    email: String,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct PeopleQuery {
    /// Part of the name or the email; everybody without it.
    search: Option<String>,
    /// Only the person with this account id.
    id: Option<Uuid>,
    /// One-based page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// People per page.
    page_size: Option<i64>,
}

/// The people a search finds: the pattern `$1`, never the product's own
/// accounts (`$2`), one account (`$3`), and only people of the units `$4`,
/// where it names any.
const FOUND: &str = "WHERE u.is_active IS NOT FALSE AND u.email NOT ILIKE $2 \
     AND (u.user_name ILIKE $1 OR u.email ILIKE $1) AND ($3::uuid IS NULL OR u.id = $3) \
     AND ($4::uuid[] IS NULL OR u.organization_ref = ANY($4) OR EXISTS ( \
          SELECT 1 FROM user_account_mm_organization m \
           WHERE m.user_ref = u.id AND m.is_deleted = false AND m.organization_ref = ANY($4)))";

/// The pattern for people whose name or email holds `text`, taken literally.
fn holds(text: Option<&str>) -> String {
    let text = text.unwrap_or_default().trim();
    let literal = text
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{literal}%")
}

/// Find a colleague
///
/// The active accounts whose name or email holds the text, by name. Every
/// signed-in person may look a colleague up; somebody who is kept to their
/// own companies finds the people of those companies. The product's own
/// accounts are left out.
#[utoipa::path(
    get,
    path = "/api/v1/people",
    tag = "records",
    params(PeopleQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<Colleague>),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn find_people(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(query): Query<PeopleQuery>,
) -> Result<Json<PaginatedResponse<Colleague>>, AppError> {
    let window = OnePageQuery {
        page: query.page,
        page_size: query.page_size,
    }
    .window();
    let pattern = holds(query.search.as_deref());
    let own = format!(
        "%{}",
        attome_security::accounts::SERVICE_PRINCIPAL_EMAIL_DOMAIN
    );
    let units = attome_security::company_walls::reach(&state.base.db, ctx.user_id).await?;
    let db = &state.base.db_readonly;
    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM user_account u {FOUND}"))
        .bind(&pattern)
        .bind(&own)
        .bind(query.id)
        .bind(&units)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
    let items: Vec<Colleague> = sqlx::query_as(&format!(
        "SELECT u.id, COALESCE(NULLIF(btrim(u.user_name), ''), u.email) AS name, u.email \
           FROM user_account u {FOUND} \
          ORDER BY lower(COALESCE(NULLIF(btrim(u.user_name), ''), u.email)), u.id \
          LIMIT $5 OFFSET $6"
    ))
    .bind(&pattern)
    .bind(&own)
    .bind(query.id)
    .bind(&units)
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    Ok(Json(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    )))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/names", post(names))
        .route("/api/v1/people", get(find_people))
}

/// This file's part of the OpenAPI document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(names, find_people))]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::holds;

    #[test]
    fn a_search_takes_its_signs_literally() {
        assert_eq!(holds(None), "%%");
        assert_eq!(holds(Some(" sara ")), "%sara%");
        assert_eq!(holds(Some("50%_a\\b")), "%50\\%\\_a\\\\b%");
    }
}
