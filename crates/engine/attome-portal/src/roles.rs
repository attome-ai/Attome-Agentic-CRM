//! Portal roles and grants (D-574, D-575, D-576 item 4, D-579). Business
//! logic only; the `Admin` handlers are in [`crate::admin`].
//!
//! A portal role belongs to one portal. A grant gives one role actions on one
//! entity, scoped by **1 to 3 row conditions** (ANDed; an unconditioned grant
//! is refused, D-574), with a **field profile** that is default-deny (D-575).
//! A portal user holds exactly one role (D-579).
//!
//! Everything a grant says is validated here, at admin-write time, against
//! live metadata, so the request path ([`crate::context`]) only ever resolves
//! grants that were valid when written.
//!
//! Two rules from the 2026-09-23 code review (plan §9.5):
//!
//! - **G-3.** A grant that can create, update or delete needs at least one
//!   condition bound to the caller (`value_ref`). A literal such as
//!   `status ne 99` is not a boundary between customers, so a grant with only
//!   literal conditions is read-only reference data, reported as `public`.
//!   The portal's one **visitor role** (N18-T9) is the exception: it has no
//!   caller to bind to, so its grants carry only literal conditions, and it may
//!   create (a lead form, a booking request) but never update or delete. No
//!   account can hold it.
//! - **I-8.** A readable or writable lookup needs a read grant, in the same
//!   role, on the lookup's target. The request path enforces the target's
//!   scope on every value either way; this check stops an admin configuring a
//!   lookup that could never show anything.

use std::collections::HashSet;

use attome_core::{AttrInfo, EntityMetaRegistry, FieldType};
use attome_server::security::{ConditionOperator, GrantCondition};
use attome_types::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

pub const MAX_CONDITIONS: usize = 3;

/// Entities a portal grant may never name: staff identity and security,
/// audit, AI, S2S, notifications, integrations, and the portal's own identity
/// entities.
pub const DENIED_ENTITY_PREFIXES: &[&str] = &[
    "audit_",
    "ai_",
    "s2s_",
    "notification_",
    "integration_",
    "webportal",
];

