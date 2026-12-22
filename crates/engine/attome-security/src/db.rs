//! Privilege resolution against the existing (legacy, shared) privilege
//! tables plus the D-111 `role` model (supersedes D-011/D-012's
//! `core_job`-based grant path — see DECISIONS.md).

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use attome_db::DbPool;
use attome_server::security::{AccessLevel, ConditionHop, ConditionOperator, GrantCondition};
use attome_types::AppError;
use uuid::Uuid;

/// P1.15 §4(c): every node falls through to this query simultaneously during
/// a Redis (L2 cache) outage, since it's the L3 fallback behind `attome-security`'s
/// L1 moka + L2 Redis layering (D-012) — bounding it (guidelines §14.1's
/// fast-read class) keeps that fallback a latency hit, not an unbounded stall
/// stacked on top of an already-degraded cache path.
const QUERY_TIMEOUT: Duration = Duration::from_secs(2);

/// Guards every privilege resolution against a missing/disabled account
/// (P-account-state-enforcement, audit finding #2) — without this, a
/// disabled user with a still-live session (or a warm 60s authz cache entry,
/// D-012) kept every privilege it held at disable time. Runs on the same
/// `QUERY_TIMEOUT` budget as the privilege query itself, since it's on the
/// exact same request-path hot loop (`SecurityCache::resolve`'s cache-miss
/// path, `attome-server`'s worker-startup `resolve_uncached`). `is_active IS
/// NULL` is legacy-active (D-005, matches
/// `0024_partial_unique_soft_delete.sql`'s index predicate).
async fn require_active_user(db: &DbPool, user_id: Uuid) -> Result<(), AppError> {
    let row: Option<Option<bool>> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar("SELECT is_active FROM user_account WHERE id = $1")
            .bind(user_id)
            .fetch_optional(db),
    )
    .await
    .map_err(|_| AppError::internal("account-state check timed out"))?
    .map_err(AppError::internal)?;

    match row {
        None => Err(AppError::Forbidden),              // no such user
        Some(Some(false)) => Err(AppError::Forbidden), // explicitly disabled
        Some(_) => Ok(()),                             // active, or legacy NULL = active
    }
}

/// Resolves every `privilege.key` held by `user_id`, via direct grants
/// (`user_account_mm_privilege`) and role-mediated grants
/// (`role_mm_privilege` joined through either
/// `user_account_mm_role` or team membership, D-111/D-133). One
/// bound-parameter query, no N+1. Guarded by `require_active_user` first —
/// see that function's doc comment.
pub async fn resolve_privileges(db: &DbPool, user_id: Uuid) -> Result<HashSet<String>, AppError> {
    require_active_user(db, user_id).await?;

    let sql = format!(
        r#"
            SELECT DISTINCT p.key
            FROM privilege p
            JOIN user_account_mm_privilege up ON up.privilege_ref = p.id
            WHERE up.user_ref = $1 AND up.is_active = true AND p.is_active = true

            UNION

            SELECT DISTINCT p.key
            FROM privilege p
            JOIN role_mm_privilege rp ON rp.privilege_ref = p.id
            JOIN user_account_mm_role ur ON ur.role_ref = rp.role_ref
            WHERE ur.user_ref = $1 AND ur.is_deleted = false
              AND rp.is_deleted = false AND p.is_active = true

            UNION

            SELECT DISTINCT p.key
            FROM privilege p
            JOIN role_mm_privilege rp ON rp.privilege_ref = p.id
            JOIN role_mm_team rt ON rt.role_ref = rp.role_ref
            JOIN user_account_mm_team ut ON ut.team_ref = rt.team_ref
            WHERE ut.user_ref = $1 AND ut.is_deleted = false
              AND rt.is_deleted = false AND rp.is_deleted = false
              AND p.is_active = true

            UNION

            -- Q10-T4: a live permission set assigned to the user or one of
            -- their teams. A set never carries system administration.
            SELECT DISTINCT p.key
            FROM privilege p
            JOIN permission_set_privilege sp ON sp.privilege_ref = p.id AND sp.is_deleted = false
            WHERE sp.set_ref IN ({HELD_SET_IDS})
              AND p.is_active = true AND p.key <> 'system.admin'
            "#
    );
    let keys: Vec<String> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql).bind(user_id).fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("privilege resolution query timed out"))?
    .map_err(AppError::internal)?;

    Ok(keys.into_iter().collect())
}

/// Resolves both grant dimensions of every `"{entity_logicalname}.{field_logicalname}"`
/// pair reachable through one of `user_id`'s roles' `field_security_profile`
/// assignments (`role_mm_field_security_profile` joined through
/// `user_account_mm_role`) — `can_read` (D-111/F013/F135) and `can_update`
/// (P-field-write-security, D-141), returned as two independent sets rather
/// than a single set with a value, matching `has_field_read_grant`/
/// `has_field_write_grant`'s pure-membership check shape. One query pass, not
/// two, since both dimensions live on the same `field_security_profile_field`
/// row — no reason to hit Postgres twice for one table's two columns. No
/// direct-user assignment path — field-security profiles attach to roles
/// only, unlike privileges (which also support a direct user grant) —
/// keeping one assignment shape for this grant type rather than mirroring
/// privileges' two paths before there's a demonstrated need for the direct
/// one.
///
/// Q15-T1: also the masks, `"{entity}.{field}"` -> mask format for each
/// field the caller may see only masked. A grant in full from any profile wins over a
/// masked one (most permissive wins, as everywhere else); a masked field is
/// neither readable nor writable, whatever its row's `can_update` says. Of
/// two masked grants the least revealing format wins (`full`, then `phone`,
/// `last4` and `email`), since none of them was meant to show more.
pub async fn resolve_field_access(
    db: &DbPool,
    user_id: Uuid,
) -> Result<(HashSet<String>, HashSet<String>, HashMap<String, String>), AppError> {
    let rows: Vec<(String, String, bool, bool, Option<String>)> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(
            r#"
            SELECT DISTINCT f.entity_logicalname, f.field_logicalname, f.can_read, f.can_update,
                   f.mask_format
            FROM field_security_profile_field f
            JOIN role_mm_field_security_profile rp ON rp.profile_ref = f.profile_ref
            JOIN user_account_mm_role ur ON ur.role_ref = rp.role_ref
            WHERE ur.user_ref = $1 AND ur.is_deleted = false
              AND rp.is_deleted = false AND (f.can_read = true OR f.can_update = true)
              AND f.read_condition IS NULL
            "#,
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("field-grant resolution query timed out"))?
    .map_err(AppError::internal)?;

    let mut read_grants = HashSet::new();
    let mut write_grants = HashSet::new();
    let mut masks: HashMap<String, String> = HashMap::new();
    let reveals = |format: &str| match format {
        "full" => 0,
        "phone" => 1,
        "last4" => 2,
        _ => 3,
    };
    for (entity, field, can_read, can_update, mask_format) in rows {
        let key = format!("{entity}.{field}");
        match mask_format {
            Some(format) if can_read => {
                let keep = masks
                    .get(&key)
                    .is_none_or(|current| reveals(&format) < reveals(current));
                if keep {
                    masks.insert(key, format);
                }
            }
            // A masked row without can_read grants nothing.
            Some(_) => {}
            None => {
                if can_read {
                    read_grants.insert(key.clone());
                }
                if can_update {
                    write_grants.insert(key);
                }
            }
        }
    }
    masks.retain(|key, _| !read_grants.contains(key));
    for key in masks.keys() {
        write_grants.remove(key);
    }
    Ok((read_grants, write_grants, masks))
}

/// Q15-T3: the fields `user_id` may read in full only on records that meet a
/// condition, `"{entity}.{field}"` -> the rule expressions of every profile
/// row granting it so (any one holding is enough). A field `full` already
/// grants outright (the caller's `field_grants`) is left out: the most
/// permissive grant wins, as in [`resolve_field_access`], which ignores
/// conditional rows. A conditional row grants reading only, never update.
pub async fn resolve_field_read_conditions(
    db: &DbPool,
    user_id: Uuid,
    full: &HashSet<String>,
) -> Result<HashMap<String, Vec<String>>, AppError> {
    let rows: Vec<(String, String, String)> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(
            r#"
            SELECT DISTINCT f.entity_logicalname, f.field_logicalname, f.read_condition
            FROM field_security_profile_field f
            JOIN role_mm_field_security_profile rp ON rp.profile_ref = f.profile_ref
            JOIN user_account_mm_role ur ON ur.role_ref = rp.role_ref
            WHERE ur.user_ref = $1 AND ur.is_deleted = false
              AND rp.is_deleted = false AND f.can_read = true
              AND f.read_condition IS NOT NULL
            "#,
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("field-condition resolution query timed out"))?
    .map_err(AppError::internal)?;
    Ok(group_read_conditions(rows, full))
}

/// [`resolve_field_read_conditions`]'s grouping. Pure.
fn group_read_conditions(
    rows: Vec<(String, String, String)>,
    full: &HashSet<String>,
) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for (entity, field, expression) in rows {
        let key = format!("{entity}.{field}");
        if full.contains(&key) || expression.trim().is_empty() {
            continue;
        }
        let expressions = out.entry(key).or_default();
        if !expressions.contains(&expression) {
            expressions.push(expression);
        }
    }
    for expressions in out.values_mut() {
        expressions.sort();
    }
    out
}

/// D-589: the caller's bulk-surface field exposure. `Legacy` (today's
/// behaviour) while any role the caller holds, directly or through a team, is
/// still `legacy`, or while the caller holds a direct privilege grant (which
/// predates roles and has no bulk list of its own), or holds no role at all.
/// Otherwise `Listed` with the union of every held role's listed fields.
pub async fn resolve_bulk_fields(
    db: &DbPool,
    user_id: Uuid,
) -> Result<attome_server::security::BulkFields, AppError> {
    let row: (i64, bool, bool, Vec<String>) = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(
            r#"
            WITH held AS (
                SELECT ur.role_ref FROM user_account_mm_role ur
                WHERE ur.user_ref = $1 AND ur.is_deleted = false
                UNION
                SELECT rt.role_ref FROM role_mm_team rt
                JOIN user_account_mm_team ut ON ut.team_ref = rt.team_ref
                WHERE ut.user_ref = $1 AND ut.is_deleted = false AND rt.is_deleted = false
            ), roles AS (
                SELECT r.id, r.bulk_field_mode FROM role r
                JOIN held h ON h.role_ref = r.id
                WHERE r.is_deleted = false
            )
            SELECT
                (SELECT COUNT(*) FROM roles),
                COALESCE((SELECT bool_or(bulk_field_mode = 0) FROM roles), false),
                EXISTS (SELECT 1 FROM user_account_mm_privilege up
                        WHERE up.user_ref = $1 AND up.is_active = true),
                COALESCE((SELECT array_agg(DISTINCT bf.entity_logicalname || '.' || bf.attribute_logicalname)
                          FROM role_bulk_field bf JOIN roles ON roles.id = bf.role_ref),
                         ARRAY[]::text[])
            "#,
        )
        .bind(user_id)
        .fetch_one(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("bulk-field resolution query timed out"))?
    .map_err(AppError::internal)?;
    let (role_count, any_legacy, has_direct_privilege, fields) = row;
    Ok(if role_count == 0 || any_legacy || has_direct_privilege {
        attome_server::security::BulkFields::Legacy
    } else {
        attome_server::security::BulkFields::Listed(fields.into_iter().collect())
    })
}

