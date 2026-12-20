//! N18: the portal account, or the visitor, a customer-facing bot acts for.
//!
//! A bot never gets a staff [`attome_server::security::SecurityContext`] for a
//! customer (D-576). It gets a [`BotCaller`], and reaches records only through
//! [`plan`]: the same [`AccessPlan`] the portal's own record routes build from
//! the caller's one role. So a signed-in customer's bot can do what that
//! customer can do, and a visitor's bot what the portal's visitor role grants.
//!
//! A chat learns who it speaks for from a short-lived, single-use code: the
//! signed-in portal page asks for one ([`issue_code`]) and the chat redeems it
//! ([`redeem_code`]). What is kept is the sign-in itself (its epoch and refresh
//! family), checked again on every use ([`signed_in`]), so signing out of the
//! portal ends the bot's access too.
//!
//! On WhatsApp and SMS there is no portal page. There the chat finds the one
//! account linked to the sender's contact ([`account_for_party`]: a hint, never
//! proof), sends that number a one-time code, and a right code opens a sign-in
//! of its own ([`open_chat_sign_in`]), which ends after [`CHAT_SIGN_IN_SECS`]
//! and with everything that ends a portal sign-in. An account with two-step
//! sign-in, or on a portal that requires it, never signs in this way: the
//! channel cannot ask for the second step.

use std::sync::Arc;

use attome_auth::apikey_hash::PepperRing;
use attome_core::{DataClassification, EntityMetaRegistry};
use attome_records::access_plan::AccessPlan;
use attome_types::AppError;
use chrono::{DateTime, Duration, Utc};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::auth::{self, PortalPrincipal};
use crate::provision::{self, PortalDetail};
use crate::{policy, secret, signup};

/// How long a code lives: the page hands it straight to the chat.
pub const CODE_TTL_SECS: i64 = 120;

/// How long a sign-in by a code sent on WhatsApp or SMS lasts at most.
pub const CHAT_SIGN_IN_SECS: i64 = 24 * 60 * 60;

/// The name a visitor's changes carry in the audit trail.
const VISITOR_LABEL: &str = "Visitor";

/// A sign-in, as a chat keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::FromRow)]
pub struct SignIn {
    pub webportal_id: Uuid,
    pub webportal_user_id: Uuid,
    pub auth_epoch: i32,
    pub family_id: Uuid,
}

/// Who a bot acts for, resolved live.
#[derive(Debug, Clone)]
pub struct BotCaller {
    pub portal: PortalDetail,
    pub principal: PortalPrincipal,
    /// False for a visitor, who has no account.
    pub signed_in: bool,
}

/// Issues a code for the signed-in `principal`. Their earlier codes stop
/// working, and long-expired ones are removed.
pub async fn issue_code(
    conn: &mut PgConnection,
    ring: &PepperRing,
    principal: &PortalPrincipal,
) -> Result<(String, DateTime<Utc>), AppError> {
    sqlx::query(
        "DELETE FROM webportal_assistant_code \
         WHERE webportal_user_id = $1 OR expires_at < NOW() - INTERVAL '1 day'",
    )
    .bind(principal.user_id)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let minted = secret::mint(ring);
    let expires_at = Utc::now() + Duration::seconds(CODE_TTL_SECS);
    let stored = sqlx::query(
        "INSERT INTO webportal_assistant_code \
           (id, secret_hash, webportal_id, webportal_user_id, auth_epoch, family_id, expires_at) \
         SELECT $1, $2, $3, c.webportal_user_id, c.auth_epoch, $5, $6 \
           FROM webportal_credential c WHERE c.webportal_user_id = $4",
    )
    .bind(minted.id)
    .bind(&minted.secret_hash)
    .bind(principal.webportal_id)
    .bind(principal.user_id)
    .bind(principal.family_id)
    .bind(expires_at)
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if stored.rows_affected() == 0 {
        // The account lost its credential after this request authenticated.
        return Err(AppError::Unauthorized);
    }
    Ok((minted.bearer, expires_at))
}