/// The platform's core entities, by exact name: staff identity, access
/// control and the generic record-attached entities (notes, activity,
/// communication, tags). v1 denied these with one `xrm_core_` prefix; v2
/// entities carry no prefix (V2-D483), so the set is spelled out. A name here
/// is refused for portal exposure, a custom entity that merely starts with one
/// of these words is not.
pub const DENIED_CORE_ENTITIES: &[&str] = &[
    "organization",
    "team",
    "user_account",
    "user_account_mm_team",
    "user_account_mm_privilege",
    "privilege",
    "role",
    "api_key",
    "authentication_type",
    "license",
    "note",
    "activity",
    "communication",
    "communication_event",
    "follow",
    "tag_category",
    "tag_item",
    "glossary_term",
    "record_relationship",
    "profiler_finding",
    "autovalue",
    "reminder",
    "saved_search",
];

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct ConditionSpec {
    pub field: String,
    /// `eq`, `ne`, `gt`, `lt`, `gte`, `lte` or `in`.
    pub operator: String,
    /// A literal (an array for `in`). Exactly one of `value` and `value_ref`.
    #[serde(default)]
    pub value: Option<Value>,
    /// `@portal_user.id`, or `@portal_user.<lookup field>` (e.g.
    /// `@portal_user.account_ref`). Only with `eq`. Resolved per request; a
    /// null or missing value matches no row.
    ///
    /// `field` may be `id`, the record's own key, with `eq` only: that is how
    /// a role reaches the portal user's own parent record
    /// (`id = @portal_user.company_ref`).
    #[serde(default)]
    pub value_ref: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct FieldSpec {
    pub field: String,
    #[serde(default)]
    pub can_read: bool,
    #[serde(default)]
    pub can_write: bool,
    /// Filter and sort. Requires `can_read`.
    #[serde(default)]
    pub can_filter: bool,
    /// Required to list an `is_sensitive` field at all.
    #[serde(default)]
    pub allow_sensitive: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
pub struct GrantSpec {
    #[serde(default)]
    pub can_read: bool,
    #[serde(default)]
    pub can_create: bool,
    #[serde(default)]
    pub can_update: bool,
    #[serde(default)]
    pub can_delete: bool,
    /// 1 to 3, ANDed. Never empty.
    pub conditions: Vec<ConditionSpec>,
    #[serde(default)]
    pub fields: Vec<FieldSpec>,
    /// N18-T9: 2 to 4 fields that, given together and all matching, look up
    /// one record (an order by its number and the phone it was placed with)
    /// within the conditions above, even without `can_read`. The answer is
    /// one record's readable fields or not found; attempts are limited per
    /// chat and per value. Empty (the default) allows no lookup.
    #[serde(default)]
    pub lookup_fields: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RoleDetail {
    pub id: Uuid,
    pub webportal_id: Uuid,
    pub name: String,
    /// The role of people who are not signed in.
    pub is_visitor: bool,
}

pub fn parse_operator(op: &str) -> Option<ConditionOperator> {
    Some(match op {
        "eq" => ConditionOperator::Eq,
        "ne" => ConditionOperator::Ne,
        "gt" => ConditionOperator::Gt,
        "lt" => ConditionOperator::Lt,
        "gte" => ConditionOperator::Gte,
        "lte" => ConditionOperator::Lte,
        "in" => ConditionOperator::In,
        _ => return None,
    })
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::Validation(msg.into())
}

/// The lookup fields of `webportal_user` a `value_ref` may name.
fn portal_user_lookups(registry: &EntityMetaRegistry) -> HashSet<String> {
    registry
        .get("webportal_user")
        .map(|meta| {
            meta.attrs
                .iter()
                .filter(|a| FieldType::from_int(a.field_type_int) == Some(FieldType::Lookup))
                .map(|a| a.logicalname.clone())
                .collect()
        })
        .unwrap_or_default()
}

/// Validates a `value_ref`. `Ok` for `@portal_user.id` and for
/// `@portal_user.<f>` where `f` is a lookup on `webportal_user`.
pub fn validate_value_ref(registry: &EntityMetaRegistry, value_ref: &str) -> Result<(), AppError> {
    match value_ref.strip_prefix("@portal_user.") {
        Some("id") => Ok(()),
        Some(field) if portal_user_lookups(registry).contains(field) => Ok(()),
        _ => Err(invalid(format!(
            "value_ref '{value_ref}' must be @portal_user.id or @portal_user.<a lookup field of webportal_user>"
        ))),
    }
}

fn entity_allowed(logicalname: &str) -> bool {
    !DENIED_CORE_ENTITIES.contains(&logicalname)
        && !DENIED_ENTITY_PREFIXES
            .iter()
            .any(|prefix| logicalname.starts_with(prefix))
}

/// Whether a lookup pointing at `target` may be shown to a portal. A lookup to
/// `webportal_user` (an opaque portal user id, e.g. the portal user field)
/// may; a lookup into staff identity, security, audit or the other denied
/// entities may not (D-575 item 4: no staff id ever reaches a portal).
pub fn lookup_target_allowed(target: &str) -> bool {
    target == "webportal_user" || entity_allowed(target)
}

/// True when no condition is bound to the caller: every portal user of the
/// role sees the same rows. Only a read-only grant may be public (G-3).
pub fn is_public(spec: &GrantSpec) -> bool {
    !spec.conditions.iter().any(|c| c.value_ref.is_some())
}

/// The fewest and most fields a lookup names.
pub const LOOKUP_FIELDS: std::ops::RangeInclusive<usize> = 2..=4;

/// N18-T9: a lookup names 2 to 4 distinct plain fields of the entity, none
/// sensitive or a file, and the grant lists a readable field to answer with.
fn validate_lookup(attrs: &[AttrInfo], entity: &str, spec: &GrantSpec) -> Result<(), AppError> {
    if spec.lookup_fields.is_empty() {
        return Ok(());
    }
    if !LOOKUP_FIELDS.contains(&spec.lookup_fields.len()) {
        return Err(invalid(
            "a lookup names 2 to 4 fields that must all match: one alone could be guessed",
        ));
    }
    let mut seen = HashSet::new();
    for field in &spec.lookup_fields {
        if !seen.insert(field.as_str()) {
            return Err(invalid(format!("lookup field '{field}' is listed twice")));
        }
        let attr = attrs
            .iter()
            .find(|a| &a.logicalname == field)
            .ok_or_else(|| invalid(format!("'{field}' is not a field of '{entity}'")))?;
        if attr.is_read_gated() || attr.is_file_backed() {
            return Err(invalid(format!(
                "'{field}' is sensitive or a file, and cannot be a lookup field"
            )));
        }
    }
    if !spec.fields.iter().any(|f| f.can_read) {
        return Err(invalid(
            "a lookup answers with the record's readable fields: list at least one",
        ));
    }
    Ok(())
}

/// N18-T9: the fields role `role_id`'s grant on `entity` looks a record up
/// by; empty when it has no such grant or allows no lookup.
pub async fn lookup_fields(
    conn: &mut PgConnection,
    role_id: Uuid,
    entity: &str,
) -> Result<Vec<String>, AppError> {
    let found: Option<Vec<String>> = sqlx::query_scalar(
        "SELECT lookup_fields FROM webportal_grant WHERE role_id = $1 AND entity_logicalname = $2",
    )
    .bind(role_id)
    .bind(entity)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(found.unwrap_or_default())
}

/// Validates a grant against live metadata. `portal_user_field` is the
/// portal's configured stamp field for this entity, if any; `visitor_role`
/// whether the grant is for the portal's visitor role.
pub fn validate_grant(
    registry: &EntityMetaRegistry,
    engine_owned: &HashSet<String>,
    entity: &str,
    spec: &GrantSpec,
    portal_user_field: Option<&str>,
    visitor_role: bool,
) -> Result<(), AppError> {
    if !entity_allowed(entity) || engine_owned.contains(entity) {
        return Err(invalid(format!(
            "'{entity}' cannot be exposed to a web portal"
        )));
    }
    let meta = registry
        .get(entity)
        .ok_or_else(|| invalid(format!("'{entity}' is not a registered entity")))?;
    if meta.is_append_only {
        return Err(invalid(format!("'{entity}' is append-only")));
    }
    let attrs: &[AttrInfo] = &meta.attrs;

    if spec.conditions.is_empty() {
        return Err(invalid(
            "a portal grant needs at least one row condition; an unconditioned grant would expose every record",
        ));
    }
    if spec.conditions.len() > MAX_CONDITIONS {
        return Err(invalid(format!(
            "a portal grant has at most {MAX_CONDITIONS} row conditions"
        )));
    }
    if visitor_role {
        if spec.can_update || spec.can_delete {
            return Err(invalid(
                "the visitor role can read and create, never update or delete",
            ));
        }
        if !is_public(spec) {
            return Err(invalid(
                "the visitor role has no signed-in user, so its conditions need a literal value",
            ));
        }
    } else if (spec.can_create || spec.can_update || spec.can_delete) && is_public(spec) {
        return Err(invalid(
            "a grant that can create, update or delete needs a condition bound to the portal user \
             (value_ref); a grant with only literal conditions is read-only reference data",
        ));
    }
    for c in &spec.conditions {
        let op = parse_operator(&c.operator)
            .ok_or_else(|| invalid(format!("unknown operator '{}'", c.operator)))?;
        if c.field == "id" {
            if op != ConditionOperator::Eq {
                return Err(invalid("a condition on `id` must use `eq`"));
            }
            match (&c.value, &c.value_ref) {
                (Some(v), None) if v.as_str().and_then(|s| s.parse::<Uuid>().ok()).is_some() => {}
                (None, Some(r)) => validate_value_ref(registry, r)?,
                _ => {
                    return Err(invalid(
                        "a condition on `id` needs a UUID `value` or a `value_ref`",
                    ));
                }
            }
            continue;
        }
        let probe_value = match (&c.value, &c.value_ref) {
            (Some(v), None) => v.clone(),
            (None, Some(r)) => {
                validate_value_ref(registry, r)?;
                if op != ConditionOperator::Eq {
                    return Err(invalid("a value_ref condition must use `eq`"));
                }
                // A syntactically valid stand-in, so the render check below
                // proves the field and operator combination.
                Value::String(Uuid::nil().to_string())
            }
            _ => return Err(invalid("give exactly one of `value` and `value_ref`")),
        };
        let probe = GrantCondition {
            field_logicalname: c.field.clone(),
            operator: op,
            value: probe_value,
            hop: None,
        };
        if c.value_ref.is_some() {
            // Only the field's eligibility matters for a reference.
            attome_security::conditions::eligible_condition_field(attrs, &c.field)
                .map_err(|e| invalid(format!("condition on '{}': {e}", c.field)))?;
        } else {
            attome_security::conditions::render_condition(&probe, attrs, "t", 1)
                .map_err(|e| invalid(format!("condition on '{}': {e}", c.field)))?;
        }
    }

    validate_lookup(attrs, entity, spec)?;

    let mut seen = HashSet::new();
    for f in &spec.fields {
        if !seen.insert(f.field.as_str()) {
            return Err(invalid(format!("'{}' is listed twice", f.field)));
        }
        let attr = attrs
            .iter()
            .find(|a| a.logicalname == f.field)
            .ok_or_else(|| invalid(format!("'{}' is not a field of '{entity}'", f.field)))?;
        if attr.is_read_gated() && !f.allow_sensitive {
            return Err(invalid(format!(
                "'{}' is sensitive; set allow_sensitive to expose it to a portal",
                f.field
            )));
        }
        let field_type = FieldType::from_int(attr.field_type_int);
        // A portal downloads (read) and uploads (write, D-774) a file field's
        // files, but never filters or sorts on one.
        if attr.is_file_backed() && f.can_filter {
            return Err(invalid(format!(
                "'{}' is a file field; portals can't filter or sort on it",
                f.field
            )));
        }
        if field_type == Some(FieldType::Lookup)
            && let Some(target) = attr.lookup_entity_ref.and_then(|id| registry.get_by_id(id))
        {
            if !lookup_target_allowed(&target.logicalname) {
                return Err(invalid(format!(
                    "'{}' points at '{}', which a portal may never see",
                    f.field, target.logicalname
                )));
            }
            // Only the engine sets a portal user reference (the stamp).
            if target.logicalname == "webportal_user" && f.can_write {
                return Err(invalid(format!(
                    "'{}' points at a portal user and cannot be writable",
                    f.field
                )));
            }
        }
        if f.can_filter {
            if !f.can_read {
                return Err(invalid(format!(
                    "'{}': filtering on a field that cannot be read leaks its value",
                    f.field
                )));
            }
            attome_security::conditions::eligible_condition_field(attrs, &f.field)
                .map_err(|e| invalid(format!("'{}' cannot be filtered: {e}", f.field)))?;
        }
        if f.can_write && portal_user_field == Some(f.field.as_str()) {
            return Err(invalid(format!(
                "'{}' records the portal user and is set by the engine; it cannot be writable",
                f.field
            )));
        }
    }
    Ok(())
}

pub(crate) async fn lock(conn: &mut PgConnection, key: String) -> Result<(), AppError> {
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, hashtext($2))")
        .bind(crate::ADVISORY_LOCK_NAMESPACE)
        .bind(key)
        .fetch_one(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    if locked {
        Ok(())
    } else {
        Err(AppError::Conflict(
            "busy_now: another request is changing this portal role; retry",
        ))
    }
}

/// A portal that has users (roles are meaningless on an anonymous one).
async fn ensure_portal_with_users(
    conn: &mut PgConnection,
    portal_id: Uuid,
) -> Result<(), AppError> {
    let portal = crate::provision::load_portal(conn, portal_id).await?;
    if !portal.portal_type.has_users() {
        return Err(invalid("an anonymous web portal has no users or roles"));
    }
    Ok(())
}

async fn ensure_role_in_portal(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
) -> Result<(), AppError> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM webportal_role WHERE id = $1 AND webportal_id = $2)",
    )
    .bind(role_id)
    .bind(portal_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if exists {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

pub async fn create_role(
    conn: &mut PgConnection,
    portal_id: Uuid,
    name: &str,
    is_visitor: bool,
) -> Result<RoleDetail, AppError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(invalid("name is required (at most 200 characters)"));
    }
    ensure_portal_with_users(conn, portal_id).await?;
    // No conflict target: the name and the one-visitor-role index both count.
    let id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO webportal_role (webportal_id, name, is_visitor) VALUES ($1, $2, $3) \
         ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(portal_id)
    .bind(name)
    .bind(is_visitor)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let Some(id) = id else {
        let named: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM webportal_role WHERE webportal_id = $1 AND name = $2)",
        )
        .bind(portal_id)
        .bind(name)
        .fetch_one(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        return Err(AppError::Conflict(if named {
            "name_taken: this portal already has a role with this name"
        } else {
            "visitor_role_exists: this portal already has a visitor role"
        }));
    };
    Ok(RoleDetail {
        id,
        webportal_id: portal_id,
        name: name.to_owned(),
        is_visitor,
    })
}

