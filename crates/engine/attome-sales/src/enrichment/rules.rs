//! D24-T7: when enrichment runs on its own, from the deployment setting
//! [`RULES_SETTING`]. Its defaults are the four rules a fresh deployment
//! starts with:
//!
//! - `account_on_create` (on): a new account is asked of the registry, the
//!   National Address and its website.
//! - `lead_on_create` (on, but it runs only while `enrichment.contact_data`
//!   is): a new lead is asked of the people provider and the email verifier.
//! - `refresh_company` every 365 days and `refresh_contact` every 182 days:
//!   a record already looked up is asked again once its last lookup
//!   (`enrichment_lookup`, migration 0415) is older than that, only while it
//!   is active: an open opportunity, or an activity in the last
//!   `active_within_days` (90) days.
//!
//! A provider runs only once it is ready: its integration connection exists
//! (the website needs none), the free sources are on for a free one, and
//! contact data is on for a contact one. A record never looked up is a
//! backfill, which no rule does: a person queues it (`sales.enrich.list`)
//! and is shown the cost estimate first. Every automatic run is an
//! ordinary [`super::queue::ENRICH_RECORDS`] job within the provider's daily
//! budget, and proposes values a person accepts; it writes no record. It
//! names no person, so no Arabic name suggestion (and no AI budget) follows
//! it.

use std::collections::BTreeMap;

use attome_core::EngineState;
use attome_core::record_hooks::{
    BatchFuture, HookEvent, HookFuture, HookOutcome, HookStage, RecordHook,
};
use attome_types::AppError;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use super::{catalogue, privacy, queue};

/// The setting holding the rules.
pub const RULES_SETTING: &str = "enrichment.rules";

/// The daily job that queues the refresh runs that are due.
pub const ENRICH_REFRESH: attome_jobs::JobType = attome_jobs::JobType {
    lane: attome_jobs::registry::Lane::Batch,
    max_attempts: 1,
    max_concurrency: Some(1),
    ..attome_jobs::JobType::new("enrich_refresh", 1)
};

/// A rule run when a record is created.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct OnCreate {
    pub enabled: bool,
    pub providers: Vec<String>,
}

impl Default for OnCreate {
    fn default() -> Self {
        OnCreate {
            enabled: true,
            providers: Vec::new(),
        }
    }
}

/// A rule that asks again what was looked up `every_days` ago.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Refresh {
    pub enabled: bool,
    pub every_days: u32,
    pub providers: Vec<String>,
}

impl Default for Refresh {
    fn default() -> Self {
        Refresh {
            enabled: true,
            every_days: 365,
            providers: Vec::new(),
        }
    }
}

/// The rules.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Rules {
    pub account_on_create: OnCreate,
    pub lead_on_create: OnCreate,
    pub refresh_company: Refresh,
    pub refresh_contact: Refresh,
    pub active_within_days: u32,
}

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

const COMPANY_DEFAULT: &[&str] = &["registry", "national_address", "website"];
const PEOPLE_DEFAULT: &[&str] = &["apollo_people", "email_verifier"];

impl Default for Rules {
    fn default() -> Self {
        Rules {
            account_on_create: OnCreate {
                enabled: true,
                providers: names(COMPANY_DEFAULT),
            },
            lead_on_create: OnCreate {
                enabled: true,
                providers: names(PEOPLE_DEFAULT),
            },
            refresh_company: Refresh {
                enabled: true,
                every_days: 365,
                providers: names(COMPANY_DEFAULT),
            },
            refresh_contact: Refresh {
                enabled: true,
                every_days: 182,
                providers: names(PEOPLE_DEFAULT),
            },
            active_within_days: 90,
        }
    }
}

/// The deployment's rules; a value that does not read as rules is the
/// defaults, with a warning.
pub fn rules(state: &EngineState) -> Rules {
    let Some(descriptor) = attome_core::setting_registry().get(RULES_SETTING) else {
        return Rules::default();
    };
    let (value, _) = state.settings.load().resolve(descriptor, None, None);
    serde_json::from_value(value).unwrap_or_else(|error| {
        tracing::warn!(%error, "{RULES_SETTING} does not read as rules; the defaults apply");
        Rules::default()
    })
}