/// Finds a `privilege` row by unique `key`, creating it if missing.
/// Shared by `seed::seed` (bootstrap admin) and `admin::create_grant` (the
/// privilege-grants admin page) — both need "find or create privilege by key".
///
/// `owner_layer` (Solution 7, D-785) stamps a newly created row only; an
/// existing row keeps its layer.
pub async fn ensure_privilege(
    db: &DbPool,
    key: &str,
    name: &str,
    description: &str,
    owner_layer: attome_core::changeset::Layer,
) -> Result<Uuid, AppError> {
    ensure_privilege_with_id(db, key, name, description, None, owner_layer).await
}

/// Same as [`ensure_privilege`], but on the create path binds `desired_id`
/// verbatim instead of a random `Uuid::now_v7()` — the bundle engine's
/// deterministic-id path (D-374 amendment), used only by
/// `reconcile_privilege`. `None` reproduces [`ensure_privilege`]'s random-id
/// behavior exactly; ignored when the row already exists (`ON CONFLICT`).
pub async fn ensure_privilege_with_id(
    db: &DbPool,
    key: &str,
    name: &str,
    description: &str,
    desired_id: Option<Uuid>,
    owner_layer: attome_core::changeset::Layer,
) -> Result<Uuid, AppError> {
    // Race-safe find-or-create, not check-then-insert. The previous shape was
    // SELECT-then-INSERT with no guard between them: two callers seeding the
    // same key concurrently — two engines' `seed::seed` runs, or a seed racing
    // `admin::create_grant` — both missed the SELECT, both INSERTed, and the
    // loser surfaced a raw `uq_core_privilege_key` violation as an opaque
    // `Internal` error out of what is documented as an idempotent helper
    // (guidelines §2: every mutation needs an explicit concurrency story).
    // `ON CONFLICT (key) DO NOTHING` closes the window against
    // `uq_core_privilege_key`'s plain `UNIQUE (key)` index; `RETURNING id`
    // yields `None` on the losing side, which the follow-up read resolves to
    // whichever id the winner committed.
    //
    // privilege.id has no column default (legacy table) — bind explicitly.
    if let Some(id) = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO privilege (id, key, name, description, is_active, created_at, owner_layer)
         VALUES ($1, $2, $3, $4, true, NOW(), $5)
         ON CONFLICT (key) DO NOTHING
         RETURNING id",
    )
    .bind(desired_id.unwrap_or_else(Uuid::now_v7))
    .bind(key)
    .bind(name)
    .bind(description)
    .bind(owner_layer.as_str())
    .fetch_optional(db)
    .await
    // M01 Core C-23: this INSERT's own `ON CONFLICT (key) DO NOTHING`
    // already closes the unique-key race documented above, so `classify`'s
    // 23505 branch is not expected to fire here — it is adopted for the
    // other SQLSTATEs it recognizes (an FK violation, a serialization
    // conflict) instead of a blanket `AppError::internal`.
    .map_err(attome_db::classify)?
    {
        return Ok(id);
    }

    // Either the row already existed or we lost the insert race — both resolve
    // to "read the committed row". `fetch_one`, not `fetch_optional`: a miss
    // here would mean the conflicting row vanished between the two statements,
    // which no code path does (privileges are never hard-deleted), so it is a
    // genuine internal error rather than a `None` for the caller to interpret.
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM privilege WHERE key = $1")
        .bind(key)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)
}

/// Solution 7 (D-785): [`ensure_privilege`] inside the caller's transaction,
/// stamping a newly created row with `owner_layer`, and reporting whether it
/// created one (the admin role-grant route records `ensure_privilege` only
/// then). An existing row is returned untouched, whatever its layer: minting
/// is idempotent and changes nothing on a privilege that already exists.
pub async fn ensure_privilege_in_tx(
    conn: &mut sqlx::PgConnection,
    key: &str,
    name: &str,
    description: &str,
    owner_layer: attome_core::changeset::Layer,
) -> Result<(Uuid, bool), AppError> {
    if let Some(id) = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO privilege (id, key, name, description, is_active, created_at, \
             owner_layer) \
         VALUES ($1, $2, $3, $4, true, NOW(), $5) \
         ON CONFLICT (key) DO NOTHING \
         RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(key)
    .bind(name)
    .bind(description)
    .bind(owner_layer.as_str())
    .fetch_optional(&mut *conn)
    .await
    .map_err(attome_db::classify)?
    {
        return Ok((id, true));
    }
    let id = sqlx::query_scalar::<_, Uuid>("SELECT id FROM privilege WHERE key = $1")
        .bind(key)
        .fetch_one(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    Ok((id, false))
}

/// Idempotent direct-grant insert: `user_id` holds `privilege_id` after this
/// call, no duplicate row on repeat calls (checks the `uq_user_priv`
/// constraint's shape before inserting). Shared by `seed::seed` and
/// `admin::create_grant`.
pub async fn ensure_user_privilege_grant(
    db: &DbPool,
    user_id: Uuid,
    privilege_id: Uuid,
) -> Result<(), AppError> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM user_account_mm_privilege WHERE user_ref = $1 AND privilege_ref = $2)",
    )
    .bind(user_id)
    .bind(privilege_id)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;

    if exists {
        return Ok(());
    }

    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO user_account_mm_privilege (id, user_ref, privilege_ref, is_active, created_at)
         VALUES ($1, $2, $3, true, NOW())",
    )
    .bind(id)
    .bind(user_id)
    .bind(privilege_id)
    .execute(db)
    .await
    // M01 Core C-23: a bad `user_id`/`privilege_id` FK, or a lost race
    // against a concurrent grant of the same pair, is now classified
    // (409/422) instead of a blanket masked 500.
    .map_err(attome_db::classify)?;

    Ok(())
}

/// The role a new installation's first administrator belongs to.
pub const ADMINISTRATORS_ROLE: &str = "Administrators";

/// Gives `user_id` full administration through [`ADMINISTRATORS_ROLE`], so the
/// role's sign-in policy (its second factor among it) applies to them. Someone
/// who already holds `privilege_id`, directly or through a role, is left as
/// they are. An existing role of that name that does not hold the privilege is
/// somebody's own role and is never widened: the grant is then a direct one.
pub async fn ensure_first_administrator(
    db: &DbPool,
    user_id: Uuid,
    privilege_id: Uuid,
) -> Result<(), AppError> {
    let mut tx = attome_db::tx::begin(db).await?;
    let holds: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM user_account_mm_privilege \
                         WHERE user_ref = $1 AND privilege_ref = $2 AND is_active) \
             OR EXISTS (SELECT 1 FROM user_account_mm_role ur \
                          JOIN role r ON r.id = ur.role_ref AND r.is_active AND NOT r.is_deleted \
                          JOIN role_mm_privilege rp ON rp.role_ref = r.id AND NOT rp.is_deleted \
                         WHERE ur.user_ref = $1 AND NOT ur.is_deleted \
                           AND (ur.valid_until IS NULL OR ur.valid_until > now()) \
                           AND rp.privilege_ref = $2)",
    )
    .bind(user_id)
    .bind(privilege_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if holds {
        return Ok(());
    }

    let created: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO role (name, description, owner_layer) \
         VALUES ($1, 'Full administration of this installation', 'project') \
         ON CONFLICT (name) WHERE is_deleted = false DO NOTHING RETURNING id",
    )
    .bind(ADMINISTRATORS_ROLE)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let role = match created {
        Some(role) => {
            let layer = attome_core::changeset::Layer::Project;
            upsert_role_privilege_grant(&mut *tx, role, privilege_id, layer).await?;
            Some(role)
        }
        None => sqlx::query_scalar(
            "SELECT r.id FROM role r \
               JOIN role_mm_privilege rp ON rp.role_ref = r.id AND NOT rp.is_deleted \
              WHERE r.name = $1 AND NOT r.is_deleted AND r.is_active AND rp.privilege_ref = $2",
        )
        .bind(ADMINISTRATORS_ROLE)
        .bind(privilege_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::internal)?,
    };
    let Some(role) = role else {
        drop(tx);
        return ensure_user_privilege_grant(db, user_id, privilege_id).await;
    };
    sqlx::query(
        "INSERT INTO user_account_mm_role (user_ref, role_ref) VALUES ($1, $2) \
         ON CONFLICT (user_ref, role_ref) DO UPDATE \
            SET is_deleted = false, valid_until = NULL, updated_at = now(), \
                row_version = user_account_mm_role.row_version + 1",
    )
    .bind(user_id)
    .bind(role)
    .execute(&mut *tx)
    .await
    .map_err(attome_db::classify)?;
    tx.commit().await.map_err(AppError::internal)
}

/// Idempotent role-grant insert (D-111): every current + future member of
/// `role_id` holds `privilege_id` after this call, no duplicate row on
/// repeat calls (mirrors `ensure_user_privilege_grant`, targeting
/// `role_mm_privilege`). Reactivates a previously soft-deleted grant
/// rather than inserting a second row for the same pair.
///
/// A thin wrapper over [`upsert_role_privilege_grant`] (C-19): this used to
/// be its own check-then-write (SELECT, then branch to UPDATE or INSERT) —
/// racy under two concurrent callers of the same pair, and a second,
/// independent restatement of `reconcile_role`'s own reactivate-or-insert
/// block in `attome-security/src/reconcile.rs`. Kept as a separate name (rather
/// than switching `admin::role_grants::create_role_grant` to call the
/// `upsert_*` function directly) purely so that call site's `Result<(),
/// AppError>` shape doesn't need to change too.
pub async fn ensure_role_privilege_grant(
    db: &DbPool,
    role_id: Uuid,
    privilege_id: Uuid,
) -> Result<(), AppError> {
    // Not a recorded path (tests and tooling): a new row gets `project`,
    // the layer every row had before D-785.
    upsert_role_privilege_grant(
        db,
        role_id,
        privilege_id,
        attome_core::changeset::Layer::Project,
    )
    .await
    .map(|_id| ())
}