/// Whether `role_id` is its portal's visitor role.
async fn is_visitor_role(conn: &mut PgConnection, role_id: Uuid) -> Result<bool, AppError> {
    sqlx::query_scalar("SELECT is_visitor FROM webportal_role WHERE id = $1")
        .bind(role_id)
        .fetch_one(&mut *conn)
        .await
        .map_err(AppError::internal)
}

async fn portal_user_field(
    conn: &mut PgConnection,
    portal_id: Uuid,
    entity: &str,
) -> Result<Option<String>, AppError> {
    let field: Option<Option<String>> = sqlx::query_scalar(
        "SELECT portal_user_field FROM webportal_entity \
         WHERE webportal_id = $1 AND entity_logicalname = $2",
    )
    .bind(portal_id)
    .bind(entity)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(field.flatten())
}

/// Replaces the role's grant on `entity` (validated first).
pub async fn put_grant(
    conn: &mut PgConnection,
    registry: &EntityMetaRegistry,
    engine_owned: &HashSet<String>,
    portal_id: Uuid,
    role_id: Uuid,
    entity: &str,
    spec: &GrantSpec,
) -> Result<(), AppError> {
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    lock(conn, format!("attome-portal/role:{role_id}")).await?;
    let stamp_field = portal_user_field(conn, portal_id, entity).await?;
    let visitor_role = is_visitor_role(conn, role_id).await?;
    validate_grant(
        registry,
        engine_owned,
        entity,
        spec,
        stamp_field.as_deref(),
        visitor_role,
    )?;
    require_lookup_target_grants(conn, registry, role_id, entity, spec).await?;

    sqlx::query("DELETE FROM webportal_grant WHERE role_id = $1 AND entity_logicalname = $2")
        .bind(role_id)
        .bind(entity)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    let grant_id: Uuid = sqlx::query_scalar(
        "INSERT INTO webportal_grant \
           (role_id, entity_logicalname, can_read, can_create, can_update, can_delete, \
            lookup_fields) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(role_id)
    .bind(entity)
    .bind(spec.can_read)
    .bind(spec.can_create)
    .bind(spec.can_update)
    .bind(spec.can_delete)
    .bind(&spec.lookup_fields)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    for (ordinal, c) in spec.conditions.iter().enumerate() {
        let op = parse_operator(&c.operator).ok_or_else(|| invalid("unknown operator"))?;
        sqlx::query(
            "INSERT INTO webportal_grant_condition \
               (grant_id, ordinal, field_logicalname, operator, value, value_ref) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(grant_id)
        .bind(i16::try_from(ordinal).map_err(AppError::internal)?)
        .bind(&c.field)
        .bind(op as i16)
        .bind(&c.value)
        .bind(&c.value_ref)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    }
    for f in &spec.fields {
        sqlx::query(
            "INSERT INTO webportal_grant_field \
               (grant_id, field_logicalname, can_read, can_write, can_filter, allow_sensitive) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(grant_id)
        .bind(&f.field)
        .bind(f.can_read)
        .bind(f.can_write)
        .bind(f.can_filter)
        .bind(f.allow_sensitive)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    }
    Ok(())
}

/// I-8 at write time: every readable or writable lookup (other than one to
/// the portal user) needs a read grant on its target in the same role.
async fn require_lookup_target_grants(
    conn: &mut PgConnection,
    registry: &EntityMetaRegistry,
    role_id: Uuid,
    entity: &str,
    spec: &GrantSpec,
) -> Result<(), AppError> {
    let Some(meta) = registry.get(entity) else {
        return Ok(());
    };
    for f in spec.fields.iter().filter(|f| f.can_read || f.can_write) {
        let Some(target) = meta
            .attrs
            .iter()
            .find(|a| a.logicalname == f.field)
            .filter(|a| FieldType::from_int(a.field_type_int) == Some(FieldType::Lookup))
            .and_then(|a| a.lookup_entity_ref)
            .and_then(|id| registry.get_by_id(id))
            .map(|t| t.logicalname.clone())
        else {
            continue;
        };
        if target == "webportal_user" {
            continue;
        }
        let readable = if target == entity {
            spec.can_read
        } else {
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM webportal_grant \
                 WHERE role_id = $1 AND entity_logicalname = $2 AND can_read)",
            )
            .bind(role_id)
            .bind(&target)
            .fetch_one(&mut *conn)
            .await
            .map_err(AppError::internal)?
        };
        if !readable {
            return Err(invalid(format!(
                "'{}' points at '{target}'; give this role a read grant on '{target}' first, \
                 or its values could never be shown or written",
                f.field
            )));
        }
    }
    Ok(())
}

pub async fn delete_grant(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
    entity: &str,
) -> Result<(), AppError> {
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    lock(conn, format!("attome-portal/role:{role_id}")).await?;
    let deleted =
        sqlx::query("DELETE FROM webportal_grant WHERE role_id = $1 AND entity_logicalname = $2")
            .bind(role_id)
            .bind(entity)
            .execute(&mut *conn)
            .await
            .map_err(AppError::internal)?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Gives a portal user their one role (replacing any previous one).
pub async fn assign_role(
    conn: &mut PgConnection,
    portal_id: Uuid,
    user_id: Uuid,
    role_id: Uuid,
) -> Result<(), AppError> {
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    if is_visitor_role(conn, role_id).await? {
        return Err(invalid(
            "the visitor role is for people who are not signed in; no account can hold it",
        ));
    }
    let in_portal: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM webportal_user \
         WHERE id = $1 AND webportal_ref = $2 AND is_active IS NOT FALSE)",
    )
    .bind(user_id)
    .bind(portal_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if !in_portal {
        return Err(AppError::NotFound);
    }
    sqlx::query(
        "INSERT INTO webportal_user_role (webportal_user_id, role_id) VALUES ($1, $2) \
         ON CONFLICT (webportal_user_id) DO UPDATE SET role_id = EXCLUDED.role_id, assigned_at = NOW()",
    )
    .bind(user_id)
    .bind(role_id)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Sets the portal's configuration for `entity`: the lookup to
/// `webportal_user` that records the portal user on create. Refused if
/// any grant of this portal makes that field writable.
pub async fn put_entity_config(
    conn: &mut PgConnection,
    registry: &EntityMetaRegistry,
    portal_id: Uuid,
    entity: &str,
    portal_user_field: Option<&str>,
) -> Result<(), AppError> {
    ensure_portal_with_users(conn, portal_id).await?;
    if !entity_allowed(entity) {
        return Err(invalid(format!(
            "'{entity}' cannot be exposed to a web portal"
        )));
    }
    let meta = registry
        .get(entity)
        .ok_or_else(|| invalid(format!("'{entity}' is not a registered entity")))?;
    if let Some(field) = portal_user_field {
        let portal_user_entity = registry
            .get("webportal_user")
            .ok_or_else(|| AppError::internal("webportal_user is not registered"))?;
        let ok = meta.attrs.iter().any(|a| {
            a.logicalname == field
                && FieldType::from_int(a.field_type_int) == Some(FieldType::Lookup)
                && a.lookup_entity_ref == Some(portal_user_entity.entity_id)
        });
        if !ok {
            return Err(invalid(format!(
                "'{field}' must be a lookup on '{entity}' to webportal_user"
            )));
        }
        let writable: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM webportal_grant_field f \
             JOIN webportal_grant g ON g.id = f.grant_id \
             JOIN webportal_role r ON r.id = g.role_id \
             WHERE r.webportal_id = $1 AND g.entity_logicalname = $2 \
               AND f.field_logicalname = $3 AND f.can_write)",
        )
        .bind(portal_id)
        .bind(entity)
        .bind(field)
        .fetch_one(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        if writable {
            return Err(invalid(format!(
                "a grant makes '{field}' writable; remove that before using it to record the portal user"
            )));
        }
    }
    sqlx::query(
        "INSERT INTO webportal_entity (webportal_id, entity_logicalname, portal_user_field) \
         VALUES ($1, $2, $3) \
         ON CONFLICT (webportal_id, entity_logicalname) DO UPDATE SET portal_user_field = EXCLUDED.portal_user_field",
    )
    .bind(portal_id)
    .bind(entity)
    .bind(portal_user_field)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

// ── Admin reads and role lifecycle (plan §9.5 G-8) ──────────────────────────

/// The inverse of [`parse_operator`].
pub fn operator_name(op: ConditionOperator) -> &'static str {
    match op {
        ConditionOperator::Eq => "eq",
        ConditionOperator::Ne => "ne",
        ConditionOperator::Gt => "gt",
        ConditionOperator::Lt => "lt",
        ConditionOperator::Gte => "gte",
        ConditionOperator::Lte => "lte",
        ConditionOperator::In => "in",
        ConditionOperator::Expression => "expression",
    }
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RoleSummary {
    pub id: Uuid,
    pub name: String,
    /// The role of people who are not signed in.
    pub is_visitor: bool,
    /// Portal users holding this role.
    pub user_count: i64,
}

/// A grant as stored, with the G-3 label: `public` when no condition is bound
/// to the portal user: a read-only grant, or one of the visitor role's.
#[derive(Debug, Serialize, ToSchema)]
pub struct GrantView {
    pub entity: String,
    pub can_read: bool,
    pub can_create: bool,
    pub can_update: bool,
    pub can_delete: bool,
    pub public: bool,
    pub conditions: Vec<ConditionSpec>,
    pub fields: Vec<FieldSpec>,
    /// The fields a lookup must match, all of them; empty for none.
    pub lookup_fields: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RoleView {
    pub id: Uuid,
    pub webportal_id: Uuid,
    pub name: String,
    /// The role of people who are not signed in.
    pub is_visitor: bool,
    pub user_count: i64,
    pub grants: Vec<GrantView>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct EntityConfigView {
    pub entity: String,
    pub portal_user_field: Option<String>,
}

/// Every role of a portal, by name.
pub async fn list_roles(
    conn: &mut PgConnection,
    portal_id: Uuid,
) -> Result<Vec<RoleSummary>, AppError> {
    ensure_portal_with_users(conn, portal_id).await?;
    let rows: Vec<(Uuid, String, bool, i64)> = sqlx::query_as(
        "SELECT r.id, r.name, r.is_visitor, count(ur.webportal_user_id) \
         FROM webportal_role r \
         LEFT JOIN webportal_user_role ur ON ur.role_id = r.id \
         WHERE r.webportal_id = $1 GROUP BY r.id, r.name, r.is_visitor ORDER BY r.name",
    )
    .bind(portal_id)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .map(|(id, name, is_visitor, user_count)| RoleSummary {
            id,
            name,
            is_visitor,
            user_count,
        })
        .collect())
}

type GrantRowView = (Uuid, String, bool, bool, bool, bool, Vec<String>);
type ConditionRowView = (String, i16, Option<Value>, Option<String>);
type FieldRowView = (String, bool, bool, bool, bool);

/// The entities `role_id` has a grant on, if the role belongs to
/// `portal_id`, by name (the portal metadata index).
pub async fn granted_entities(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
) -> Result<Vec<String>, AppError> {
    sqlx::query_scalar(
        "SELECT g.entity_logicalname FROM webportal_grant g \
         JOIN webportal_role r ON r.id = g.role_id AND r.webportal_id = $2 \
         WHERE g.role_id = $1 ORDER BY g.entity_logicalname",
    )
    .bind(role_id)
    .bind(portal_id)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)
}

/// One role with every grant, condition and field row.
pub async fn get_role(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
) -> Result<RoleView, AppError> {
    let role: Option<(String, bool, i64)> = sqlx::query_as(
        "SELECT r.name, r.is_visitor, \
                (SELECT count(*) FROM webportal_user_role ur WHERE ur.role_id = r.id) \
         FROM webportal_role r WHERE r.id = $1 AND r.webportal_id = $2",
    )
    .bind(role_id)
    .bind(portal_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let Some((name, is_visitor, user_count)) = role else {
        return Err(AppError::NotFound);
    };
    let grants: Vec<GrantRowView> = sqlx::query_as(
        "SELECT id, entity_logicalname, can_read, can_create, can_update, can_delete, \
                lookup_fields \
         FROM webportal_grant WHERE role_id = $1 ORDER BY entity_logicalname",
    )
    .bind(role_id)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let mut views = Vec::with_capacity(grants.len());
    for (grant_id, entity, can_read, can_create, can_update, can_delete, lookup_fields) in grants {
        let condition_rows: Vec<ConditionRowView> = sqlx::query_as(
            "SELECT field_logicalname, operator, value, value_ref \
             FROM webportal_grant_condition WHERE grant_id = $1 ORDER BY ordinal",
        )
        .bind(grant_id)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        let conditions: Vec<ConditionSpec> = condition_rows
            .into_iter()
            .map(|(field, op, value, value_ref)| ConditionSpec {
                field,
                operator: ConditionOperator::from_i16(op)
                    .map_or("invalid", operator_name)
                    .to_owned(),
                value,
                value_ref,
            })
            .collect();
        let field_rows: Vec<FieldRowView> = sqlx::query_as(
            "SELECT field_logicalname, can_read, can_write, can_filter, allow_sensitive \
             FROM webportal_grant_field WHERE grant_id = $1 ORDER BY field_logicalname",
        )
        .bind(grant_id)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        let fields = field_rows
            .into_iter()
            .map(
                |(field, can_read, can_write, can_filter, allow_sensitive)| FieldSpec {
                    field,
                    can_read,
                    can_write,
                    can_filter,
                    allow_sensitive,
                },
            )
            .collect();
        let public = !conditions.iter().any(|c| c.value_ref.is_some());
        views.push(GrantView {
            entity,
            can_read,
            can_create,
            can_update,
            can_delete,
            public,
            conditions,
            fields,
            lookup_fields,
        });
    }
    Ok(RoleView {
        id: role_id,
        webportal_id: portal_id,
        name,
        is_visitor,
        user_count,
        grants: views,
    })
}

/// Renames a role.
pub async fn rename_role(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
    name: &str,
) -> Result<(), AppError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(invalid("name is required (at most 200 characters)"));
    }
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    lock(conn, format!("attome-portal/role:{role_id}")).await?;
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM webportal_role \
         WHERE webportal_id = $1 AND name = $2 AND id <> $3)",
    )
    .bind(portal_id)
    .bind(name)
    .bind(role_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if taken {
        return Err(AppError::Conflict(
            "name_taken: this portal already has a role with this name",
        ));
    }
    sqlx::query(
        "UPDATE webportal_role SET name = $3, updated_at = NOW() \
         WHERE id = $1 AND webportal_id = $2",
    )
    .bind(role_id)
    .bind(portal_id)
    .bind(name)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Deletes a role and its grants. Refused while any user holds it or the
/// portal's signup policy hands it out, so no one loses access by accident.
pub async fn delete_role(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
) -> Result<(), AppError> {
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    lock(conn, format!("attome-portal/role:{role_id}")).await?;
    let (held, signup): (bool, bool) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM webportal_user_role WHERE role_id = $1), \
                EXISTS (SELECT 1 FROM webportal_auth_policy WHERE signup_role_ref = $1)",
    )
    .bind(role_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if held {
        return Err(AppError::Conflict(
            "users still hold this role; reassign or unassign them first",
        ));
    }
    if signup {
        return Err(AppError::Conflict(
            "the portal's signup policy gives this role to new users; change it first",
        ));
    }
    sqlx::query("DELETE FROM webportal_role WHERE id = $1 AND webportal_id = $2")
        .bind(role_id)
        .bind(portal_id)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    Ok(())
}