/// The providers queued for a new record of `entity`. Pure.
pub fn on_create_providers<'r>(rules: &'r Rules, entity: &str) -> &'r [String] {
    let rule = match entity {
        "account" => &rules.account_on_create,
        "lead" => &rules.lead_on_create,
        _ => return &[],
    };
    if rule.enabled { &rule.providers } else { &[] }
}

/// Each refresh rule that is on, with the entities it covers. Pure.
pub fn refresh_rules(rules: &Rules) -> Vec<(&Refresh, &'static [&'static str])> {
    let mut out: Vec<(&Refresh, &'static [&'static str])> = Vec::new();
    if rules.refresh_company.enabled {
        out.push((&rules.refresh_company, &["account"]));
    }
    if rules.refresh_contact.enabled {
        out.push((&rules.refresh_contact, &["contact", "lead"]));
    }
    out
}

/// The integration connection a provider reads its key from; `None` for
/// one that needs none. Pure.
pub fn connection_of(provider: &str) -> Option<&str> {
    match provider {
        "website" => None,
        "registry" => Some(queue::REGISTRY_CONNECTION),
        "national_address" => Some(queue::NATIONAL_ADDRESS_CONNECTION),
        other => Some(other),
    }
}

/// Whether `provider` may run on `entity` on its own now.
pub async fn ready(state: &EngineState, entity: &str, provider: &str) -> bool {
    let Some(entry) = catalogue::provider(provider) else {
        return false;
    };
    if !queue::PROVIDERS.contains(&provider) || !entry.entities.contains(&entity) {
        return false;
    }
    if privacy::FREE_PROVIDERS.contains(&provider) && !privacy::free_sources_on(state) {
        return false;
    }
    if privacy::CONTACT_PROVIDERS.contains(&provider) && !privacy::contact_data_on(state) {
        return false;
    }
    match connection_of(provider) {
        None => true,
        Some(name) => attome_integration::connection::Connection::resolve(&state.base.db, name)
            .await
            .is_ok(),
    }
}

/// Queues a run no person asked for: no requester, so nothing is charged
/// to anyone's AI budget after it.
async fn queue_automatic(
    state: &EngineState,
    entity: &str,
    ids: Vec<Uuid>,
    provider: &str,
) -> Result<(), AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_jobs::enqueue_in_tx(
        &mut tx,
        attome_core::jobs::EngineJob::Registered(attome_jobs::RegisteredJob {
            name: queue::ENRICH_RECORDS.name.to_owned(),
            version: queue::ENRICH_RECORDS.version,
            payload: json!(queue::EnrichPayload {
                entity: entity.to_owned(),
                ids,
                provider: provider.to_owned(),
                requested_by: None,
            }),
            next: None,
        }),
    )
    .await
    .map_err(AppError::internal)?;
    attome_db::tx::commit(tx).await
}

/// Queues the on-create providers that are ready for new records `ids` of
/// `entity`; the number of runs queued.
pub async fn queue_new(state: &EngineState, entity: &str, ids: &[Uuid]) -> Result<usize, AppError> {
    if ids.is_empty() {
        return Ok(0);
    }
    let rules = rules(state);
    let mut queued = 0;
    for provider in on_create_providers(&rules, entity) {
        if !ready(state, entity, provider).await {
            continue;
        }
        for chunk in ids.chunks(queue::MAX_RECORDS) {
            queue_automatic(state, entity, chunk.to_vec(), provider).await?;
            queued += 1;
        }
    }
    Ok(queued)
}

/// The after-commit hook that runs the on-create rules.
#[derive(Debug, Clone, Copy, Default)]
pub struct EnrichOnCreate;

impl RecordHook for EnrichOnCreate {
    fn name(&self) -> &str {
        "enrichment.on_create"
    }

    fn entity(&self) -> &str {
        "account"
    }

    fn watches(&self, entity: &str) -> bool {
        matches!(entity, "account" | "lead")
    }

    fn stage(&self) -> HookStage {
        HookStage::AfterCommit
    }