/// Atomic role <-> privilege grant upsert (C-19): one `ON CONFLICT` statement
/// for the table `reconcile_role`, `ensure_role_privilege_grant` and (through
/// that wrapper) `admin::role_grants::create_role_grant` all write. Reactivates
/// a soft-deleted grant or creates a fresh one, bumping `row_version` in both
/// cases — the previous check-then-write shape never bumped it on reactivate,
/// unlike `reconcile_role`'s own hand-rolled version of this same upsert.
/// Generic over the executor so a caller inside an open transaction (`&mut
/// *tx`) and a caller holding only the pool (`&state.base.db`) share the one
/// implementation.
///
/// `owner_layer` (Solution 7, D-785) stamps a newly inserted row only; a
/// reactivated or re-granted row keeps its layer (the caller checks it).
pub async fn upsert_role_privilege_grant<'c, E>(
    db: E,
    role_id: Uuid,
    privilege_id: Uuid,
    owner_layer: attome_core::changeset::Layer,
) -> Result<Uuid, AppError>
where
    E: sqlx::PgExecutor<'c>,
{
    sqlx::query_scalar(
        "INSERT INTO role_mm_privilege (id, role_ref, privilege_ref, owner_layer) \
         VALUES ($1, $2, $3, $4) \
         ON CONFLICT (role_ref, privilege_ref) DO UPDATE SET \
             is_deleted = false, updated_at = NOW(), \
             row_version = role_mm_privilege.row_version + 1 \
         RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(role_id)
    .bind(privilege_id)
    .bind(owner_layer.as_str())
    .fetch_one(db)
    .await
    // M01 Core C-23: a bad `role_id`/`privilege_id` FK is now `Validation`
    // (422) instead of a masked 500 — the `ON CONFLICT` target above only
    // covers the (role_ref, privilege_ref) unique key, not the FK columns.
    .map_err(attome_db::classify)
}

/// Q10-T12: the levels of a role's entity grant beyond read, write and
/// delete, and whether each business-unit level reaches child units
/// (Q10-T1's columns on `role_mm_entity_access`). Missing fields take the
/// table's defaults: create, assign and share follow the write level,
/// export and bulk are denied, child units are included.
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    serde::Serialize,
    serde::Deserialize,
    sqlx::FromRow,
    utoipa::ToSchema,
)]
#[serde(default)]
pub struct OperationLevels {
    /// Null: the write level.
    pub create_access_level: Option<i16>,
    /// Null: the write level.
    pub assign_access_level: Option<i16>,
    /// Null: the write level.
    pub share_access_level: Option<i16>,
    pub export_access_level: i16,
    pub bulk_access_level: i16,
    pub read_bu_children: bool,
    pub write_bu_children: bool,
    pub delete_bu_children: bool,
    pub assign_bu_children: bool,
    pub share_bu_children: bool,
    /// A17-T3: the operation also reaches the records owned by the person
    /// and by everyone under them in the position hierarchy.
    pub read_owner_subtree: bool,
    pub write_owner_subtree: bool,
    pub delete_owner_subtree: bool,
}

impl Default for OperationLevels {
    fn default() -> Self {
        Self {
            create_access_level: None,
            assign_access_level: None,
            share_access_level: None,
            export_access_level: 0,
            bulk_access_level: 0,
            read_bu_children: true,
            write_bu_children: true,
            delete_bu_children: true,
            assign_bu_children: true,
            share_bu_children: true,
            read_owner_subtree: false,
            write_owner_subtree: false,
            delete_owner_subtree: false,
        }
    }
}

impl OperationLevels {
    /// Every set level in 0..=3.
    pub fn validate(&self) -> Result<(), AppError> {
        let levels = [self.export_access_level, self.bulk_access_level]
            .into_iter()
            .chain(
                [
                    self.create_access_level,
                    self.assign_access_level,
                    self.share_access_level,
                ]
                .into_iter()
                .flatten(),
            );
        for level in levels {
            if !(0..=3).contains(&level) {
                return Err(AppError::Validation(
                    "access level must be 0 (None), 1 (Team), 2 (BusinessUnit), or 3 (Global)"
                        .into(),
                ));
            }
        }
        Ok(())
    }
}

/// Atomic role x entity access-level grant upsert (C-19): the one `ON
/// CONFLICT` statement `reconcile_role` and
/// `admin::role_entity_access::upsert_entity_access_grant` both write against
/// `role_mm_entity_access`. Before this collapse the two had drifted:
/// the admin handler's copy never bumped `row_version` on an update, while
/// `reconcile_role`'s did. Always bumps it now, matching every other mutable
/// table's write path.
///
/// `owner_layer` (Solution 7, D-785) stamps a newly inserted row only.
#[allow(clippy::too_many_arguments)]
pub async fn upsert_role_entity_access<'c, E>(
    db: E,
    role_id: Uuid,
    entity_ref: Uuid,
    read_access_level: i16,
    write_access_level: i16,
    delete_access_level: i16,
    read_owner_visible: bool,
    write_owner_visible: bool,
    delete_owner_visible: bool,
    ops: &OperationLevels,
    owner_layer: attome_core::changeset::Layer,
) -> Result<Uuid, AppError>
where
    E: sqlx::PgExecutor<'c>,
{
    ops.validate()?;
    sqlx::query_scalar(
        "INSERT INTO role_mm_entity_access \
             (id, role_ref, entity_ref, read_access_level, write_access_level, \
              delete_access_level, read_owner_visible, write_owner_visible, \
              delete_owner_visible, owner_layer, create_access_level, assign_access_level, \
              share_access_level, export_access_level, bulk_access_level, read_bu_children, \
              write_bu_children, delete_bu_children, assign_bu_children, share_bu_children, \
              read_owner_subtree, write_owner_subtree, delete_owner_subtree) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, \
                 $17, $18, $19, $20, $21, $22, $23) \
         ON CONFLICT (role_ref, entity_ref) DO UPDATE SET \
             read_access_level = EXCLUDED.read_access_level, \
             write_access_level = EXCLUDED.write_access_level, \
             delete_access_level = EXCLUDED.delete_access_level, \
             read_owner_visible = EXCLUDED.read_owner_visible, \
             write_owner_visible = EXCLUDED.write_owner_visible, \
             delete_owner_visible = EXCLUDED.delete_owner_visible, \
             create_access_level = EXCLUDED.create_access_level, \
             assign_access_level = EXCLUDED.assign_access_level, \
             share_access_level = EXCLUDED.share_access_level, \
             export_access_level = EXCLUDED.export_access_level, \
             bulk_access_level = EXCLUDED.bulk_access_level, \
             read_bu_children = EXCLUDED.read_bu_children, \
             write_bu_children = EXCLUDED.write_bu_children, \
             delete_bu_children = EXCLUDED.delete_bu_children, \
             assign_bu_children = EXCLUDED.assign_bu_children, \
             share_bu_children = EXCLUDED.share_bu_children, \
             read_owner_subtree = EXCLUDED.read_owner_subtree, \
             write_owner_subtree = EXCLUDED.write_owner_subtree, \
             delete_owner_subtree = EXCLUDED.delete_owner_subtree, \
             is_deleted = false, updated_at = NOW(), \
             row_version = role_mm_entity_access.row_version + 1 \
         RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(role_id)
    .bind(entity_ref)
    .bind(read_access_level)
    .bind(write_access_level)
    .bind(delete_access_level)
    .bind(read_owner_visible)
    .bind(write_owner_visible)
    .bind(delete_owner_visible)
    .bind(owner_layer.as_str())
    .bind(ops.create_access_level)
    .bind(ops.assign_access_level)
    .bind(ops.share_access_level)
    .bind(ops.export_access_level)
    .bind(ops.bulk_access_level)
    .bind(ops.read_bu_children)
    .bind(ops.write_bu_children)
    .bind(ops.delete_bu_children)
    .bind(ops.assign_bu_children)
    .bind(ops.share_bu_children)
    .bind(ops.read_owner_subtree)
    .bind(ops.write_owner_subtree)
    .bind(ops.delete_owner_subtree)
    .fetch_one(db)
    .await
    // M01 Core C-23: a bad `role_id`/`entity_ref` FK is now `Validation`
    // (422) instead of a masked 500.
    .map_err(attome_db::classify)
}

/// Atomic field-security profile field upsert (C-19): the one `ON CONFLICT`
/// statement `reconcile_field_security_profile` and
/// `admin::field_security::set_field_profile_field` both wrote out
/// identically against `field_security_profile_field` — same SQL,
/// two copies. No soft-delete flag on this table (migration 0040); a member
/// that should stop being granted is a `DELETE`, not a write this function
/// makes.
///
/// `owner_layer` (Solution 7, D-785) stamps a newly inserted row only.
pub async fn upsert_profile_field<'c, E>(
    db: E,
    profile_id: Uuid,
    entity: &str,
    field: &str,
    can_read: bool,
    can_update: bool,
    owner_layer: attome_core::changeset::Layer,
) -> Result<Uuid, AppError>
where
    E: sqlx::PgExecutor<'c>,
{
    sqlx::query_scalar(
        "INSERT INTO field_security_profile_field \
             (id, profile_ref, entity_logicalname, field_logicalname, can_read, can_update, \
              owner_layer) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) \
         ON CONFLICT (profile_ref, entity_logicalname, field_logicalname) \
         DO UPDATE SET can_read = EXCLUDED.can_read, can_update = EXCLUDED.can_update, \
             updated_at = NOW(), \
             row_version = field_security_profile_field.row_version + 1 \
         RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(profile_id)
    .bind(entity)
    .bind(field)
    .bind(can_read)
    .bind(can_update)
    .bind(owner_layer.as_str())
    .fetch_one(db)
    .await
    // M01 Core C-23: a bad `profile_id` FK is now `Validation` (422)
    // instead of a masked 500.
    .map_err(attome_db::classify)
}

/// D-133: every currently-active user who effectively holds `role_id` —
/// direct (`user_account_mm_role`) OR team-mediated
/// (`role_mm_team` joined through `user_account_mm_team`).
/// Used to fan out cache invalidation (a loop of in-memory/Redis key
/// deletes, not a query-per-user N+1) on any role-privilege,
/// role-grant-condition, role-field-profile, or `access_level` change — a
/// team-mediated holder's cached `SecurityContext`/privileges are exactly as
/// stale as a direct holder's after any of those change. (C-03: this
/// replaced the direct-only `users_in_role`, which predated D-133's team
/// path and let team-mediated holders keep stale privileges until the cache
/// TTL expired.)
pub async fn users_holding_role(db: &DbPool, role_id: Uuid) -> Result<Vec<Uuid>, AppError> {
    sqlx::query_scalar(
        r#"
        SELECT user_ref FROM user_account_mm_role
        WHERE role_ref = $1 AND is_deleted = false

        UNION

        SELECT ut.user_ref
        FROM role_mm_team rt
        JOIN user_account_mm_team ut ON ut.team_ref = rt.team_ref
        WHERE rt.role_ref = $1 AND rt.is_deleted = false AND ut.is_deleted = false
        "#,
    )
    .bind(role_id)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

// ── P-record-level-security (post-D-133/D-134): entity-scoped resolution ──
//
// Supersedes the old `resolve_access_level` (single `role.access_level`
// scalar, MAX-aggregated across every role a user holds regardless of
// entity). That design let a role's scope for one entity leak into every
// other entity a user could touch — a role granting Global scope for
// Employee widened a user's Customer access to Global too, if that same
// user also held a role scoped only Team for Customer, since the bare
// cross-role MAX had no entity boundary. See D-136 in DECISIONS.md.

/// Which action's depth to resolve — one per `role_mm_entity_access`
/// level column. Q10-T2 added `Create`, `Assign`, `Share`, `Export` and
/// `Bulk` (migration `0076_role_entity_access_ops.sql`): a NULL create,
/// assign or share level means the write level; export and bulk are their
/// own levels, denied by default, except for a role still in D-589 legacy
/// mode (`role.bulk_field_mode = 0`), where they keep today's reach (the
/// read and write levels). Distinct from
/// `rls::Capability` (`View`/`Action`, 2-valued) on purpose: `Capability`
/// gates only the `record_share`/`entity_default_share`
/// capability check inside `rls_predicate`, an orthogonal, coarser axis
/// that doesn't distinguish update from delete.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordAction {
    Read,
    Update,
    Delete,
    Create,
    Assign,
    Share,
    Export,
    Bulk,
}

impl RecordAction {
    /// The operation's name, which selects its level column. For `Read`,
    /// `Update` and `Delete` it is also the suffix of the privilege key
    /// (`"{entity}.{action}"`) `SecurityContextExt::require` checks; the
    /// other operations are gated by [`Self::privilege_action`]'s key.
    /// `pub` (not `pub(crate)`) so `entity_crud.rs`'s D-369 condition call
    /// sites can build the same `"{entity}.{action}"` privilege key without
    /// a second, duplicated verb table.
    pub fn as_str(self) -> &'static str {
        match self {
            RecordAction::Read => "read",
            RecordAction::Update => "update",
            RecordAction::Delete => "delete",
            RecordAction::Create => "create",
            RecordAction::Assign => "assign",
            RecordAction::Share => "share",
            RecordAction::Export => "export",
            RecordAction::Bulk => "bulk",
        }
    }

    /// The suffix of the per-entity privilege a role must hold for its
    /// level for this operation to count (`entity_privileges`): assigning
    /// is a write and exporting is a read, so they have no key of their own.
    pub fn privilege_action(self) -> &'static str {
        match self {
            RecordAction::Assign => "update",
            RecordAction::Export => "read",
            other => other.as_str(),
        }
    }

    /// The `rls::Capability` (View/Action, 2-valued) that gates the
    /// `record_share`/`entity_default_share` capability check for
    /// this action — a deterministic mapping (`Read` needs only `View`;
    /// `Update` and `Delete` both need `Action`, since sharing has never
    /// distinguished the two), kept here so every call site only ever has to
    /// think in terms of one action type, not both.
    pub fn share_capability(self) -> crate::rls::Capability {
        match self {
            RecordAction::Read | RecordAction::Export => crate::rls::Capability::View,
            RecordAction::Update
            | RecordAction::Delete
            | RecordAction::Create
            | RecordAction::Assign
            | RecordAction::Share
            | RecordAction::Bulk => crate::rls::Capability::Action,
        }
    }
}

