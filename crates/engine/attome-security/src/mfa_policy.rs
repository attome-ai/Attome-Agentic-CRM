//! A person's effective second-factor policy (roadmap Q5-T2), compiled from
//! the `role_auth_policy` rows of their roles: the strictest mode wins, only
//! factors every role allows remain, the shortest grace and remember-device
//! periods apply, and one role asking for phishing-resistant factors is
//! enough. An administrator needs a strong second factor, now, unless the
//! sign-in policy of every role that makes them one says `off` or `optional`
//! ([`admin_follows_roles`]); one who has a factor is asked for it either way.

use std::collections::BTreeSet;

use attome_db::DbPool;
use attome_types::AppError;
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MfaMode {
    Off,
    Optional,
    Required,
}

impl MfaMode {
    fn parse(s: &str) -> Option<Self> {
        match s {
            "off" => Some(Self::Off),
            "optional" => Some(Self::Optional),
            "required" => Some(Self::Required),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FactorKind {
    Passkey,
    Push,
    Totp,
    Recovery,
    Email,
    Sms,
    WhatsApp,
}

impl FactorKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "passkey" => Some(Self::Passkey),
            "push" => Some(Self::Push),
            "totp" => Some(Self::Totp),
            "recovery" => Some(Self::Recovery),
            "email" => Some(Self::Email),
            "sms" => Some(Self::Sms),
            "whatsapp" => Some(Self::WhatsApp),
            _ => None,
        }
    }

    /// Codes sent over a channel an attacker can intercept or redirect.
    pub fn is_weak(self) -> bool {
        matches!(self, Self::Email | Self::Sms | Self::WhatsApp)
    }
}

/// One role's stored policy.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct RolePolicyRow {
    pub mfa_mode: String,
    pub mfa_factors: Vec<String>,
    pub mfa_grace_days: i32,
    pub remember_device_days: i32,
    pub phishing_resistant_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EffectiveMfaPolicy {
    pub mode: MfaMode,
    pub factors: BTreeSet<FactorKind>,
    pub grace_days: i32,
    pub remember_device_days: i32,
    pub phishing_resistant_only: bool,
}

/// The factors a deployment allows when no role narrows them.
fn all_factors() -> BTreeSet<FactorKind> {
    [
        FactorKind::Passkey,
        FactorKind::Push,
        FactorKind::Totp,
        FactorKind::Recovery,
    ]
    .into_iter()
    .collect()
}

/// Compiles one policy; `deployment_floor` (`off`, `optional`, `required`)
/// is what a role set to `inherit` means. `admin_follows_roles` is
/// [`admin_follows_roles`]'s answer for an administrator.
pub fn compile(
    role_policies: &[RolePolicyRow],
    is_admin: bool,
    admin_follows_roles: bool,
    deployment_floor: &str,
) -> EffectiveMfaPolicy {
    if is_admin {
        let mode = if admin_follows_roles {
            let floor = MfaMode::parse(deployment_floor).unwrap_or(MfaMode::Optional);
            role_policies
                .iter()
                .map(|r| MfaMode::parse(&r.mfa_mode).unwrap_or(floor))
                .fold(MfaMode::Optional, MfaMode::max)
        } else {
            MfaMode::Required
        };
        return EffectiveMfaPolicy {
            mode,
            factors: [FactorKind::Passkey, FactorKind::Totp, FactorKind::Recovery]
                .into_iter()
                .collect(),
            grace_days: 0,
            remember_device_days: 0,
            phishing_resistant_only: role_policies.iter().any(|r| r.phishing_resistant_only),
        };
    }
    let floor = MfaMode::parse(deployment_floor).unwrap_or(MfaMode::Optional);
    let mut mode = if role_policies.is_empty() {
        floor
    } else {
        MfaMode::Off
    };
    let mut factors: Option<BTreeSet<FactorKind>> = None;
    let mut grace_days: Option<i32> = None;
    let mut remember: Option<i32> = None;
    let mut phishing_resistant_only = false;
    for row in role_policies {
        let role_mode = MfaMode::parse(&row.mfa_mode).unwrap_or(floor);
        mode = mode.max(role_mode);
        let allowed: BTreeSet<FactorKind> = row
            .mfa_factors
            .iter()
            .filter_map(|f| FactorKind::parse(f))
            .collect();
        factors = Some(match factors {
            None => allowed,
            Some(so_far) => so_far.intersection(&allowed).copied().collect(),
        });
        grace_days = Some(grace_days.map_or(row.mfa_grace_days, |g| g.min(row.mfa_grace_days)));
        remember = Some(remember.map_or(row.remember_device_days, |d| {
            d.min(row.remember_device_days)
        }));
        phishing_resistant_only |= row.phishing_resistant_only;
    }
    let mut factors = factors.unwrap_or_else(all_factors);
    if phishing_resistant_only {
        factors.retain(|f| *f == FactorKind::Passkey || *f == FactorKind::Recovery);
    }
    EffectiveMfaPolicy {
        mode,
        factors,
        grace_days: grace_days.unwrap_or(7).max(0),
        remember_device_days: remember.unwrap_or(30).max(0),
        phishing_resistant_only,
    }
}