/// Takes a user's role away: they keep their account and reach no records.
pub async fn unassign_role(
    conn: &mut PgConnection,
    portal_id: Uuid,
    user_id: Uuid,
) -> Result<(), AppError> {
    let removed = sqlx::query(
        "DELETE FROM webportal_user_role ur USING webportal_role r \
         WHERE ur.webportal_user_id = $1 AND ur.role_id = r.id AND r.webportal_id = $2",
    )
    .bind(user_id)
    .bind(portal_id)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if removed.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// The portal's per-entity configuration rows.
pub async fn list_entity_configs(
    conn: &mut PgConnection,
    portal_id: Uuid,
) -> Result<Vec<EntityConfigView>, AppError> {
    ensure_portal_with_users(conn, portal_id).await?;
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT entity_logicalname, portal_user_field FROM webportal_entity \
         WHERE webportal_id = $1 ORDER BY entity_logicalname",
    )
    .bind(portal_id)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .map(|(entity, portal_user_field)| EntityConfigView {
            entity,
            portal_user_field,
        })
        .collect())
}

// ── Flows a role may run through the customer bot (N18-T4, N18-T9) ───────────

/// What a portal role may run through the customer bot: a published flow or a
/// custom action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum FlowKind {
    /// A published workflow definition, by logical name.
    Flow,
    /// A published custom action, by id (`custom.<name>`).
    CustomAction,
}