/// The "which roles does this user effectively hold" CTE — direct
/// (`user_account_mm_role`) OR team-mediated (`role_mm_team`
/// joined through `user_account_mm_team`), always keyed on `$1` =
/// `user_id`. C-19: this exact shape used to be hand-copied into six
/// functions below (`resolve_entity_access_level`, `resolve_owner_visible`,
/// `resolve_condition_grants`, `resolve_all_entity_access_levels`,
/// `any_role_uses_business_unit_scope`, and — inlined slightly differently,
/// selecting `position_hierarchy_enabled` directly instead of projecting
/// `role_id` — `resolve_position_hierarchy_enabled`) — one drifting typo
/// away from a silent authorization gap between them. Spliced in via `format!`, not a
/// bind parameter: this is a fixed literal SQL fragment (no request data),
/// so string composition here carries none of the interpolation risk
/// guidelines §4 warns against — every actual value is still bound
/// positionally by the query that wraps this constant.
pub(crate) const HELD_ROLES_CTE: &str = r#"
    WITH held_roles AS (
        SELECT r.id AS role_id
        FROM role r
        JOIN user_account_mm_role ur ON ur.role_ref = r.id
        WHERE ur.user_ref = $1 AND ur.is_deleted = false AND r.is_deleted = false

        UNION

        SELECT r.id AS role_id
        FROM role r
        JOIN role_mm_team rt ON rt.role_ref = r.id
        JOIN user_account_mm_team ut ON ut.team_ref = rt.team_ref
        WHERE ut.user_ref = $1 AND ut.is_deleted = false
          AND rt.is_deleted = false AND r.is_deleted = false
    )"#;

/// Q10-T4: the ids of the live permission sets assigned to the user bound as
/// `$1`, directly or through a team, whose assignment has not ended. A
/// subquery rather than a CTE so it splices into any statement that binds
/// the user as `$1`; a fixed literal, like [`HELD_ROLES_CTE`].
pub(crate) const HELD_SET_IDS: &str = "SELECT a.set_ref \
     FROM permission_set_assignment a \
     JOIN permission_set s ON s.id = a.set_ref AND s.is_deleted = false \
     WHERE a.is_deleted = false AND (a.ends_at IS NULL OR a.ends_at > now()) \
       AND (a.user_ref = $1 OR a.team_ref IN ( \
            SELECT ut.team_ref FROM user_account_mm_team ut \
            WHERE ut.user_ref = $1 AND ut.is_deleted = false))";

/// Q10-T4: a permission set's depth reads its own access row with
/// [`role_depth_sql`], as a role that is not in D-589 legacy mode: a set is
/// new, so export and bulk are only what it grants.
pub(crate) const SET_AS_ROLE: &str = "(SELECT 1::smallint AS bulk_field_mode)";

/// Q10-T2: one role's depth for the operation bound at `action` (a
/// `RecordAction::as_str`), over `ea` (its `role_mm_entity_access` row,
/// LEFT JOINed) and `r` (the `role` row). A role with no row keeps D-133's
/// default of `Global`, except for export and bulk on a role that is not in
/// D-589 legacy mode, which default to `None`. The read, update and delete
/// arms are the columns they always were.
pub(crate) fn role_depth_sql(action: &str) -> String {
    format!(
        r#"COALESCE(
                CASE {action}::text
                    WHEN 'read'   THEN ea.read_access_level
                    WHEN 'update' THEN ea.write_access_level
                    WHEN 'delete' THEN ea.delete_access_level
                    WHEN 'create' THEN COALESCE(ea.create_access_level, ea.write_access_level)
                    WHEN 'assign' THEN COALESCE(ea.assign_access_level, ea.write_access_level)
                    WHEN 'share'  THEN COALESCE(ea.share_access_level, ea.write_access_level)
                    WHEN 'export' THEN CASE WHEN r.bulk_field_mode = 0
                        THEN GREATEST(ea.export_access_level, ea.read_access_level)
                        ELSE ea.export_access_level END
                    WHEN 'bulk'   THEN CASE WHEN r.bulk_field_mode = 0
                        THEN GREATEST(ea.bulk_access_level, ea.write_access_level)
                        ELSE ea.bulk_access_level END
                END,
                CASE WHEN {action}::text IN ('export', 'bulk') AND r.bulk_field_mode <> 0
                    THEN 0::smallint ELSE 3::smallint END
            )"#
    )
}

/// Q10-T13: refuses an operation (export, bulk, assign, share, ...) when the
/// caller's level for it on `entity_name` is `None`, so a role can allow
/// reading an entity and still withhold exporting or sharing its records.
/// `system.admin` is never refused. The record filter still narrows where a
/// level other than `None` reaches.
pub async fn require_operation_level(
    db: &DbPool,
    ctx: &attome_server::security::SecurityContext,
    entity_ref: Uuid,
    entity_name: &str,
    action: RecordAction,
) -> Result<(), AppError> {
    if ctx.is_admin
        || resolve_entity_access_level(db, ctx.user_id, entity_ref, entity_name, action).await?
            != AccessLevel::None
    {
        return Ok(());
    }
    tracing::debug!(
        user = %ctx.user_id,
        entity = entity_name,
        action = action.as_str(),
        "operation refused: no level for it"
    );
    Err(AppError::Forbidden)
}

/// Q10-T11: the operations `ctx` may perform on `entity_name` somewhere,
/// decided as the record routes decide them: the operation's privilege
/// ([`RecordAction::privilege_action`], through
/// [`crate::context::SecurityContextExt::allows`]) and a level other than
/// `None` for it. A form shows its buttons from this, so nothing it offers is
/// refused by the API for want of a privilege or a level (a particular record
/// can still be out of reach).
pub async fn allowed_entity_actions(
    db: &DbPool,
    ctx: &attome_server::security::SecurityContext,
    entity_ref: Uuid,
    entity_name: &str,
) -> Result<Vec<RecordAction>, AppError> {
    use crate::context::SecurityContextExt;
    const ACTIONS: [RecordAction; 8] = [
        RecordAction::Read,
        RecordAction::Create,
        RecordAction::Update,
        RecordAction::Delete,
        RecordAction::Assign,
        RecordAction::Share,
        RecordAction::Export,
        RecordAction::Bulk,
    ];
    let mut allowed = Vec::new();
    for action in ACTIONS {
        if !ctx.allows(entity_name, action.privilege_action()) {
            continue;
        }
        if ctx.is_admin
            || resolve_entity_access_level(db, ctx.user_id, entity_ref, entity_name, action).await?
                != AccessLevel::None
        {
            allowed.push(action);
        }
    }
    Ok(allowed)
}

