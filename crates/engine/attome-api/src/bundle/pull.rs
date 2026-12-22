//! Pull-by-reference: fetch a signed `attome-bundle/v1` artifact named by
//! `deployment.bundle_ref`, Ed25519-verify it against
//! `deployment.bundle_signing_public_key`, and hand it to the same plan/apply
//! path every other change takes: the difference planned as a changeset.
//! [`sync`] is called from two places: the first start of a deployment (never
//! a restart once a configuration was planned here), and the admin route
//! `POST /api/v1/admin/metadata/sync`.
//!
//! **The signed artifact.** `{ "bundle": <canonical bundle JSON>, "signature":
//! "<base64 Ed25519 over the canonical bundle bytes>" }`. The signature is
//! verified over this binary's own re-canonicalization of the parsed
//! `bundle` field (`canonical::canonical_json`), not over the artifact's raw
//! bytes as transmitted — so whitespace/key-order in the artifact file never
//! matters, only the bundle's actual content does, matching what
//! the signer computed before signing. An unparseable
//! bundle, a bundle declaring the wrong `format`, or a signature that does
//! not verify is refused before any plan is computed — this module never
//! plans an unverified one.
//!
//! **Never apply an unverified bundle.** [`fetch_and_verify`] is the only
//! function in this file that reads network/filesystem bytes; every other
//! caller only ever sees a [`Bundle`] that has already verified.

use std::time::Duration;

use attome_core::EngineState;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use base64::Engine as _;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use super::canonical::canonical_json;
use super::model::{BUNDLE_FORMAT, Bundle, check_format};
use crate::changeset::apply_routes::{ApplyChangesetsBody, do_apply, gated_apply};
use crate::changeset::from_state::PROMOTION_SCOPE;
use crate::changeset::ledger::{ApplyPhase, ApplySource};
use crate::changeset::plan::{self, PlanContext};
use crate::changeset::promotion::{guard_local_changes, plan_configuration};

/// Bounded like every other outbound network call this platform makes
/// (guidelines §10) — an unreachable/slow `https://` reference must not hang
/// boot or an admin request indefinitely.
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);

/// The wire shape `deployment.bundle_ref` must point to.
#[derive(Deserialize)]
struct SignedArtifact {
    bundle: serde_json::Value,
    signature: String,
}

/// Fetches and Ed25519-verifies the bundle named by `deployment.bundle_ref`.
/// `Ok(None)` when neither config field is set (config loading already
/// refuses one without the other — `AppConfig::validate` — so in practice
/// this is "both set" or "neither"). `Err(AppError::Validation)` for every
/// failure short of success: unreachable reference, malformed artifact,
/// wrong bundle format, or a signature that does not verify — the exact
/// reason is in the message, but this function never distinguishes "refused"
/// from "unreachable" in its return *type*, because both mean the same thing
/// to every caller: do not apply anything.
pub async fn fetch_and_verify(state: &EngineState) -> Result<Option<Bundle>, AppError> {
    let cfg = &state.base.config.deployment;
    let (Some(bundle_ref), Some(public_key_b64)) = (
        cfg.bundle_ref.as_deref(),
        cfg.bundle_signing_public_key.as_deref(),
    ) else {
        return Ok(None);
    };

    let raw = fetch_bytes(bundle_ref).await?;
    let artifact: SignedArtifact = serde_json::from_slice(&raw).map_err(|e| {
        AppError::Validation(format!(
            "deployment.bundle_ref {bundle_ref:?}: not a signed bundle artifact \
             ({{\"bundle\", \"signature\"}} JSON): {e}"
        ))
    })?;

    let mut bundle: Bundle = serde_json::from_value(artifact.bundle).map_err(|e| {
        AppError::Validation(format!(
            "deployment.bundle_ref {bundle_ref:?}: \"bundle\" does not parse as \
             {BUNDLE_FORMAT}: {e}"
        ))
    })?;
    check_format(&bundle.format).map_err(|e| AppError::Validation(e.to_string()))?;
    bundle.normalize();

    let canonical = canonical_json(&bundle);
    verify_ed25519(public_key_b64, &canonical, &artifact.signature).map_err(|reason| {
        AppError::Validation(format!(
            "deployment.bundle_ref {bundle_ref:?}: signature does not verify against \
             deployment.bundle_signing_public_key ({reason}) — refusing to apply an \
             unverified bundle"
        ))
    })?;

    Ok(Some(bundle))
}

/// `https://` fetches over the network (bounded timeout); anything else is
/// read as a local file path via `tokio::fs` — the two forms
/// `deployment.bundle_ref`'s doc comment promises. Plain `http://` is
/// refused: a bundle artifact is verified by signature, not transport, but
/// accepting `http://` here would invite an operator to point a production
/// deployment at an unencrypted endpoint by habit.
/// The largest package [`fetch_package`] reads.
const MAX_PACKAGE_BYTES: usize = 32 * 1024 * 1024;