impl FlowKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Flow => "flow",
            Self::CustomAction => "custom_action",
        }
    }

    pub fn parse(text: &str) -> Result<Self, AppError> {
        match text {
            "flow" => Ok(Self::Flow),
            "custom_action" => Ok(Self::CustomAction),
            _ => Err(AppError::Validation(
                "kind: `flow` or `custom_action`".into(),
            )),
        }
    }
}

/// One flow or custom action a role was given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct RoleFlow {
    pub kind: FlowKind,
    pub name: String,
    pub created_at: chrono::DateTime<chrono::Utc>,
}

/// Checks a name a role may be given. Pure.
pub fn check_flow_name(kind: FlowKind, name: &str) -> Result<(), AppError> {
    let plain = !name.is_empty()
        && name.len() <= 200
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'.');
    let shaped = match kind {
        FlowKind::Flow => !name.contains('.'),
        FlowKind::CustomAction => name.starts_with("custom.") && name.len() > "custom.".len(),
    };
    if plain && shaped {
        Ok(())
    } else {
        Err(AppError::Validation(match kind {
            FlowKind::Flow => "name: a flow's logical name (lower case, digits and _)".into(),
            FlowKind::CustomAction => {
                "name: a custom action's id, such as custom.book_visit".into()
            }
        }))
    }
}