/// Resolves the record-level `AccessLevel` for exactly one `(user_id,
/// entity_ref, action)` key — the fix for the cross-entity leak
/// `resolve_access_level` had. Combines, via `MAX`, only:
///
/// 1. `Global`, if `user_id` holds the `"{entity_name}.{action}"` privilege
///    via a **direct** grant (`user_account_mm_privilege`) — a direct
///    grant carries no role to look up a depth from, so it gets the
///    pre-D-133 unscoped default, exactly like `resolve_access_level` used
///    to give every legacy (role-less) deployment.
/// 2. For every role `user_id` holds (direct via `user_account_mm_role`,
///    or team-mediated via `role_mm_team`/`user_account_mm_team`)
///    that **also** grants `"{entity_name}.{action}"` via
///    `role_mm_privilege`/`privilege` — that role's
///    `{action}_access_level` from `role_mm_entity_access` for this
///    exact `entity_ref`, defaulting to `Global` when the role holds the
///    privilege but has no row there yet (D-133's own zero-behavior-change
///    guarantee, carried forward).
///
/// A role's depth for an entity it does NOT grant this privilege for is
/// never consulted — this is what keeps an Employee-scoped `Global` role
/// from ever contributing to a Customer resolution. No applicable grant at
/// all (neither path matches) resolves to `None`, not `Global` — safe by
/// construction, since every real caller reaches this function only after
/// `ctx.require(entity, action)` already confirmed the privilege exists.
///
/// Q14-T3: for an entity whose records are controlled by a parent
/// ([`crate::parent_access`]), the level is the caller's level on the parent
/// entity, through the parent's privilege; the record filter then checks the
/// parent record. One hop: the parent's own roles decide.
pub async fn resolve_entity_access_level(
    db: &DbPool,
    user_id: Uuid,
    entity_ref: Uuid,
    entity_name: &str,
    action: RecordAction,
) -> Result<AccessLevel, AppError> {
    let (entity_ref, entity_name) = match crate::parent_access::link_for(entity_ref) {
        Some(link) => (link.parent, link.parent_name.clone()),
        None => (entity_ref, entity_name.to_owned()),
    };
    let level = entity_level(db, user_id, entity_ref, &entity_name, action).await?;
    // Z4-T8: an agent acting for this user reaches no further than itself.
    match crate::acting_for::acting_agent().filter(|agent| *agent != user_id) {
        Some(agent) => {
            let agent_level = entity_level(db, agent, entity_ref, &entity_name, action).await?;
            Ok(crate::acting_for::lower(level, agent_level))
        }
        None => Ok(level),
    }
}

async fn entity_level(
    db: &DbPool,
    user_id: Uuid,
    entity_ref: Uuid,
    entity_name: &str,
    action: RecordAction,
) -> Result<AccessLevel, AppError> {
    // C-13: no-op unless a subscriber is installed (tracing's whole design,
    // same convention as `attome-metadata/src/provision/ddl.rs`'s DDL-statement
    // event) — purely so a counting test can observe how many times this
    // 3-CTE query actually runs across a batch, without `pg_stat_statements`
    // (unavailable against this repo's CI Postgres image, see that file's
    // comment). Never gated behind `cfg(test)`.
    tracing::debug!(
        %user_id,
        %entity_ref,
        entity_name,
        action = action.as_str(),
        "attome-security: resolving entity access level"
    );
    let privilege_key = format!("{entity_name}.{}", action.privilege_action());

    // U12-T1: the same statement answers whether the caller is confined to
    // their companies (`crate::company_walls`), so a wall costs no extra
    // round trip on the request path. `WITH RECURSIVE` covers the walk up
    // the organisation tree; `held_roles` itself does not recurse.
    let held_roles = HELD_ROLES_CTE.replacen("WITH held_roles", "WITH RECURSIVE held_roles", 1);
    let walls = crate::company_walls::confined_ctes("$5", "$6");
    let depth = role_depth_sql("$4");
    let sql = format!(
        r#"
            {held_roles},
            {walls},
            role_depth AS (
                SELECT {depth} AS depth
                FROM held_roles hr
                JOIN role r ON r.id = hr.role_id
                JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
                JOIN privilege p ON p.id = rp.privilege_ref
                  AND p.is_active = true AND p.key = $3
                LEFT JOIN role_mm_entity_access ea
                    ON ea.role_ref = hr.role_id AND ea.entity_ref = $2 AND ea.is_deleted = false
            ),
            direct_depth AS (
                SELECT 3::smallint AS depth
                FROM user_account_mm_privilege up
                JOIN privilege p ON p.id = up.privilege_ref
                  AND p.is_active = true AND p.key = $3
                WHERE up.user_ref = $1 AND up.is_active = true
            ),
            -- Q10-T4: a permission set counts like one more role.
            set_depth AS (
                SELECT {depth} AS depth
                FROM permission_set_privilege sp
                CROSS JOIN {SET_AS_ROLE} r
                JOIN privilege p ON p.id = sp.privilege_ref
                  AND p.is_active = true AND p.key = $3
                LEFT JOIN permission_set_entity_access ea
                    ON ea.set_ref = sp.set_ref AND ea.entity_ref = $2 AND ea.is_deleted = false
                WHERE sp.is_deleted = false AND sp.set_ref IN ({HELD_SET_IDS})
            )
            SELECT
                (SELECT MAX(depth) FROM (
                    SELECT depth FROM role_depth
                    UNION ALL
                    SELECT depth FROM direct_depth
                    UNION ALL
                    SELECT depth FROM set_depth
                ) combined),
                (SELECT confined FROM wall_confined)
            "#
    );
    // The budget is the query's, not the wait for a pooled connection: under
    // a burst of writes the pool wait alone passed 500 ms and every write
    // failed 500 (release-check 47289492074, audit_throughput_load). The
    // pool's own acquire timeout bounds the wait.
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let (max_level, confined): (Option<i16>, Option<bool>) = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(&sql)
            .bind(user_id)
            .bind(entity_ref)
            .bind(&privilege_key)
            .bind(action.as_str())
            .bind(crate::company_walls::CROSS_COMPANY)
            .bind(crate::company_walls::MAX_DEPTH)
            .fetch_one(&mut *conn),
    )
    .await
    .map_err(|_| AppError::Overloaded("entity-access-level resolution query timed out"))?
    .map_err(AppError::internal)?;

    let level = max_level
        .map(AccessLevel::from_i16)
        .unwrap_or(AccessLevel::None);
    // U12-T1: a person confined to their companies never reads, changes or
    // deletes at `Global` depth; the `BusinessUnit` filter then compares the
    // record's organisation with the companies' organisations.
    Ok(crate::company_walls::wall_level(
        level,
        confined.unwrap_or(false),
    ))
}

/// D-371 (amends D-357 ruling 2): resolves whether `user_id`'s held roles
/// (the same `held_roles` shape [`resolve_entity_access_level`] uses, direct
/// or team-mediated) grant "I own this record" visibility for one
/// `(entity_ref, action)` — `bool_or`-aggregated across every role holding
/// the entity's privilege, since one role opting in is enough (same
/// most-permissive-wins posture the ladder's `MAX` already uses, applied to
/// a boolean). Defaults to `false` on no matching row — the opposite default
/// from the ladder (an absent depth row still resolves to `Global`); silence
/// here means "no widening," matching `read_owner_visible`'s own
/// `DEFAULT FALSE`.
///
/// Q14-T3: for an entity controlled by a parent, the parent's flag, since
/// the record filter checks the parent record's owner.
pub async fn resolve_owner_visible(
    db: &DbPool,
    user_id: Uuid,
    entity_ref: Uuid,
    entity_name: &str,
    action: RecordAction,
) -> Result<bool, AppError> {
    match crate::parent_access::link_for(entity_ref) {
        Some(link) => owner_visible(db, user_id, link.parent, &link.parent_name, action).await,
        None => owner_visible(db, user_id, entity_ref, entity_name, action).await,
    }
}

async fn owner_visible(
    db: &DbPool,
    user_id: Uuid,
    entity_ref: Uuid,
    entity_name: &str,
    action: RecordAction,
) -> Result<bool, AppError> {
    // C-13: see `resolve_entity_access_level`'s identical debug event for why
    // this exists — the counting test greps for both.
    tracing::debug!(
        %user_id,
        %entity_ref,
        entity_name,
        action = action.as_str(),
        "attome-security: resolving owner visibility"
    );
    let privilege_key = format!("{entity_name}.{}", action.privilege_action());

    let sql = format!(
        r#"
            {HELD_ROLES_CTE}
            SELECT bool_or(
                CASE $4::text
                    WHEN 'read'   THEN ea.read_owner_visible
                    WHEN 'update' THEN ea.write_owner_visible
                    WHEN 'delete' THEN ea.delete_owner_visible
                    ELSE false
                END
            )
            FROM held_roles hr
            JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
            JOIN privilege p ON p.id = rp.privilege_ref
              AND p.is_active = true AND p.key = $3
            LEFT JOIN role_mm_entity_access ea
                ON ea.role_ref = hr.role_id AND ea.entity_ref = $2 AND ea.is_deleted = false
            "#
    );
    let owner_visible: Option<bool> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql)
            .bind(user_id)
            .bind(entity_ref)
            .bind(&privilege_key)
            .bind(action.as_str())
            .fetch_one(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("owner-visibility resolution query timed out"))?
    .map_err(AppError::internal)?;

    Ok(owner_visible.unwrap_or(false))
}

/// D-371, for many entities at once: the entities on which `user_id`'s held
/// roles let the owner reach their own records for `action`
/// (`read_owner_visible` and its siblings) — the rule [`owner_visible`]
/// answers for one entity, for a caller that compiles one query over several
/// entities (`query/run`). A child entity controlled by its parent
/// (Q14-T3) takes its parent's answer; the caller looks the parent up.
pub async fn resolve_all_owner_visible(
    db: &DbPool,
    user_id: Uuid,
    action: RecordAction,
) -> Result<HashSet<Uuid>, AppError> {
    let suffix = format!(".{}", action.privilege_action());
    let sql = format!(
        r#"
            {HELD_ROLES_CTE}
            SELECT ei.id
            FROM held_roles hr
            JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
            JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active = true
            JOIN entity_info ei
                ON p.key = ei.logicalname || $2::text
               AND (ei.is_active IS NULL OR ei.is_active = true)
            JOIN role_mm_entity_access ea
                ON ea.role_ref = hr.role_id AND ea.entity_ref = ei.id AND ea.is_deleted = false
            GROUP BY ei.id
            HAVING bool_or(
                CASE $3::text
                    WHEN 'read'   THEN ea.read_owner_visible
                    WHEN 'update' THEN ea.write_owner_visible
                    WHEN 'delete' THEN ea.delete_owner_visible
                    ELSE false
                END
            )
            "#
    );
    let ids: Vec<Uuid> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql)
            .bind(user_id)
            .bind(&suffix)
            .bind(action.as_str())
            .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("owner-visibility resolution query timed out"))?
    .map_err(AppError::internal)?;
    Ok(ids.into_iter().collect())
}