/// T8-T3: a package pulled from `url` for an upgrade: `https://` on a public
/// host (an administrator's input, so no private address), at most
/// [`MAX_PACKAGE_BYTES`], read as JSON.
pub(crate) async fn fetch_package(url: &str) -> Result<serde_json::Value, AppError> {
    if !url.starts_with("https://") {
        return Err(AppError::Validation("a package url is https://".to_owned()));
    }
    let purpose = attome_outbound::http::Purpose::public("package-pull");
    let client = attome_outbound::http::client(purpose, |b| b.timeout(FETCH_TIMEOUT))
        .map_err(|e| AppError::internal(format!("building the package http client: {e}")))?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| AppError::Validation(format!("fetching the package: {e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::Validation(format!(
            "fetching the package: HTTP {}",
            resp.status()
        )));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::Validation(format!("reading the package: {e}")))?;
    if bytes.len() > MAX_PACKAGE_BYTES {
        return Err(AppError::Validation(format!(
            "the package is over {} MB",
            MAX_PACKAGE_BYTES / (1024 * 1024)
        )));
    }
    serde_json::from_slice(&bytes)
        .map_err(|e| AppError::Validation(format!("the package does not read: {e}")))
}

async fn fetch_bytes(bundle_ref: &str) -> Result<Vec<u8>, AppError> {
    if let Some(scheme_rest) = bundle_ref.strip_prefix("http://") {
        let _ = scheme_rest;
        return Err(AppError::Validation(format!(
            "deployment.bundle_ref {bundle_ref:?}: only https:// or a local file path is \
             accepted, not plain http://"
        )));
    }
    if bundle_ref.starts_with("https://") {
        // Q21-T1: `deployment.bundle_ref` is the operator's, so its host may
        // be private (an artifact store on their network).
        let purpose =
            attome_outbound::http::Purpose::public("bundle-pull").with_private_urls([bundle_ref]);
        let client = attome_outbound::http::client(purpose, |b| b.timeout(FETCH_TIMEOUT))
            .map_err(|e| AppError::internal(format!("building the bundle_ref http client: {e}")))?;
        let resp = client
            .get(bundle_ref)
            .send()
            .await
            .map_err(|e| AppError::Validation(format!("fetching {bundle_ref:?}: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Validation(format!(
                "fetching {bundle_ref:?}: HTTP {}",
                resp.status()
            )));
        }
        return resp.bytes().await.map(|b| b.to_vec()).map_err(|e| {
            AppError::Validation(format!("reading response from {bundle_ref:?}: {e}"))
        });
    }
    tokio::fs::read(bundle_ref)
        .await
        .map_err(|e| AppError::Validation(format!("reading {bundle_ref:?}: {e}")))
}

/// Decodes both base64 values and verifies `signature_b64` over `payload`
/// with `public_key_b64` — same crate, same base64 engine, same key/
/// signature byte widths `attome-modules::verifier` uses, so a bundle signed
/// with the platform's ordinary Ed25519 tooling verifies here unchanged. The
/// error string never repeats the input bytes.
fn verify_ed25519(
    public_key_b64: &str,
    payload: &[u8],
    signature_b64: &str,
) -> Result<(), &'static str> {
    let key_bytes: [u8; 32] = base64::engine::general_purpose::STANDARD
        .decode(public_key_b64)
        .map_err(|_| "bundle_signing_public_key is not valid base64")?
        .try_into()
        .map_err(|_| "bundle_signing_public_key is not 32 bytes")?;
    let key = VerifyingKey::from_bytes(&key_bytes)
        .map_err(|_| "bundle_signing_public_key is not a valid Ed25519 key")?;

    let sig_bytes: [u8; 64] = base64::engine::general_purpose::STANDARD
        .decode(signature_b64)
        .map_err(|_| "signature is not valid base64")?
        .try_into()
        .map_err(|_| "signature is not 64 bytes")?;

    key.verify(payload, &Signature::from_bytes(&sig_bytes))
        .map_err(|_| "signature mismatch")
}

// ── Sync: fetch, verify, plan, apply ───────────────────────────────────────

/// What one [`sync`] call did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SyncStatus {
    /// Neither `deployment.bundle_ref` nor `bundle_signing_public_key` is set.
    NotConfigured,
    /// The deployment already has the pulled configuration.
    NoChange,
    /// Planned and left for an administrator: something is blocked, or this
    /// is a production deployment, where a change needs its backup first.
    Planned,
    /// Queued.
    Queued,
    /// Applying needs a second administrator's approval first.
    ApprovalPending,
}

/// The result of one [`sync`] call.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct SyncOutcome {
    pub status: SyncStatus,
    /// The planned changeset, when there is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changeset: Option<String>,
    /// Its ledger rows, to apply with
    /// `POST /api/v1/admin/metadata/changesets/apply`.
    pub apply_ids: Vec<Uuid>,
    /// What blocks it.
    pub blocked: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval_request_id: Option<Uuid>,
}