/// The policy rows of every role `user_id` holds, directly or through a
/// team; a role with no row contributes nothing.
pub async fn load_role_policies(
    db: &DbPool,
    user_id: Uuid,
) -> Result<Vec<RolePolicyRow>, AppError> {
    sqlx::query_as(
        "SELECT p.mfa_mode, p.mfa_factors, p.mfa_grace_days, p.remember_device_days, \
                p.phishing_resistant_only \
           FROM role_auth_policy p \
          WHERE p.role_ref IN ( \
                SELECT ur.role_ref FROM user_account_mm_role ur \
                 WHERE ur.user_ref = $1 AND NOT ur.is_deleted \
                UNION \
                SELECT rt.role_ref FROM user_account_mm_team ut \
                  JOIN role_mm_team rt ON rt.team_ref = ut.team_ref AND NOT rt.is_deleted \
                 WHERE ut.user_ref = $1 AND NOT ut.is_deleted)",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

/// Whether an administrator's second factor follows their roles: they hold
/// `system.admin` through roles alone, never directly, and the sign-in policy
/// of each such role says `off` or `optional`. A role with no stored policy,
/// or one set to inherit, keeps the factor required.
pub async fn admin_follows_roles(db: &DbPool, user_id: Uuid) -> Result<bool, AppError> {
    sqlx::query_scalar(
        "SELECT NOT EXISTS ( \
             SELECT 1 FROM user_account_mm_privilege up \
               JOIN privilege p ON p.id = up.privilege_ref AND p.is_active \
              WHERE up.user_ref = $1 AND up.is_active AND p.key = $2) \
            AND NOT EXISTS ( \
             SELECT 1 FROM role_mm_privilege rp \
               JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active \
               LEFT JOIN role_auth_policy ap ON ap.role_ref = rp.role_ref \
              WHERE NOT rp.is_deleted AND p.key = $2 \
                AND COALESCE(ap.mfa_mode, 'inherit') NOT IN ('off', 'optional') \
                AND rp.role_ref IN ( \
                    SELECT ur.role_ref FROM user_account_mm_role ur \
                     WHERE ur.user_ref = $1 AND NOT ur.is_deleted \
                    UNION \
                    SELECT rt.role_ref FROM user_account_mm_team ut \
                      JOIN role_mm_team rt ON rt.team_ref = ut.team_ref AND NOT rt.is_deleted \
                     WHERE ut.user_ref = $1 AND NOT ut.is_deleted))",
    )
    .bind(user_id)
    .bind(attome_server::security::ADMIN_PRIVILEGE_KEY)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)
}

/// Q5-T2: `user_id`'s effective policy, for a sign-in to
/// apply (Q5-T3). Not cached on the request's `SecurityContext`: sign-in
/// runs before any context exists, and an authenticated request never needs
/// it, so a cache would only add an invalidation path to keep right.
pub async fn effective_for(
    db: &DbPool,
    user_id: Uuid,
    is_admin: bool,
    deployment_floor: &str,
) -> Result<EffectiveMfaPolicy, AppError> {
    let rows = load_role_policies(db, user_id).await?;
    let follows = is_admin && admin_follows_roles(db, user_id).await?;
    Ok(compile(&rows, is_admin, follows, deployment_floor))
}

/// How long one postponement of enrolment lasts (never past the grace
/// period's end).
pub const POSTPONE_HOURS: i64 = 24;

/// Q5-T3: the second-factor requirement a sign-in applies to `user_id`: their
/// roles' effective policy, `deployment_floor` (`auth.mfa_policy`) standing
/// for a role set to inherit. When a factor is required and the person has
/// none, the grace clock starts the first time (`user_mfa_grace`) and runs
/// for the policy's grace days; until then they may postpone enrolling.
pub async fn requirement_for(
    db: &DbPool,
    user_id: Uuid,
    deployment_floor: &str,
) -> Result<attome_auth::accounts::UserMfaRequirement, AppError> {
    use attome_auth::accounts::UserMfaRequirement;
    let is_admin = crate::delegation::holds_system_admin(db, user_id).await?;
    let policy = effective_for(db, user_id, is_admin, deployment_floor).await?;
    match policy.mode {
        MfaMode::Off => Ok(UserMfaRequirement::default()),
        MfaMode::Optional => Ok(UserMfaRequirement {
            optional: true,
            remember_device_days: policy.remember_device_days,
            email_code: allows_email_code(&policy, is_admin),
            ..UserMfaRequirement::default()
        }),
        MfaMode::Required => {
            let mut requirement = UserMfaRequirement {
                required: true,
                remember_device_days: policy.remember_device_days,
                email_code: allows_email_code(&policy, is_admin),
                ..UserMfaRequirement::default()
            };
            if attome_auth::mfa::is_enrolled(db, user_id).await? {
                return Ok(requirement);
            }
            let (since, postponed): (
                chrono::DateTime<chrono::Utc>,
                Option<chrono::DateTime<chrono::Utc>>,
            ) = sqlx::query_as(
                "INSERT INTO user_mfa_grace (user_ref, required_since) VALUES ($1, now()) \
                 ON CONFLICT (user_ref) DO UPDATE SET user_ref = EXCLUDED.user_ref \
                 RETURNING required_since, postpone_until",
            )
            .bind(user_id)
            .fetch_one(db)
            .await
            .map_err(AppError::internal)?;
            let grace_until = since + chrono::Duration::days(i64::from(policy.grace_days));
            requirement.grace_until = Some(grace_until);
            requirement.postponed_until = postponed.map(|p| p.min(grace_until));
            Ok(requirement)
        }
    }
}

/// Q5-T5: whether an emailed code may be the second factor: the roles'
/// factors include it, and never for an administrator (whose factors
/// exclude every weak one already, Q5-T2). Pure.
pub fn allows_email_code(policy: &EffectiveMfaPolicy, is_admin: bool) -> bool {
    !is_admin && policy.factors.contains(&FactorKind::Email)
}

/// Q5-T3: puts `user_id`'s enrolment off for [`POSTPONE_HOURS`], never past
/// the grace period. `None` when no factor is required of them, or the grace
/// period is over.
pub async fn postpone_enrolment(
    db: &DbPool,
    user_id: Uuid,
    deployment_floor: &str,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<Option<chrono::DateTime<chrono::Utc>>, AppError> {
    let requirement = requirement_for(db, user_id, deployment_floor).await?;
    let Some(grace_until) = requirement
        .grace_until
        .filter(|_| requirement.in_grace(now))
    else {
        return Ok(None);
    };
    let until = (now + chrono::Duration::hours(POSTPONE_HOURS)).min(grace_until);
    sqlx::query("UPDATE user_mfa_grace SET postpone_until = $2 WHERE user_ref = $1")
        .bind(user_id)
        .bind(until)
        .execute(db)
        .await
        .map_err(AppError::internal)?;
    Ok(Some(until))
}

/// Q5-T3: the per-role policy as a sign-in's policy source.
#[derive(Debug, Clone, Copy)]
pub struct RoleMfaPolicySource<'a> {
    pub db: &'a DbPool,
    /// `auth.mfa_policy`: what a role set to inherit means.
    pub deployment_floor: &'a str,
}

impl attome_auth::accounts::MfaPolicySource for RoleMfaPolicySource<'_> {
    fn policy_for(
        &self,
        user_id: Uuid,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<
                    Output = Result<attome_auth::accounts::UserMfaRequirement, AppError>,
                > + Send
                + '_,
        >,
    > {
        Box::pin(requirement_for(self.db, user_id, self.deployment_floor))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(mode: &str, factors: &[&str], grace: i32) -> RolePolicyRow {
        RolePolicyRow {
            mfa_mode: mode.into(),
            mfa_factors: factors.iter().map(|f| (*f).to_owned()).collect(),
            mfa_grace_days: grace,
            remember_device_days: 30,
            phishing_resistant_only: false,
        }
    }

    #[test]
    fn strictest_role_wins() {
        let p = compile(
            &[
                row("optional", &["passkey", "totp", "sms"], 7),
                row("required", &["passkey", "totp"], 3),
            ],
            false,
            false,
            "off",
        );
        assert_eq!(p.mode, MfaMode::Required);
        assert_eq!(
            p.factors,
            [FactorKind::Passkey, FactorKind::Totp]
                .into_iter()
                .collect()
        );
        assert_eq!(p.grace_days, 3);
    }

    #[test]
    fn admin_always_required_without_weak_factors() {
        let p = compile(&[row("off", &["sms", "email"], 30)], true, false, "off");
        assert_eq!(p.mode, MfaMode::Required);
        assert!(p.factors.iter().all(|f| !f.is_weak()));
        assert_eq!(p.grace_days, 0);
        assert_eq!(p.remember_device_days, 0);
    }

    #[test]
    fn admin_follows_the_role_policy_once_every_admin_role_relaxes_it() {
        // "Off" still asks an administrator who has a factor.
        for mode in ["off", "optional"] {
            let p = compile(&[row(mode, &["sms", "totp"], 30)], true, true, "off");
            assert_eq!(p.mode, MfaMode::Optional);
            assert!(p.factors.iter().all(|f| !f.is_weak()));
            assert_eq!(p.remember_device_days, 0);
        }
        // Any other role of theirs may still require one.
        let rows = [row("optional", &["totp"], 7), row("required", &["totp"], 7)];
        assert_eq!(compile(&rows, true, true, "off").mode, MfaMode::Required);
        let rows = [row("optional", &["totp"], 7), row("inherit", &["totp"], 7)];
        assert_eq!(
            compile(&rows, true, true, "required").mode,
            MfaMode::Required
        );
    }

    #[test]
    fn inherit_uses_deployment_floor() {
        let p = compile(&[row("inherit", &["totp"], 7)], false, false, "required");
        assert_eq!(p.mode, MfaMode::Required);
        let none = compile(&[], false, false, "optional");
        assert_eq!(none.mode, MfaMode::Optional);
        let mut strict = row("optional", &["passkey", "totp", "recovery"], 7);
        strict.phishing_resistant_only = true;
        let p = compile(&[strict], false, false, "off");
        assert!(!p.factors.contains(&FactorKind::Totp));
    }
}