/// D-369: resolves every privilege key `user_id`'s held roles (direct via
/// `user_account_mm_role`, or team-mediated via
/// `role_mm_team`/`user_account_mm_team` — the same
/// `held_roles` shape [`resolve_entity_access_level`] already uses) carry a
/// *conditional* grant for, into [`SecurityContext::condition_grants`]'s
/// shape. Whole-context, not per-`(entity, action)` — resolved once
/// alongside `privileges`/`field_grants`, consulted per request by privilege
/// key.
///
/// A privilege key is present in the result only when **no** role holding it
/// grants it unconditionally: the same most-permissive-role-wins posture
/// `resolve_entity_access_level`'s `MAX`-across-roles rule already applies to
/// the access-level ladder, applied here to "does any held role's grant
/// carry zero condition rows" instead of a numeric depth.
pub async fn resolve_condition_grants(
    db: &DbPool,
    user_id: Uuid,
) -> Result<HashMap<String, Vec<Vec<GrantCondition>>>, AppError> {
    #[derive(sqlx::FromRow)]
    struct Row {
        privilege_key: String,
        role_privilege_ref: Uuid,
        field_logicalname: Option<String>,
        operator: Option<i16>,
        value: Option<serde_json::Value>,
    }

    let sql = format!(
        r#"
            {HELD_ROLES_CTE}
            SELECT p.key AS privilege_key, rp.id AS role_privilege_ref,
                   c.field_logicalname, c.operator, c.value
            FROM held_roles hr
            JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
            JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active = true
            LEFT JOIN role_privilege_condition c
                ON c.role_privilege_ref = rp.id AND c.is_deleted = false
            "#
    );
    let rows: Vec<Row> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(&sql).bind(user_id).fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("condition-grant resolution query timed out"))?
    .map_err(AppError::internal)?;

    // Pass 1: group by the individual (privilege_key, role_privilege_ref)
    // grant — an empty Vec means that specific grant is unconditional.
    let mut by_grant: HashMap<(String, Uuid), Vec<GrantCondition>> = HashMap::new();
    // V2-D1532 (2): one-hop fields resolved once per (entity, field).
    let mut hops: HashMap<(String, String), Option<ConditionHop>> = HashMap::new();
    for row in rows {
        let entity = row
            .privilege_key
            .split('.')
            .next()
            .unwrap_or_default()
            .to_owned();
        let entry = by_grant
            .entry((row.privilege_key, row.role_privilege_ref))
            .or_default();
        if let (Some(field_logicalname), Some(op), Some(value)) =
            (row.field_logicalname, row.operator, row.value)
        {
            // An out-of-range operator can't happen through the admin write
            // path (validated there), but a stray/corrupted row must not
            // panic resolution for every other grant — drop just this
            // condition, narrowing the grant rather than widening it.
            if let Some(operator) = ConditionOperator::from_i16(op) {
                let hop = match crate::conditions::split_hop(&field_logicalname) {
                    Some((lookup, far)) => {
                        let key = (entity.clone(), field_logicalname.clone());
                        match hops.get(&key) {
                            Some(hop) => hop.clone(),
                            None => {
                                let hop = resolve_hop(db, &entity, lookup, far).await?;
                                hops.insert(key, hop.clone());
                                hop
                            }
                        }
                    }
                    None => None,
                };
                entry.push(GrantCondition {
                    field_logicalname,
                    operator,
                    value,
                    hop,
                });
            }
        }
    }

    // Pass 2: fold per privilege_key — any unconditional grant removes the
    // key entirely (checked via a separate set so iteration order over the
    // unordered `by_grant` map can never matter).
    let mut by_key: HashMap<String, Vec<Vec<GrantCondition>>> = HashMap::new();
    let mut unconditional_keys: HashSet<String> = HashSet::new();
    for ((key, _role_privilege_ref), conditions) in by_grant {
        if conditions.is_empty() {
            unconditional_keys.insert(key);
        } else {
            by_key.entry(key).or_default().push(conditions);
        }
    }
    for key in &unconditional_keys {
        by_key.remove(key);
    }

    Ok(by_key)
}

/// V2-D1532 (2): the far entity of the one-hop condition `lookup.far` on
/// `entity`, from live metadata: `lookup` is a live lookup of `entity`, and
/// `far` a live lookup of the entity it points to that a condition may
/// target (filterable, not sensitive, not a gated confirmed label). `None`
/// when any of that does not hold; the condition then renders as `FALSE`.
async fn resolve_hop(
    db: &DbPool,
    entity: &str,
    lookup: &str,
    far: &str,
) -> Result<Option<ConditionHop>, AppError> {
    let far_entity: Option<String> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            "SELECT t.logicalname \
               FROM entity_info e \
               JOIN attribute_info a ON a.entity_ref = e.id AND a.logicalname = $2 \
                    AND (a.is_active IS NULL OR a.is_active = true) AND COALESCE(a.\"type\", 3) = 11 \
               JOIN entity_info t ON t.id = a.lookup_entity_ref \
                    AND (t.is_active IS NULL OR t.is_active = true) \
               JOIN attribute_info f ON f.entity_ref = t.id AND f.logicalname = $3 \
                    AND (f.is_active IS NULL OR f.is_active = true) AND COALESCE(f.\"type\", 3) = 11 \
                    AND COALESCE(f.is_filterable, false) AND NOT COALESCE(f.is_sensitive, false) \
                    AND NOT (COALESCE(f.sensitivity_confirmed, false) \
                             AND COALESCE(f.sensitivity, 'internal') IN ('personal', 'financial', 'health', 'secret')) \
              WHERE e.logicalname = $1 AND (e.is_active IS NULL OR e.is_active = true) \
              LIMIT 1",
        )
        .bind(entity)
        .bind(lookup)
        .bind(far)
        .fetch_optional(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("condition hop resolution query timed out"))?
    .map_err(AppError::internal)?;
    Ok(far_entity.map(|entity| ConditionHop { entity }))
}

/// Bulk variant of [`resolve_entity_access_level`] — resolves `user_id`'s
/// record-level depth for `action` across **every** entity the caller holds
/// `"{entity}.{action}"` on, in one query, keyed by `entity_info.
/// logicalname` (not `entity_ref` — the one caller this exists for,
/// [`crate::rls::polymorphic_audit_predicate`], only ever has the
/// polymorphic `entity_name` text column to join against, never the target's
/// `entity_ref`). Same two sources of truth as the single-entity function
/// (direct grant / role grant + `role_mm_entity_access` depth,
/// `MAX`-combined) — generalized by joining `entity_info` and grouping
/// by entity instead of filtering to one, not a second implementation.
///
/// Built for D-140's named follow-up (`query_exec.rs`'s polymorphic-audit
/// list path): a `audit_header`/`audit_snapshot`/`audit_detail`
/// row's *target* entity varies row-to-row, so resolving access per row via
/// [`resolve_entity_access_level`] would be a per-distinct-target-entity N+1
/// against Postgres. Entity counts are small (dozens per deployment, not
/// per-row), so resolving every entity's depth once per request and joining
/// the result in-query is the bounded alternative D-140 named.
///
/// An entity absent from the returned map means `user_id` holds no
/// `"{entity}.{action}"` privilege on it at all — callers must treat that the
/// same as [`AccessLevel::None`] plus "no privilege" (i.e. exclude the row
/// entirely unless an explicit `record_share` grants it), matching
/// `require_referenced_record_access`'s single-record behavior of failing
/// closed to `NotFound` when the entity-level `ctx.require` check fails.
///
/// Mechanically derived from `resolve_entity_access_level`'s query by joining
/// `entity_info` and grouping instead of filtering. That derivation
/// carried a `TODO(needs a live Postgres)` until 2026-08-11; it is now run
/// against a real database by `resolver.rs`'s
/// `bulk_entity_access_levels_agree_with_the_single_entity_resolver` and
/// `bulk_entity_access_levels_is_empty_for_a_user_with_no_grants`, which cover
/// the three things that TODO named:
///
/// - the `privilege.key = logicalname || '.' || action` join, pinned
///   from both sides — an entity granted only `.update` must not appear in a
///   `Read` resolve (the suffix half), and an entity whose `.read` this user
///   was never granted must not appear either (the grant half);
/// - the `GROUP BY logicalname, entity_ref` + `MAX(depth)` shape, via one
///   entity reachable through two roles at different depths resolving to the
///   more permissive one;
/// - the empty-result case, via a user with zero role and zero direct grants,
///   asserted while an ungranted entity does exist in the table — so it proves
///   the grant join filters rather than that the table was empty.
///
/// Each entity is also cross-checked against [`resolve_entity_access_level`]
/// itself, with absolute values asserted alongside, so a matching pair of
/// wrong answers still fails.
pub async fn resolve_all_entity_access_levels(
    db: &DbPool,
    user_id: Uuid,
    action: RecordAction,
) -> Result<HashMap<String, (Uuid, AccessLevel)>, AppError> {
    let mut levels = all_entity_access_levels(db, user_id, action).await?;
    // Z4-T8: an agent acting for this user reaches no further than itself
    // on any entity; one it has no level on is `None`.
    if let Some(agent) = crate::acting_for::acting_agent().filter(|agent| *agent != user_id) {
        let agent_levels = all_entity_access_levels(db, agent, action).await?;
        for (name, (_, level)) in &mut levels {
            let agent_level = agent_levels
                .get(name)
                .map_or(AccessLevel::None, |(_, level)| *level);
            *level = crate::acting_for::lower(*level, agent_level);
        }
    }
    Ok(levels)
}

async fn all_entity_access_levels(
    db: &DbPool,
    user_id: Uuid,
    action: RecordAction,
) -> Result<HashMap<String, (Uuid, AccessLevel)>, AppError> {
    let suffix = format!(".{}", action.privilege_action());
    let depth = role_depth_sql("$3");

    let sql = format!(
        r#"
            {HELD_ROLES_CTE},
            role_depth AS (
                SELECT ei.logicalname, ei.id AS entity_ref, {depth} AS depth
                FROM held_roles hr
                JOIN role r ON r.id = hr.role_id
                JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
                JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active = true
                JOIN entity_info ei
                    ON p.key = ei.logicalname || $2::text
                   AND (ei.is_active IS NULL OR ei.is_active = true)
                LEFT JOIN role_mm_entity_access ea
                    ON ea.role_ref = hr.role_id AND ea.entity_ref = ei.id AND ea.is_deleted = false
            ),
            direct_depth AS (
                SELECT ei.logicalname, ei.id AS entity_ref, 3::smallint AS depth
                FROM user_account_mm_privilege up
                JOIN privilege p ON p.id = up.privilege_ref AND p.is_active = true
                JOIN entity_info ei
                    ON p.key = ei.logicalname || $2::text
                   AND (ei.is_active IS NULL OR ei.is_active = true)
                WHERE up.user_ref = $1 AND up.is_active = true
            ),
            -- Q10-T4: a permission set counts like one more role.
            set_depth AS (
                SELECT ei.logicalname, ei.id AS entity_ref, {depth} AS depth
                FROM permission_set_privilege sp
                CROSS JOIN {SET_AS_ROLE} r
                JOIN privilege p ON p.id = sp.privilege_ref AND p.is_active = true
                JOIN entity_info ei
                    ON p.key = ei.logicalname || $2::text
                   AND (ei.is_active IS NULL OR ei.is_active = true)
                LEFT JOIN permission_set_entity_access ea
                    ON ea.set_ref = sp.set_ref AND ea.entity_ref = ei.id AND ea.is_deleted = false
                WHERE sp.is_deleted = false AND sp.set_ref IN ({HELD_SET_IDS})
            )
            SELECT logicalname, entity_ref, MAX(depth) AS depth
            FROM (
                SELECT logicalname, entity_ref, depth FROM role_depth
                UNION ALL
                SELECT logicalname, entity_ref, depth FROM direct_depth
                UNION ALL
                SELECT logicalname, entity_ref, depth FROM set_depth
            ) combined
            GROUP BY logicalname, entity_ref
            "#
    );
    // As in entity_level: the budget is the query's, not the pool wait's.
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let rows: Vec<(String, Uuid, Option<i16>)> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(&sql)
            .bind(user_id)
            .bind(&suffix)
            .bind(action.as_str())
            .fetch_all(&mut *conn),
    )
    .await
    .map_err(|_| AppError::Overloaded("bulk entity-access-level resolution query timed out"))?
    .map_err(AppError::internal)?;

    Ok(rows
        .into_iter()
        .map(|(logicalname, entity_ref, depth)| {
            (
                logicalname,
                (
                    entity_ref,
                    depth
                        .map(AccessLevel::from_i16)
                        .unwrap_or(AccessLevel::None),
                ),
            )
        })
        .collect())
}