impl SyncOutcome {
    fn nothing(status: SyncStatus) -> Self {
        Self {
            status,
            changeset: None,
            apply_ids: Vec::new(),
            blocked: Vec::new(),
            approval_request_id: None,
        }
    }
}

/// Fetches, verifies and plans the configuration `deployment.bundle_ref`
/// names, and applies it on a deployment that is not production. `ctx` is the
/// administrator who asked; none at first start. It never removes anything,
/// and never undoes a change made here nobody pulled.
pub async fn sync(
    state: &EngineState,
    ctx: Option<&SecurityContext>,
) -> Result<SyncOutcome, AppError> {
    let Some(wanted) = fetch_and_verify(state).await? else {
        return Ok(SyncOutcome::nothing(SyncStatus::NotConfigured));
    };
    let plan_ctx = PlanContext {
        source: if ctx.is_some() {
            ApplySource::Admin
        } else {
            ApplySource::Boot
        },
        requested_by: ctx.map(|c| c.user_id),
        trusted: false,
        accept_clashes: false,
    };
    let (found, _) = plan_configuration(
        state,
        &wanted,
        false,
        PROMOTION_SCOPE,
        Some("Configuration from this deployment's source"),
        plan_ctx,
    )
    .await?;
    let Some((document, mut planned)) = found else {
        return Ok(SyncOutcome::nothing(SyncStatus::NoChange));
    };
    // Reference records are planned every time; unchanged ones are no work.
    if planned.plan.is_idle() {
        return Ok(SyncOutcome::nothing(SyncStatus::NoChange));
    }
    guard_local_changes(state, &document, &mut planned).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    plan::persist(&mut tx, &mut planned, plan_ctx).await?;
    attome_db::tx::commit(tx).await?;

    let blocked: Vec<String> = planned
        .plan
        .blocked_reasons()
        .into_iter()
        .map(|(what, reason)| format!("{what}: {reason}"))
        .collect();
    let mut outcome = SyncOutcome {
        status: SyncStatus::Planned,
        changeset: planned
            .plan
            .changesets
            .first()
            .map(|c| c.changeset_ref.clone()),
        apply_ids: planned.plan.apply_ids.clone(),
        blocked,
        approval_request_id: None,
    };
    let production = state.base.config.app.deployment_profile == "production";
    if production || !planned.plan.applicable {
        tracing::warn!(
            changeset = outcome.changeset,
            blocked = outcome.blocked.len(),
            production,
            "the pulled configuration is planned and waits for an administrator"
        );
        return Ok(outcome);
    }
    let body = ApplyChangesetsBody {
        apply_ids: planned.plan.apply_ids,
        phase: ApplyPhase::Expand,
        backup_ref: None,
    };
    let accepted = match ctx {
        Some(ctx) => gated_apply(state, ctx, body).await?,
        None => do_apply(state, &body, None).await?,
    };
    outcome.status = if accepted.approval_pending {
        SyncStatus::ApprovalPending
    } else {
        SyncStatus::Queued
    };
    outcome.approval_request_id = accepted.approval_request_id;
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn keypair() -> (SigningKey, VerifyingKey) {
        let signing_key = SigningKey::from_bytes(&[11u8; 32]);
        let verifying_key = signing_key.verifying_key();
        (signing_key, verifying_key)
    }

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn verify_ed25519_accepts_a_valid_signature_and_rejects_a_tampered_payload() {
        let (signing_key, verifying_key) = keypair();
        let payload = b"canonical bundle bytes";
        let signature = signing_key.sign(payload);
        let key_b64 = b64(verifying_key.as_bytes());
        let sig_b64 = b64(&signature.to_bytes());

        assert!(verify_ed25519(&key_b64, payload, &sig_b64).is_ok());
        assert!(verify_ed25519(&key_b64, b"different bytes", &sig_b64).is_err());

        let (_, wrong_key) = {
            let other = SigningKey::from_bytes(&[22u8; 32]);
            let vk = other.verifying_key();
            (other, vk)
        };
        let wrong_key_b64 = b64(wrong_key.as_bytes());
        assert!(verify_ed25519(&wrong_key_b64, payload, &sig_b64).is_err());
    }

    #[test]
    fn verify_ed25519_rejects_malformed_base64_and_wrong_lengths() {
        assert!(verify_ed25519("not base64 !!!", b"x", "AA==").is_err());
        assert!(verify_ed25519(&b64(b"too-short"), b"x", "AA==").is_err());
        let (_, verifying_key) = keypair();
        let key_b64 = b64(verifying_key.as_bytes());
        assert!(verify_ed25519(&key_b64, b"x", "not base64 !!!").is_err());
        assert!(verify_ed25519(&key_b64, b"x", &b64(b"too-short")).is_err());
    }
}