/// Uses a code up. `None` for anything but a live, unused code; callers give
/// one answer for every miss.
pub async fn redeem_code(
    conn: &mut PgConnection,
    ring: &PepperRing,
    bearer: &str,
) -> Result<Option<SignIn>, AppError> {
    let Some((id, presented)) = secret::parse(bearer) else {
        secret::verify(ring, bearer, None).await?;
        return Ok(None);
    };
    let stored: Option<String> = sqlx::query_scalar(
        "SELECT secret_hash FROM webportal_assistant_code \
         WHERE id = $1 AND used_at IS NULL AND expires_at > NOW()",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if !secret::verify(ring, presented, stored.as_deref()).await? {
        return Ok(None);
    }
    // Conditional on still being unused: of two redemptions, one wins.
    sqlx::query_as(
        "UPDATE webportal_assistant_code SET used_at = NOW() \
         WHERE id = $1 AND used_at IS NULL AND expires_at > NOW() \
         RETURNING webportal_id, webportal_user_id, auth_epoch, family_id",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)
}

/// The portal `id`, when it is live, enabled and has accounts.
async fn live_portal(conn: &mut PgConnection, id: Uuid) -> Result<Option<PortalDetail>, AppError> {
    match provision::load_portal(conn, id).await {
        Ok(portal) => Ok((portal.is_enabled && portal.portal_type.has_users()).then_some(portal)),
        Err(AppError::NotFound) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The one live account of portal `portal_id` linked to the record a WhatsApp
/// or SMS message came from (`webportal_user.contact_ref`, from the crm pack).
/// `None` when there is none, more than one, or no such link in today's
/// metadata. A hint for whom to send a code, never a sign-in by itself.
pub async fn account_for_party(
    conn: &mut PgConnection,
    registry: &EntityMetaRegistry,
    portal_id: Uuid,
    party: (&str, Uuid),
) -> Result<Option<Uuid>, AppError> {
    let linked = registry
        .get("webportal_user")
        .is_some_and(|meta| meta.attrs.iter().any(|a| a.logicalname == "contact_ref"));
    if party.0 != "contact" || !linked {
        return Ok(None);
    }
    let found: Vec<Uuid> = sqlx::query_scalar(
        "SELECT u.id FROM webportal_user u \
           JOIN webportal_credential c ON c.webportal_user_id = u.id \
          WHERE u.webportal_ref = $1 AND u.contact_ref = $2 \
            AND u.is_active IS NOT FALSE AND u.status = 'active' \
          LIMIT 2",
    )
    .bind(portal_id)
    .bind(party.1)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(match found.as_slice() {
        [one] => Some(*one),
        _ => None,
    })
}

/// Whether `user_id` may sign in to a chat with a code sent on the channel:
/// a live, active account of a live portal, with no two-step sign-in of its
/// own and on a portal that does not require one.
pub async fn code_sign_in_allowed(
    conn: &mut PgConnection,
    portal_id: Uuid,
    user_id: Uuid,
) -> Result<bool, AppError> {
    let Some(portal) = live_portal(&mut *conn, portal_id).await? else {
        return Ok(false);
    };
    if portal.mfa_policy == crate::provision::MfaPolicy::Required {
        return Ok(false);
    }
    let allowed: Option<bool> = sqlx::query_scalar(
        "SELECT NOT COALESCE(c.mfa_enabled, FALSE) FROM webportal_user u \
           JOIN webportal_credential c ON c.webportal_user_id = u.id \
          WHERE u.id = $1 AND u.webportal_ref = $2 \
            AND u.is_active IS NOT FALSE AND u.status = 'active'",
    )
    .bind(user_id)
    .bind(portal_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(allowed == Some(true))
}

/// Opens a sign-in for `user_id` after a right code: a refresh family of its
/// own that ends after [`CHAT_SIGN_IN_SECS`]. Its token is never handed to
/// anyone; the family only lets [`signed_in`] admit the chat, and a sign-out
/// of every session, a password change or a disabled account ends it as any
/// other. `None` when the account may not sign in this way.
pub async fn open_chat_sign_in(
    conn: &mut PgConnection,
    ring: &PepperRing,
    portal_id: Uuid,
    user_id: Uuid,
) -> Result<Option<SignIn>, AppError> {
    if !code_sign_in_allowed(&mut *conn, portal_id, user_id).await? {
        return Ok(None);
    }
    let until = Utc::now() + Duration::seconds(CHAT_SIGN_IN_SECS);
    let issued = crate::refresh::issue_family_until(conn, ring, portal_id, user_id, until).await?;
    let auth_epoch: i32 = sqlx::query_scalar(
        "SELECT auth_epoch FROM webportal_credential WHERE webportal_user_id = $1",
    )
    .bind(user_id)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(Some(SignIn {
        webportal_id: portal_id,
        webportal_user_id: user_id,
        auth_epoch,
        family_id: issued.family_id,
    }))
}

/// Ends a sign-in [`open_chat_sign_in`] opened.
pub async fn close_chat_sign_in(conn: &mut PgConnection, family_id: Uuid) -> Result<(), AppError> {
    crate::refresh::revoke_family(conn, family_id).await
}

/// Whether `id` names a portal a bot can act on.
pub async fn portal_usable(conn: &mut PgConnection, id: Uuid) -> Result<bool, AppError> {
    Ok(live_portal(conn, id).await?.is_some())
}

/// The account behind `sign_in`, when its sign-in still admits it to records:
/// the same checks as the portal's own record routes (live account, epoch and
/// refresh family, MFA enrolment, current consent). `None` otherwise.
pub async fn signed_in(
    conn: &mut PgConnection,
    sign_in: &SignIn,
) -> Result<Option<BotCaller>, AppError> {
    let Some(portal) = live_portal(&mut *conn, sign_in.webportal_id).await? else {
        return Ok(None);
    };
    let principal = match auth::resolve_principal(
        &mut *conn,
        &portal,
        sign_in.webportal_user_id,
        sign_in.auth_epoch,
        sign_in.family_id,
    )
    .await
    {
        Ok(Some(principal)) if !principal.mfa_enrollment_required => principal,
        Ok(_) | Err(AppError::NotFound) => return Ok(None),
        Err(e) => return Err(e),
    };
    let policy = policy::load(&mut *conn, portal.id).await?;
    if !signup::has_current_consent(&mut *conn, &policy, principal.user_id).await? {
        return Ok(None);
    }
    Ok(Some(BotCaller {
        portal,
        principal,
        signed_in: true,
    }))
}

/// A visitor of portal `id`: the portal's visitor role and no account. `None`
/// when the portal has no such role, or admits only listed addresses (a chat
/// message may come from anywhere).
pub async fn visitor(conn: &mut PgConnection, id: Uuid) -> Result<Option<BotCaller>, AppError> {
    let Some(portal) = live_portal(&mut *conn, id).await? else {
        return Ok(None);
    };
    if !policy::load(&mut *conn, portal.id)
        .await?
        .allowed_cidrs
        .is_empty()
    {
        return Ok(None);
    }
    let role: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM webportal_role WHERE webportal_id = $1 AND is_visitor")
            .bind(portal.id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(AppError::internal)?;
    Ok(role.map(|role_id| BotCaller {
        principal: PortalPrincipal {
            webportal_id: portal.id,
            // No account has the nil id, so nothing bound to the caller matches.
            user_id: Uuid::nil(),
            family_id: Uuid::nil(),
            mfa_enabled: false,
            mfa_enrollment_required: false,
            role_id: Some(role_id),
        },
        portal,
        signed_in: false,
    }))
}

/// The caller's plan for `entity`, or `None` when their role grants nothing
/// there. Special-category fields (health, religion and the like) are removed:
/// the portal may show them to their owner, a model never reads or writes them.
pub async fn plan(
    conn: &mut PgConnection,
    registry: &Arc<EntityMetaRegistry>,
    caller: &BotCaller,
    entity: &str,
    write: bool,
) -> Result<Option<AccessPlan>, AppError> {
    let plan = crate::context::access_plan(
        conn,
        registry,
        &caller.portal,
        &caller.principal,
        entity,
        write,
        None,
    )
    .await?;
    Ok(plan.map(|mut plan| {
        if let Some(meta) = registry.get(entity) {
            for attr in meta
                .attrs
                .iter()
                .filter(|a| a.data_classification == DataClassification::SensitiveSpecialCategory)
            {
                plan.readable.remove(&attr.logicalname);
                plan.writable.remove(&attr.logicalname);
                plan.filterable.remove(&attr.logicalname);
            }
        }
        if !caller.signed_in {
            // There is no account to stamp on a new record.
            plan.portal_user_field = None;
            plan.portal_user_label = VISITOR_LABEL.to_owned();
        }
        plan
    }))
}

/// The entities the caller's role has a grant on, by name.
pub async fn entities(
    conn: &mut PgConnection,
    caller: &BotCaller,
) -> Result<Vec<String>, AppError> {
    match caller.principal.role_id {
        Some(role_id) => crate::roles::granted_entities(conn, caller.portal.id, role_id).await,
        None => Ok(Vec::new()),
    }
}