/// Resolves, in one query, the set of `entity_ref`s on which `user_id` (or
/// one of `team_ids`) holds an **allow** `entity_default_share` row
/// at or above `required_capability` — the request-scoped input
/// [`crate::rls::polymorphic_audit_predicate`] needs to stop re-evaluating
/// that same question once per candidate row.
///
/// `entity_default_share` is keyed on `(entity_ref, principal_type,
/// principal_id, capability)` and has **no `record_id` column at all**, so its
/// answer is identical for every row of a given entity. Inside a per-row
/// predicate it was therefore a correlated subquery returning a constant —
/// paid once per candidate row for nothing. Hoisting it here turns it into a
/// `boolean[]` bind array indexed by the same `pos` the access-level array
/// already uses (see `polymorphic_audit_predicate`'s SQL).
///
/// The capability range matches the in-SQL check it replaces exactly:
/// `capability BETWEEN required AND 1` — an `action` (1) share satisfies a
/// `view` (0) requirement, and `deny` (2) never satisfies either (D-133 (4),
/// see [`crate::rls::Capability`]). Principals are the user and their teams
/// only; `subordinate_user_ids` is deliberately absent, matching the
/// default-share leg of both `build_predicate` and the polymorphic predicate
/// (F138's position hierarchy expands *record* shares, never entity defaults).
///
/// Deny is **not** resolved here. Deny rows live in `record_share`
/// and are inherently per-record, so the `NOT EXISTS` deny check stays in the
/// per-row predicate where it belongs — this hoist removes one of the three
/// correlated subqueries, never the deny guard.
pub async fn resolve_default_share_entities(
    db: &DbPool,
    user_id: Uuid,
    team_ids: &[Uuid],
    required_capability: i16,
) -> Result<HashSet<Uuid>, AppError> {
    let rows: Vec<(Uuid,)> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_as(
            r#"
            SELECT DISTINCT d.entity_ref
            FROM entity_default_share d
            WHERE d.capability BETWEEN $3::smallint AND 1
              AND (
                    (d.principal_type = 0 AND d.principal_id = $1::uuid)
                 OR (d.principal_type = 1 AND d.principal_id = ANY($2::uuid[]))
              )
            "#,
        )
        .bind(user_id)
        .bind(team_ids)
        .bind(required_capability)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("default-share resolution query timed out"))?
    .map_err(AppError::internal)?;

    Ok(rows.into_iter().map(|(entity_ref,)| entity_ref).collect())
}

/// True iff any role `user_id` holds (direct or team-mediated) has an
/// entity-access row anywhere at `BusinessUnit` depth on any operation — a
/// cheap existence check gating whether `resolve_accessible_org_ids`'s
/// recursive-CTE walk is worth paying for at
/// all this resolve cycle. Mirrors the "don't pay for a tier this caller
/// doesn't use" discipline `resolve_record_level_context` already applies;
/// unlike the old single-scalar `access_level`, depth is now per-entity, so
/// this can only ever be a conservative "might need it somewhere" existence
/// check, not a precise per-entity gate — a caller for whom this is true but
/// whose actual request never touches a `BusinessUnit`-scoped entity simply
/// paid for `accessible_org_ids` it won't end up using this cycle, same cost
/// class as any other cache-refresh-time speculation.
pub async fn any_role_uses_business_unit_scope(
    db: &DbPool,
    user_id: Uuid,
) -> Result<bool, AppError> {
    let sql = format!(
        r#"
            {HELD_ROLES_CTE}
            SELECT EXISTS(
                SELECT 1 FROM role_mm_entity_access ea
                JOIN held_roles hr ON hr.role_id = ea.role_ref
                WHERE ea.is_deleted = false
                  AND 2 IN (
                      ea.read_access_level, ea.write_access_level, ea.delete_access_level,
                      ea.create_access_level, ea.assign_access_level, ea.share_access_level,
                      ea.export_access_level, ea.bulk_access_level
                  )
            ) OR EXISTS(
                -- Q10-T4: a permission set's levels count too.
                SELECT 1 FROM permission_set_entity_access ea
                WHERE ea.is_deleted = false AND ea.set_ref IN ({HELD_SET_IDS})
                  AND 2 IN (
                      ea.read_access_level, ea.write_access_level, ea.delete_access_level,
                      ea.create_access_level, ea.assign_access_level, ea.share_access_level,
                      ea.export_access_level, ea.bulk_access_level
                  )
            )
            "#
    );
    let found: Option<bool> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql).bind(user_id).fetch_one(db),
    )
    .await
    .map_err(|_| AppError::internal("business-unit-scope existence check timed out"))?
    .map_err(AppError::internal)?;

    Ok(found.unwrap_or(false))
}

/// Q10-T2: the `"{entity_ref}.{action}"` keys whose `BusinessUnit` depth
/// stops at the caller's own units, for [`attome_server::security::UnitScope`].
/// A key is listed when at least one held role grants the operation at
/// `BusinessUnit` depth and every such role turns child units off. A role
/// that reaches `Global` for the same key makes the depth `Global`, where
/// the flag is never read, so it needs no special case here. Create, export
/// and bulk have no flag and are never listed. Only roles holding the
/// operation's privilege count, as in [`resolve_entity_access_level`].
/// A17-T3: the `"{entity_ref}.{action}"` keys (read, update, delete) where
/// some held role that grants the operation's privilege reaches the caller's
/// position subtree (`{action}_owner_subtree`). One role is enough, the same
/// most-permissive rule as the owner-visible flags.
pub async fn resolve_owner_subtree(
    db: &DbPool,
    user_id: Uuid,
) -> Result<HashSet<String>, AppError> {
    let sql = format!(
        r#"
            {HELD_ROLES_CTE}
            SELECT DISTINCT ea.entity_ref::text || '.' || a.action
            FROM held_roles hr
            JOIN role_mm_entity_access ea
                ON ea.role_ref = hr.role_id AND ea.is_deleted = false
            JOIN entity_info ei ON ei.id = ea.entity_ref
            CROSS JOIN LATERAL (VALUES
                ('read',   ea.read_owner_subtree),
                ('update', ea.write_owner_subtree),
                ('delete', ea.delete_owner_subtree)
            ) AS a(action, subtree)
            JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
            JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active = true
              AND p.key = ei.logicalname || '.' || a.action
            WHERE a.subtree
            "#
    );
    let keys: Vec<String> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql).bind(user_id).fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("owner-subtree resolution query timed out"))?
    .map_err(AppError::internal)?;
    Ok(keys.into_iter().collect())
}

pub async fn resolve_own_units_only(
    db: &DbPool,
    user_id: Uuid,
) -> Result<HashSet<String>, AppError> {
    let sql = format!(
        r#"
            {HELD_ROLES_CTE},
            depths AS (
                SELECT ea.entity_ref, a.action, a.children
                FROM held_roles hr
                JOIN role_mm_entity_access ea
                    ON ea.role_ref = hr.role_id AND ea.is_deleted = false
                JOIN entity_info ei ON ei.id = ea.entity_ref
                CROSS JOIN LATERAL (VALUES
                    ('read',   'read',   ea.read_access_level, ea.read_bu_children),
                    ('update', 'update', ea.write_access_level, ea.write_bu_children),
                    ('delete', 'delete', ea.delete_access_level, ea.delete_bu_children),
                    ('assign', 'update',
                        COALESCE(ea.assign_access_level, ea.write_access_level), ea.assign_bu_children),
                    ('share',  'share',
                        COALESCE(ea.share_access_level, ea.write_access_level), ea.share_bu_children)
                ) AS a(action, privilege_action, depth, children)
                JOIN role_mm_privilege rp ON rp.role_ref = hr.role_id AND rp.is_deleted = false
                JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active = true
                  AND p.key = ei.logicalname || '.' || a.privilege_action
                WHERE a.depth = 2

                UNION ALL

                -- Q10-T4: a permission set's flags count like a role's.
                SELECT ea.entity_ref, a.action, a.children
                FROM permission_set_entity_access ea
                JOIN entity_info ei ON ei.id = ea.entity_ref
                CROSS JOIN LATERAL (VALUES
                    ('read',   'read',   ea.read_access_level, ea.read_bu_children),
                    ('update', 'update', ea.write_access_level, ea.write_bu_children),
                    ('delete', 'delete', ea.delete_access_level, ea.delete_bu_children),
                    ('assign', 'update',
                        COALESCE(ea.assign_access_level, ea.write_access_level), ea.assign_bu_children),
                    ('share',  'share',
                        COALESCE(ea.share_access_level, ea.write_access_level), ea.share_bu_children)
                ) AS a(action, privilege_action, depth, children)
                JOIN permission_set_privilege sp ON sp.set_ref = ea.set_ref AND sp.is_deleted = false
                JOIN privilege p ON p.id = sp.privilege_ref AND p.is_active = true
                  AND p.key = ei.logicalname || '.' || a.privilege_action
                WHERE ea.is_deleted = false AND a.depth = 2
                  AND ea.set_ref IN ({HELD_SET_IDS})
            )
            SELECT entity_ref::text || '.' || action
            FROM depths
            GROUP BY entity_ref, action
            HAVING NOT bool_or(children)
            "#
    );
    let keys: Vec<String> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql).bind(user_id).fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("own-units-only resolution query timed out"))?
    .map_err(AppError::internal)?;
    Ok(keys.into_iter().collect())
}

/// Q10-T2: the caller's own units without the units under them — the two
/// seeds [`resolve_accessible_org_ids`] walks down from (memberships and the
/// home unit), not the walk itself.
pub async fn resolve_own_org_ids(db: &DbPool, user_id: Uuid) -> Result<Vec<Uuid>, AppError> {
    tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            r#"
            SELECT m.organization_ref
            FROM user_account_mm_organization m
            JOIN organization o ON o.id = m.organization_ref
            WHERE m.user_ref = $1 AND m.is_deleted = false

            UNION

            SELECT u.organization_ref
            FROM user_account u
            JOIN organization o ON o.id = u.organization_ref
            WHERE u.id = $1
            "#,
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("own-org resolution query timed out"))?
    .map_err(AppError::internal)
}