    fn run<'a>(&'a self, state: &'a EngineState, event: HookEvent<'a>) -> HookFuture<'a> {
        Box::pin(async move {
            if event.is_create
                && let Some(id) = event.record_id
            {
                queue_new(state, event.entity, &[id]).await?;
            }
            Ok(HookOutcome::Continue)
        })
    }

    /// A bulk create or an import: one run per provider for its new
    /// records, not one per record.
    fn run_batch<'a>(
        &'a self,
        state: &'a EngineState,
        events: &'a [HookEvent<'a>],
    ) -> BatchFuture<'a> {
        Box::pin(async move {
            let mut by_entity: BTreeMap<&str, Vec<Uuid>> = BTreeMap::new();
            for event in events.iter().filter(|e| e.is_create) {
                if let Some(id) = event.record_id {
                    by_entity.entry(event.entity).or_default().push(id);
                }
            }
            for (entity, ids) in by_entity {
                queue_new(state, entity, &ids).await?;
            }
            Ok(())
        })
    }
}

/// The SQL of the records of `entity` due for a refresh by one provider,
/// given which tables tell whether a record is active; `None` when none
/// does. Binds: `$1` entity, `$2` provider, `$3` every_days, `$4`
/// active_within_days, `$5` limit. Pure.
pub fn due_sql(
    entity: &str,
    opportunity: bool,
    contact_role: bool,
    activity: bool,
) -> Option<String> {
    let mut active: Vec<&str> = Vec::new();
    if entity == "account" && opportunity {
        active.push(ACCOUNT_HAS_OPEN_DEAL);
    }
    if entity == "contact" && opportunity && contact_role {
        active.push(CONTACT_ON_OPEN_DEAL);
    }
    if activity {
        active.push(RECENT_ACTIVITY);
    }
    if active.is_empty() {
        return None;
    }
    // Z2-T11: only the quoted table name is formatted in; the conditions
    // are constants, chosen by which tables are installed.
    let mut sql = format!(
        "SELECT l.record_id FROM enrichment_lookup l JOIN {} r ON r.id = l.record_id \
         WHERE l.entity_logicalname = $1 AND l.provider = $2 \
           AND l.looked_up_at < now() - make_interval(days => $3) \
           AND (r.is_active IS NULL OR r.is_active = true) AND (",
        attome_db::ident::quote_ident(entity),
    );
    sql.push_str(&active.join(" OR "));
    sql.push_str(") ORDER BY l.looked_up_at LIMIT $5");
    Some(sql)
}

/// An account is active while it has an open opportunity.
const ACCOUNT_HAS_OPEN_DEAL: &str = "EXISTS (SELECT 1 FROM opportunity o \
     WHERE o.account_ref = r.id AND (o.is_active IS NULL OR o.is_active = true) \
       AND COALESCE(o.stage, '') NOT IN ('closed_won', 'closed_lost'))";

/// A contact is active while it has a role on an open opportunity.
const CONTACT_ON_OPEN_DEAL: &str = "EXISTS (SELECT 1 FROM opportunity_contact_role c \
     JOIN opportunity o ON o.id = c.opportunity_ref \
     WHERE c.contact_ref = r.id AND (c.is_active IS NULL OR c.is_active = true) \
       AND (o.is_active IS NULL OR o.is_active = true) \
       AND COALESCE(o.stage, '') NOT IN ('closed_won', 'closed_lost'))";

/// Any record is active with an activity in the last `$4` days.
const RECENT_ACTIVITY: &str = "EXISTS (SELECT 1 FROM activity a \
     WHERE a.entity_name = $1 AND a.record_id = r.id::text \
       AND (a.is_active IS NULL OR a.is_active = true) \
       AND COALESCE(a.completed_at, a.created_at) > now() - make_interval(days => $4))";

async fn installed(db: &attome_db::DbPool, table: &str) -> Result<bool, AppError> {
    sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL")
        .bind(table)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)
}

/// The records of `entity` due for a refresh by `provider`, oldest lookup
/// first, at most `limit`.
pub async fn due(
    state: &EngineState,
    entity: &str,
    provider: &str,
    every_days: u32,
    active_within_days: u32,
    limit: usize,
) -> Result<Vec<Uuid>, AppError> {
    let db = &state.base.db;
    if !installed(db, entity).await? {
        return Ok(Vec::new());
    }
    let Some(sql) = due_sql(
        entity,
        installed(db, "opportunity").await?,
        installed(db, "opportunity_contact_role").await?,
        installed(db, "activity").await?,
    ) else {
        return Ok(Vec::new());
    };
    sqlx::query_scalar(&sql)
        .bind(entity)
        .bind(provider)
        .bind(i32::try_from(every_days).unwrap_or(i32::MAX))
        .bind(i32::try_from(active_within_days).unwrap_or(i32::MAX))
        .bind(i64::try_from(limit).unwrap_or(i64::MAX))
        .fetch_all(db)
        .await
        .map_err(AppError::internal)
}