/// Gives role `role_id` of portal `portal_id` one flow or custom action.
/// Giving it again changes nothing.
pub async fn give_flow(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
    kind: FlowKind,
    name: &str,
    by: Uuid,
) -> Result<(), AppError> {
    check_flow_name(kind, name)?;
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    sqlx::query(
        "INSERT INTO webportal_role_flow (role_id, kind, name, created_by) \
         VALUES ($1, $2, $3, $4) ON CONFLICT (role_id, kind, name) DO NOTHING",
    )
    .bind(role_id)
    .bind(kind.as_str())
    .bind(name)
    .bind(by)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Takes one flow or custom action away from a role; `NotFound` when it did
/// not have it.
pub async fn take_flow(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
    kind: FlowKind,
    name: &str,
) -> Result<(), AppError> {
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    let taken = sqlx::query(
        "DELETE FROM webportal_role_flow WHERE role_id = $1 AND kind = $2 AND name = $3",
    )
    .bind(role_id)
    .bind(kind.as_str())
    .bind(name)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if taken.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// What role `role_id` was given, by kind and name. The caller has checked
/// the role belongs to the portal it serves.
pub async fn role_flows(conn: &mut PgConnection, role_id: Uuid) -> Result<Vec<RoleFlow>, AppError> {
    let rows: Vec<(String, String, chrono::DateTime<chrono::Utc>)> = sqlx::query_as(
        "SELECT kind, name, created_at FROM webportal_role_flow \
          WHERE role_id = $1 ORDER BY kind, name LIMIT 500",
    )
    .bind(role_id)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    rows.into_iter()
        .map(|(kind, name, created_at)| {
            Ok(RoleFlow {
                kind: FlowKind::parse(&kind)?,
                name,
                created_at,
            })
        })
        .collect()
}

/// What role `role_id` of portal `portal_id` was given, for the admin API.
pub async fn list_flows(
    conn: &mut PgConnection,
    portal_id: Uuid,
    role_id: Uuid,
) -> Result<Vec<RoleFlow>, AppError> {
    ensure_role_in_portal(conn, portal_id, role_id).await?;
    role_flows(conn, role_id).await
}

#[cfg(test)]
mod flow_tests {
    use super::*;

    fn spec(lookup: &[&str]) -> GrantSpec {
        GrantSpec {
            can_read: false,
            can_create: false,
            can_update: false,
            can_delete: false,
            conditions: Vec::new(),
            fields: vec![FieldSpec {
                field: "order_number".to_owned(),
                can_read: true,
                can_write: false,
                can_filter: false,
                allow_sensitive: false,
            }],
            lookup_fields: lookup.iter().map(|f| (*f).to_owned()).collect(),
        }
    }

    // N18-T9: no lookup is fine; one field alone, or five, is refused before
    // any field is looked at.
    #[test]
    fn a_lookup_names_two_to_four_fields() {
        assert!(validate_lookup(&[], "sales_order", &spec(&[])).is_ok());
        for fields in [&["a"][..], &["a", "b", "c", "d", "e"][..]] {
            let refused = validate_lookup(&[], "sales_order", &spec(fields)).unwrap_err();
            assert!(format!("{refused:?}").contains("2 to 4"), "{refused:?}");
        }
        // Two fields that are not the entity's are refused by name.
        let refused = validate_lookup(&[], "sales_order", &spec(&["a", "b"])).unwrap_err();
        assert!(
            format!("{refused:?}").contains("not a field"),
            "{refused:?}"
        );
    }

    #[test]
    fn a_role_is_given_a_plain_flow_or_custom_action_name() {
        assert!(check_flow_name(FlowKind::Flow, "book_visit").is_ok());
        assert!(check_flow_name(FlowKind::CustomAction, "custom.book_visit").is_ok());
        assert!(check_flow_name(FlowKind::Flow, "custom.book_visit").is_err());
        assert!(check_flow_name(FlowKind::CustomAction, "book_visit").is_err());
        assert!(check_flow_name(FlowKind::CustomAction, "custom.").is_err());
        assert!(check_flow_name(FlowKind::Flow, "").is_err());
        assert!(check_flow_name(FlowKind::Flow, "Book Visit").is_err());
        assert!(check_flow_name(FlowKind::Flow, "x'; drop").is_err());
        assert_eq!(FlowKind::parse("flow").unwrap(), FlowKind::Flow);
        assert!(FlowKind::parse("record").is_err());
    }
}