/// Every `team.id` `user_id` is a member of, via
/// `user_account_mm_team`. Consulted by `rls_predicate`'s `Team` tier and
/// by explicit share rows targeting a team.
pub async fn resolve_team_ids(db: &DbPool, user_id: Uuid) -> Result<Vec<Uuid>, AppError> {
    tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            "SELECT team_ref FROM user_account_mm_team \
             WHERE user_ref = $1 AND is_deleted = false",
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("team-membership resolution query timed out"))?
    .map_err(AppError::internal)
}

/// D-789 §4.3: every live `role.id` `user_id` holds — directly
/// (`user_account_mm_role`) or through a team (`role_mm_team`
/// joined through `user_account_mm_team`), the same two paths
/// [`resolve_privileges`] walks — sorted and de-duplicated. The audience of
/// role-scoped business rules (`SecurityContext::role_ids`).
pub async fn resolve_role_ids(db: &DbPool, user_id: Uuid) -> Result<Vec<Uuid>, AppError> {
    tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            r#"
            SELECT r.id
            FROM role r
            JOIN user_account_mm_role ur ON ur.role_ref = r.id
            WHERE ur.user_ref = $1 AND ur.is_deleted = false AND r.is_deleted = false

            UNION

            SELECT r.id
            FROM role r
            JOIN role_mm_team rt ON rt.role_ref = r.id
            JOIN user_account_mm_team ut ON ut.team_ref = rt.team_ref
            WHERE ut.user_ref = $1 AND ut.is_deleted = false
              AND rt.is_deleted = false AND r.is_deleted = false

            ORDER BY 1
            "#,
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("role-membership resolution query timed out"))?
    .map_err(AppError::internal)
}

/// Every `organization.id` reachable for `BusinessUnit`-tier scoping:
/// the caller's own org(s), plus every descendant of each via
/// `organization.organization_ref`'s self-reference (D-133 §4), found
/// through the materialised `organization.unit_path` (Q10-T3) — "my org(s)
/// plus every sub-org," matching the manager-sees-subordinates requirement.
/// Only worth calling when the caller's resolved `access_level` is
/// `BusinessUnit` or lower doesn't need it (`Global` skips filtering entirely; `None`/`Team` never consult this
/// set) — callers should gate on that before paying this query.
///
/// The recursive walk is seeded from **two** sources, not one:
///
///   1. explicit multi-org membership (`user_account_mm_organization`),
///      D-133 §4's original and only seed; and
///   2. the caller's *home org* — the single-valued
///      `user_account.organization_ref` that D-133 kept "unchanged as
///      the user's primary/home org" for audit stamping and notification
///      targeting.
///
/// Adding (2) is what makes the BusinessUnit tier work out of the box. With
/// only (1), a deployment whose admin set a role to `BusinessUnit` depth
/// without *also* hand-inserting membership rows resolved an empty org set,
/// and `organization_ref = ANY('{}')` matched nothing — the caller saw zero
/// records, which reads as a permissions bug rather than as the deliberate
/// fail-closed it technically was. Every user has a home org since migration
/// `0102_default_root_organization.sql` backfilled one, so BusinessUnit depth
/// now means "my business unit and everything under it" from the first boot,
/// and an admin narrows from there by creating sub-orgs.
///
/// This widens BusinessUnit-tier reach relative to pre-`0102` behavior. It
/// cannot widen `Global` (unfiltered already), `Team`, or `None` — those tiers
/// never consult this set at all — and it grants nothing to a caller holding
/// no `BusinessUnit`-depth role, since `rls_predicate` only emits the org
/// comparison at that exact depth.
pub async fn resolve_accessible_org_ids(db: &DbPool, user_id: Uuid) -> Result<Vec<Uuid>, AppError> {
    tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            // One non-recursive term (the UNION of both seeds, collapsed into
            // an IN-subquery) and one recursive term, rather than three
            // top-level UNION branches — PostgreSQL's WITH RECURSIVE grammar
            // is specified as `non_recursive_term UNION recursive_term`, so
            // keeping the seeds inside a subquery leaves no ambiguity about
            // where that split falls.
            // Q10-T3: every unit under a seed is one prefix range on the
            // indexed `unit_path` (migration 0312 keeps it right on every
            // write), not a recursive walk. Paths are lowercase UUIDs, `-`
            // and `/`, all below `g`, so `[path, path || 'g')` is exactly
            // the subtree.
            r#"
            WITH seeds AS (
                SELECT o.id, o.unit_path
                FROM organization o
                WHERE o.id IN (
                    SELECT m.organization_ref
                    FROM user_account_mm_organization m
                    WHERE m.user_ref = $1 AND m.is_deleted = false

                    UNION

                    SELECT u.organization_ref
                    FROM user_account u
                    WHERE u.id = $1 AND u.organization_ref IS NOT NULL
                )
            )
            SELECT s.id FROM seeds s
            UNION
            SELECT o.id
            FROM seeds s
            JOIN organization o
              ON s.unit_path IS NOT NULL
             AND o.unit_path ~>=~ s.unit_path
             AND o.unit_path ~<~ (s.unit_path || 'g')
            "#,
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("accessible-org resolution query timed out"))?
    .map_err(AppError::internal)
}

// ── F138: position hierarchy resolution ────────────────────────────────

/// The most permissive `role.position_hierarchy_enabled` across every
/// role `user_id` holds — direct or team-mediated, same two-path UNION shape
/// `resolve_access_level` already uses, `bool_or` instead of `MAX`. A caller
/// holding zero roles (or every held role has this flag false) resolves to
/// `false` — there is no "flag absent means enabled" case to mirror
/// `resolve_access_level`'s NULL->Global special case, since a disabled flag
/// is already the safe, zero-behavior-change default (unlike `access_level`,
/// where NULL had to map to the *permissive* end for backward compatibility).
pub async fn resolve_position_hierarchy_enabled(
    db: &DbPool,
    user_id: Uuid,
) -> Result<bool, AppError> {
    let sql = format!(
        r#"
            {HELD_ROLES_CTE}
            SELECT bool_or(r.position_hierarchy_enabled)
            FROM held_roles hr
            JOIN role r ON r.id = hr.role_id
            "#
    );
    let enabled: Option<bool> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(&sql).bind(user_id).fetch_one(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("position-hierarchy-flag resolution query timed out"))?
    .map_err(AppError::internal)?;

    Ok(enabled.unwrap_or(false))
}

/// Every `user_account.id` in `user_id`'s position subtree: every user
/// assigned to a position that descends from a position `user_id` holds —
/// never `user_id`'s own position's other members (peers), only strict
/// descendants, matching hierarchy security's "never sideways" rule.
///
/// Bounded to 100 levels and guarded against a cycle in `parent_position_ref`
/// via the accumulated `path` array — the same defensive posture F019's
/// hierarchical self-reference entities use for their own recursive walk,
/// applied here too since `position` is a fresh admin-editable tree
/// (unlike `organization`'s equivalent walk in
/// `resolve_accessible_org_ids`, which has no admin-facing mutation endpoint
/// in this codebase and so has never needed one). A cycle should already be
/// impossible by construction — `assign_position_parent` rejects one at
/// write time — this is defense in depth, not the primary guard.
pub async fn resolve_subordinate_user_ids(
    db: &DbPool,
    user_id: Uuid,
) -> Result<Vec<Uuid>, AppError> {
    tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            r#"
            WITH RECURSIVE held_positions AS (
                SELECT position_ref
                FROM user_account_mm_position
                WHERE user_ref = $1 AND is_deleted = false
            ),
            descendants AS (
                SELECT p.id, 1 AS depth, ARRAY[p.id] AS path
                FROM position p
                WHERE p.parent_position_ref IN (SELECT position_ref FROM held_positions)
                  AND p.is_deleted = false

                UNION ALL

                SELECT p.id, d.depth + 1, d.path || p.id
                FROM position p
                JOIN descendants d ON p.parent_position_ref = d.id
                WHERE p.is_deleted = false
                  AND d.depth < 100
                  AND NOT p.id = ANY(d.path)
            )
            SELECT DISTINCT m.user_ref
            FROM user_account_mm_position m
            JOIN descendants d ON m.position_ref = d.id
            WHERE m.is_deleted = false
            "#,
        )
        .bind(user_id)
        .fetch_all(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("position-subordinate resolution query timed out"))?
    .map_err(AppError::internal)
}

/// Walks up from `proposed_parent_id` via `parent_position_ref` and returns
/// `true` if `position_id` appears in that ancestor chain — meaning setting
/// `position_id`'s parent to `proposed_parent_id` would create a cycle.
/// Called by the admin reparent endpoint before writing, bounded to 100
/// levels (same bound `resolve_subordinate_user_ids` uses) so a pre-existing
/// data anomaly can't turn this check itself into a runaway query.
pub async fn would_create_position_cycle(
    db: &DbPool,
    position_id: Uuid,
    proposed_parent_id: Uuid,
) -> Result<bool, AppError> {
    if position_id == proposed_parent_id {
        return Ok(true);
    }

    let found: Option<bool> = tokio::time::timeout(
        QUERY_TIMEOUT,
        sqlx::query_scalar(
            r#"
            WITH RECURSIVE ancestors AS (
                SELECT id, parent_position_ref, 1 AS depth, ARRAY[id] AS path
                FROM position
                WHERE id = $2 AND is_deleted = false

                UNION ALL

                SELECT p.id, p.parent_position_ref, a.depth + 1, a.path || p.id
                FROM position p
                JOIN ancestors a ON p.id = a.parent_position_ref
                WHERE p.is_deleted = false
                  AND a.depth < 100
                  AND NOT p.id = ANY(a.path)
            )
            SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = $1)
            "#,
        )
        .bind(position_id)
        .bind(proposed_parent_id)
        .fetch_one(db),
    )
    .await
    .map_err(|_| AppError::Overloaded("position-cycle-check query timed out"))?
    .map_err(AppError::internal)?;

    Ok(found.unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_grant_wins_over_a_conditional_one() {
        let row = |field: &str, expression: &str| {
            (
                "account".to_owned(),
                field.to_owned(),
                expression.to_owned(),
            )
        };
        let full: HashSet<String> = ["account.iban".to_owned()].into_iter().collect();
        let grouped = group_read_conditions(
            vec![
                row("tax_id", "region == \"gcc\""),
                row("tax_id", "tier == 1"),
                row("tax_id", "region == \"gcc\""),
                row("iban", "tier == 2"),
                row("salary", "  "),
            ],
            &full,
        );
        assert_eq!(
            grouped.get("account.tax_id"),
            Some(&vec![
                "region == \"gcc\"".to_owned(),
                "tier == 1".to_owned()
            ])
        );
        assert!(!grouped.contains_key("account.iban"), "full wins");
        assert!(!grouped.contains_key("account.salary"), "blank is no grant");
    }
}