/// [`ENRICH_REFRESH`]'s handler: queues, per refresh rule, entity and ready
/// provider, one run of the records that are due, within what is left of
/// the provider's budget today. The records queued.
pub async fn run_refresh(state: &EngineState) -> Result<usize, AppError> {
    let rules = rules(state);
    let mut queued = 0;
    for (rule, entities) in refresh_rules(&rules) {
        for entity in entities {
            for provider in &rule.providers {
                if !ready(state, entity, provider).await {
                    continue;
                }
                let left = queue::budget_left(state, provider).await?;
                let take = usize::try_from(left)
                    .unwrap_or(usize::MAX)
                    .min(queue::MAX_RECORDS);
                if take == 0 {
                    continue;
                }
                let ids = due(
                    state,
                    entity,
                    provider,
                    rule.every_days,
                    rules.active_within_days,
                    take,
                )
                .await?;
                if ids.is_empty() {
                    continue;
                }
                queued += ids.len();
                queue_automatic(state, entity, ids, provider).await?;
            }
        }
    }
    Ok(queued)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_defaults_are_the_four_rules() {
        let rules = Rules::default();
        assert_eq!(on_create_providers(&rules, "account").len(), 3);
        assert_eq!(
            on_create_providers(&rules, "lead"),
            &["apollo_people".to_owned(), "email_verifier".to_owned()]
        );
        assert!(on_create_providers(&rules, "contact").is_empty());
        assert_eq!(rules.refresh_company.every_days, 365);
        assert_eq!(rules.refresh_contact.every_days, 182);
        assert_eq!(rules.active_within_days, 90);
        // The lead rule's providers are contact providers: they run only
        // while contact data is on.
        for p in &rules.lead_on_create.providers {
            assert!(privacy::CONTACT_PROVIDERS.contains(&p.as_str()), "{p}");
        }
    }

    #[test]
    fn the_settings_default_reads_as_the_defaults() {
        let descriptor = attome_core::setting_registry()
            .get(RULES_SETTING)
            .expect("the setting is declared");
        let value = (descriptor.default)();
        let read: Rules = serde_json::from_value(value).expect("reads as rules");
        assert_eq!(read, Rules::default());
    }

    #[test]
    fn a_rule_switched_off_queues_nothing_and_partial_rules_keep_defaults() {
        let rules: Rules =
            serde_json::from_value(json!({"account_on_create": {"enabled": false}})).unwrap();
        assert!(on_create_providers(&rules, "account").is_empty());
        assert_eq!(rules.refresh_contact.every_days, 182);
        let rules: Rules =
            serde_json::from_value(json!({"refresh_contact": {"enabled": false}})).unwrap();
        let covered: Vec<&str> = refresh_rules(&rules)
            .iter()
            .flat_map(|(_, e)| e.iter().copied())
            .collect();
        assert_eq!(covered, vec!["account"]);
    }

    #[test]
    fn every_default_provider_is_in_the_catalogue_and_the_queue() {
        let rules = Rules::default();
        for p in rules
            .account_on_create
            .providers
            .iter()
            .chain(&rules.lead_on_create.providers)
        {
            assert!(catalogue::provider(p).is_some(), "{p}");
            assert!(queue::PROVIDERS.contains(&p.as_str()), "{p}");
        }
        for entry in catalogue::CATALOGUE {
            assert!(queue::PROVIDERS.contains(&entry.name), "{}", entry.name);
        }
    }

    #[test]
    fn connections_follow_the_provider() {
        assert_eq!(connection_of("website"), None);
        assert_eq!(connection_of("registry"), Some("wathq"));
        assert_eq!(connection_of("apollo"), Some("apollo"));
    }

    #[test]
    fn the_due_query_needs_something_that_says_active() {
        assert_eq!(due_sql("lead", true, true, false), None);
        let account = due_sql("account", true, false, false).unwrap();
        assert!(account.contains("o.account_ref = r.id"));
        assert!(!account.contains("FROM activity"));
        let contact = due_sql("contact", true, true, true).unwrap();
        assert!(contact.contains("c.contact_ref = r.id"));
        assert!(contact.contains("FROM activity"));
        assert!(contact.contains("JOIN \"contact\" r"));
    }
}
