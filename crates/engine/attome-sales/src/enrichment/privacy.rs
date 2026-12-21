//! D24-T10: the privacy gates on enrichment.
//!
//! - **Contact data is off by default.** The deployment setting
//!   [`CONTACT_DATA_SETTING`] (`{"enabled": false}`) decides whether any
//!   provider of people's data (a contact provider) may run. Switching it on
//!   names the record of processing (R5, the privacy pack's
//!   `processing_activity`) that covers it; [`check_contact_data`] refuses
//!   the setting unless that record is live and states its lawful basis.
//! - **Who may run one.** A contact provider runs only for a person holding
//!   [`CONTACT_RUN_PRIVILEGE`] (sales pack changeset 0037).
//! - **The free sources** (the commercial register, the National Address,
//!   the company's website) are on by default; [`FREE_SOURCES_SETTING`]
//!   switches them off.
//!
//! The contact providers ([`CONTACT_PROVIDERS`]) are D24-T6's people
//! provider and the email and phone verifiers: each sends a person's email
//! or number to the provider, so each runs only under these gates, and a
//! run queued before contact data was switched off does not start.

use attome_core::EngineState;
use attome_security::SecurityContextExt;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use serde_json::Value;
use uuid::Uuid;

/// Whether contact enrichment may run, and the record of processing that
/// covers it.
pub const CONTACT_DATA_SETTING: &str = "enrichment.contact_data";
/// Whether the free sources may run.
pub const FREE_SOURCES_SETTING: &str = "enrichment.free_sources";
/// The privilege a person needs to run a contact provider.
pub const CONTACT_RUN_PRIVILEGE: &str = "enrichment.contact.run";
/// The providers that send or return data about people (D24-T6).
pub const CONTACT_PROVIDERS: &[&str] = &["apollo_people", "email_verifier", "phone_verifier"];
/// The providers that need no paid account.
pub const FREE_PROVIDERS: [&str; 3] = ["registry", "national_address", "website"];

fn resolve(state: &EngineState, key: &str) -> Option<Value> {
    let descriptor = attome_core::setting_registry().get(key)?;
    Some(state.settings.load().resolve(descriptor, None, None).0)
}

/// Whether the deployment has switched contact enrichment on.
pub fn contact_data_on(state: &EngineState) -> bool {
    resolve(state, CONTACT_DATA_SETTING)
        .and_then(|v| v.get("enabled").and_then(Value::as_bool))
        .unwrap_or(false)
}

/// Whether the free sources may run.
pub fn free_sources_on(state: &EngineState) -> bool {
    resolve(state, FREE_SOURCES_SETTING)
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

/// Why `provider` may not run for `ctx` now, if it may not. Refuses a free
/// source while the free sources are off, and a contact provider while
/// contact data is off or for a person without [`CONTACT_RUN_PRIVILEGE`].
pub fn provider_allowed(
    state: &EngineState,
    ctx: &SecurityContext,
    provider: &str,
) -> Result<(), AppError> {
    if FREE_PROVIDERS.contains(&provider) && !free_sources_on(state) {
        return Err(AppError::Validation(format!(
            "the free enrichment sources are switched off ({FREE_SOURCES_SETTING})"
        )));
    }
    if CONTACT_PROVIDERS.contains(&provider) {
        if !contact_data_on(state) {
            return Err(AppError::Validation(format!(
                "contact enrichment is switched off ({CONTACT_DATA_SETTING})"
            )));
        }
        ctx.require_key(CONTACT_RUN_PRIVILEGE)?;
    }
    Ok(())
}

/// The record of processing a [`CONTACT_DATA_SETTING`] value names, when it
/// switches contact data on. Pure.
fn named_record(value: &Value) -> Result<Option<Uuid>, AppError> {
    if value.get("enabled").and_then(Value::as_bool) != Some(true) {
        return Ok(None);
    }
    value
        .get("processing_activity")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .map(Some)
        .ok_or_else(|| {
            AppError::Validation(
                "switching contact enrichment on names its record of processing \
                 (processing_activity): the lawful basis it rests on"
                    .into(),
            )
        })
}

/// The write-time check of [`CONTACT_DATA_SETTING`]: switching contact data
/// on needs a live record of processing that states its lawful basis.
/// Switching it off always passes.
pub async fn check_contact_data(state: &EngineState, value: &Value) -> Result<(), AppError> {
    let Some(record) = named_record(value)? else {
        return Ok(());
    };
    if state.entities.load().get("processing_activity").is_none() {
        return Err(AppError::Validation(
            "contact enrichment needs a record of processing with its lawful basis; \
             install the privacy pack first"
                .into(),
        ));
    }
    let basis: Option<Option<String>> = sqlx::query_scalar(
        "SELECT lawful_basis FROM processing_activity \
          WHERE id = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(record)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    match basis {
        None => Err(AppError::Validation(format!(
            "no live record of processing {record}"
        ))),
        Some(basis) if basis.as_deref().is_none_or(|b| b.trim().is_empty()) => {
            Err(AppError::Validation(format!(
                "the record of processing {record} states no lawful basis"
            )))
        }
        Some(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn switching_contact_data_on_names_its_record() {
        assert_eq!(named_record(&json!({"enabled": false})).unwrap(), None);
        assert_eq!(named_record(&json!({})).unwrap(), None);
        assert!(named_record(&json!({"enabled": true})).is_err());
        assert!(named_record(&json!({"enabled": true, "processing_activity": "nope"})).is_err());
        let id = Uuid::now_v7();
        assert_eq!(
            named_record(&json!({"enabled": true, "processing_activity": id.to_string()})).unwrap(),
            Some(id)
        );
    }
}
