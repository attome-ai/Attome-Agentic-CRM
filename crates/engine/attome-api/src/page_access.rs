//! What opening a page needs, read from its address.
//!
//! The menu shows an entry exactly when the API behind its page answers the
//! caller (Q10-T11), and never for a record type this installation does not
//! have. One table for every page: a page with an entry in the menu must be
//! in [`PAGES`], and the tests of `sidebar_seed` hold the platform and every
//! pack to it.

use attome_security::SecurityContextExt;
use attome_server::authz::AdminArea;
use attome_server::security::SecurityContext;

/// What a page needs of the person who opens it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Need<'a> {
    /// To be signed in.
    Everyone,
    /// `{record type}.read`, the check the record routes make.
    Read(&'a str),
    /// To be signed in, where the record type is installed.
    Has(&'a str),
    /// The administration area its API requires (Q12-T2).
    Area(AdminArea),
    /// One privilege by its key.
    Key(&'a str),
    /// A privilege by its key, or the administration area that looks after it.
    KeyOr(&'a str, AdminArea),
    /// `system.admin`: an administration page with no area of its own.
    Admin,
}

use AdminArea::{
    Ai, Audit, Automation, Communication, Compliance, DataModel, Deployment, Integrations, Roles,
    Security, Users,
};
use Need::{Admin, Area, Everyone, Has, Key, KeyOr, Read};

/// Every page of the app by its address after `/xrm/`; the longest match
/// wins. A record list is not here: its address names the record type. An
/// administration page that is missing needs `system.admin`, so a new one
/// stays hidden from delegated administrators until it is listed.
const PAGES: &[(&str, Need<'static>)] = &[
    // The work areas.
    ("ai/follow-ups", Everyone),
    ("billing/ageing", Read("invoice")),
    ("billing/einvoice", Key("einvoice.manage")),
    ("chat", Everyone),
    ("commission/statement", Read("comp_statement_line")),
    ("dashboard", Everyone),
    ("dashboard-templates", Read("attome_dashboard")),
    ("documents", Read("attome_document")),
    ("feed", Everyone),
    ("following", Everyone),
    // It answers only to a custodian of the hold.
    ("legal-holds", Everyone),
    ("marketing/calendar", Read("campaign")),
    (
        "marketing/deliverability",
        Read("marketing_deliverability_policy"),
    ),
    ("marketing/email-designer", Read("marketing_email_design")),
    ("marketing/tracking", Read("marketing_tracked_site")),
    ("metric", Read("dashboard_metric_definition")),
    ("my-work", Everyone),
    ("my-work/approvals", Everyone),
    ("project/booking", Read("resource_allocation")),
    ("project/timesheet/list", Read("project_timesheet")),
    ("project/timesheet/week", Read("project_timesheet")),
    ("reports/builder", Read("attome_report")),
    ("resources/capacity", Read("resource_allocation")),
    ("sales/configurator", Read("product")),
    ("sales/forecast", Read("forecast_period")),
    ("sales/sequences", Area(Automation)),
    ("service/catalog", Read("service_offering")),
    ("service/dispatch", Read("work_order")),
    ("service/handoffs", Read("service_ticket")),
    ("service/inbox", Read("service_ticket")),
    ("service/new-request", Read("service_offering")),
    ("service/oncall", Read("oncall_schedule")),
    ("service/queues", Read("queue_item")),
    ("service/triage", Read("service_work_request")),
    ("service/workspace", Read("service_ticket")),
    ("workforce", Read("wfm_schedule")),
    ("workforce/me", Has("wfm_schedule")),
    // Administration.
    ("acceptance-scripts", Area(Deployment)),
    ("admin/api-usage", Area(Integrations)),
    ("admin/approvals", Area(Automation)),
    ("admin/apps", Area(DataModel)),
    ("admin/audit", Area(Audit)),
    ("admin/branding", Area(Deployment)),
    ("admin/caches", Area(Deployment)),
    ("admin/calendars", Area(Automation)),
    ("admin/changes", Area(Integrations)),
    ("admin/config-starts", Area(Security)),
    // It shows each person the administration that is theirs.
    ("admin/console", Everyone),
    ("admin/content", Area(Communication)),
    ("admin/customer-tests", Area(Deployment)),
    ("admin/data-model", Area(DataModel)),
    ("admin/data-protection", Area(Compliance)),
    ("admin/data/catalog", KeyOr("metadata.read", Compliance)),
    ("admin/data/quality", Area(DataModel)),
    ("admin/dependencies", Area(Deployment)),
    ("admin/derived-entities", Area(DataModel)),
    ("admin/develop", Area(DataModel)),
    ("admin/duplicates", Area(DataModel)),
    ("admin/entities", Area(DataModel)),
    ("admin/entity", Area(DataModel)),
    ("admin/entity-settings", Area(Compliance)),
    ("admin/env-variables", Area(Deployment)),
    ("admin/environments", Key("metadata.rollout")),
    ("admin/events-monitor", Area(Integrations)),
    ("admin/extensions", Area(Automation)),
    ("admin/first-run", Area(Deployment)),
    ("admin/forms", Area(DataModel)),
    ("admin/governance-coverage", Area(Compliance)),
    ("admin/governance-domains", Area(Compliance)),
    // Its API answers every steward; the notification takes them there.
    ("admin/governance-inbox", Area(Compliance)),
    ("admin/jobs", Area(Deployment)),
    ("admin/jobs/dead-letters", Area(Integrations)),
    ("admin/knowledge", Area(Ai)),
    ("admin/license", Area(Deployment)),
    ("admin/limits", Area(Deployment)),
    ("admin/lineage", Area(Compliance)),
    ("admin/master-data", Area(DataModel)),
    ("admin/metadata-conflicts", Area(DataModel)),
    ("admin/metadata-layers", Area(DataModel)),
    ("admin/metadata-versions", Area(DataModel)),
    ("admin/migration", Area(DataModel)),
    ("admin/ops", Area(Deployment)),
    ("admin/pages", Area(DataModel)),
    ("admin/portals", Area(Users)),
    ("admin/profiler", Area(Deployment)),
    ("admin/queries", Area(DataModel)),
    ("admin/rate-limit-bans", Area(Deployment)),
    ("admin/release-reports", Key("metadata.rollout")),
    ("admin/rules", Area(Automation)),
    ("admin/s2s", Area(Security)),
    ("admin/search", Area(DataModel)),
    ("admin/secrets", Area(Security)),
    ("admin/security", Area(Roles)),
    ("admin/security/access-reviews", Area(Audit)),
    ("admin/security/mfa-coverage", Area(Users)),
    ("admin/security/oidc-providers", Admin),
    ("admin/security/organizations", Area(Users)),
    ("admin/security/record-shares", Area(Security)),
    ("admin/security/sessions", Area(Users)),
    ("admin/security/users", Area(Users)),
    ("admin/settings", Area(Deployment)),
    ("admin/sidebar", Key("sidebar.manage")),
    ("admin/slo", Area(Deployment)),
    ("admin/state-models", Area(Automation)),
    ("admin/timers", Area(Deployment)),
    ("admin/translations", Area(DataModel)),
    ("admin/views", Area(DataModel)),
    (
        "admin/webcrawl",
        KeyOr("knowledge_data_source.update", Integrations),
    ),
    ("admin/webhooks", Area(Integrations)),
    ("admin/whatsapp", Area(Integrations)),
    ("admin/workflow", Area(Automation)),
    ("ai", Area(Ai)),
    ("ai/principals", Area(Users)),
    ("ai/sessions", Key("ai_agent.supervise")),
    ("model", Area(DataModel)),
    ("model/agents", Area(Ai)),
    ("model/prompts", Area(Ai)),
    // Planned maintenance is open to everyone, on their banner.
    ("ops", Key("ops.read")),
];

/// The address without its query and fragment.
fn path_of(route: &str) -> &str {
    route.split(['?', '#']).next().unwrap_or_default()
}

/// The record type a record list or record address names.
pub(crate) fn entity_of(route: &str) -> Option<&str> {
    path_of(route)
        .strip_prefix("/xrm/entity/")?
        .split('/')
        .next()
        .filter(|entity| !entity.is_empty())
}

fn listed(route: &str) -> Option<Need<'static>> {
    let page = path_of(route).strip_prefix("/xrm/")?;
    PAGES
        .iter()
        .filter(|(prefix, _)| {
            page.strip_prefix(prefix)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
        .max_by_key(|(prefix, _)| prefix.len())
        .map(|(_, need)| *need)
}

fn need(route: &str) -> Need<'_> {
    if let Some(entity) = entity_of(route) {
        return Read(entity);
    }
    listed(route).unwrap_or(if path_of(route).starts_with("/xrm/admin/") {
        Admin
    } else {
        Everyone
    })
}

/// Whether the table says who the page at `route` is for.
#[cfg(test)]
pub(crate) fn is_listed(route: &str) -> bool {
    !route.starts_with("/xrm/") || entity_of(route).is_some() || listed(route).is_some()
}

fn runs_an_area(ctx: &SecurityContext) -> bool {
    AdminArea::ALL.into_iter().any(|area| area.held_by(ctx))
}

/// Whether the menu offers `ctx` the page at `route`. `installed` tells
/// whether a record type exists here. Below Administration
/// (`in_administration`) a record list is for those who look after the
/// records, not for everyone who may read them: a salesperson who can see
/// team names gets no Administration for it. Pure.
pub(crate) fn offered(
    ctx: &SecurityContext,
    installed: impl Fn(&str) -> bool,
    route: &str,
    in_administration: bool,
) -> bool {
    match need(route) {
        Everyone => true,
        Has(entity) => installed(entity),
        Read(entity) => {
            installed(entity)
                && ctx.allows(entity, "read")
                && (!in_administration
                    || entity_of(route).is_none()
                    || runs_an_area(ctx)
                    || ctx.allows(entity, "update"))
        }
        Area(area) => area.held_by(ctx),
        Key(key) => ctx.is_admin || ctx.privileges.contains(key),
        KeyOr(key, area) => ctx.privileges.contains(key) || area.held_by(ctx),
        Admin => ctx.is_admin,
    }
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    fn person(keys: &[&str]) -> SecurityContext {
        let mut ctx = SecurityContext::human(Uuid::now_v7(), Default::default());
        ctx.privileges = keys.iter().map(|k| (*k).to_owned()).collect();
        ctx
    }

    fn everywhere(_: &str) -> bool {
        true
    }

    #[test]
    fn a_page_is_listed_once() {
        for pair in PAGES.windows(2) {
            assert_ne!(pair[0].0, pair[1].0);
        }
        let mut names: Vec<&str> = PAGES.iter().map(|(page, _)| *page).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), PAGES.len());
    }

    #[test]
    fn need_reads_the_page_behind_an_address() {
        for (route, expected) in [
            ("/xrm/entity/account/list", Read("account")),
            ("/xrm/entity/account/form?id=1", Read("account")),
            ("/xrm/admin/entities", Area(DataModel)),
            ("/xrm/admin/entitiesx", Admin),
            ("/xrm/admin/jobs/failed", Area(Deployment)),
            ("/xrm/admin/jobs/dead-letters?page=2", Area(Integrations)),
            ("/xrm/admin/secrets/rotation", Area(Security)),
            ("/xrm/admin/security/users/42", Area(Users)),
            ("/xrm/admin/security/role-entity-access", Area(Roles)),
            ("/xrm/ai/status", Area(Ai)),
            ("/xrm/ai/follow-ups", Everyone),
            ("/xrm/workforce", Read("wfm_schedule")),
            ("/xrm/workforce/me", Has("wfm_schedule")),
            ("/xrm/dashboard", Everyone),
            ("/xrm/pages/1", Everyone),
            ("/xrm/documents", Read("attome_document")),
        ] {
            assert_eq!(need(route), expected, "{route}");
        }
    }

    #[test]
    fn a_page_is_offered_to_whom_its_api_answers() {
        let ctx = person(&["admin.data_model", "account.read"]);
        let offered = |route| offered(&ctx, everywhere, route, false);
        assert!(offered("/xrm/admin/views"));
        assert!(!offered("/xrm/admin/secrets"));
        assert!(offered("/xrm/admin/console"));
        assert!(offered("/xrm/entity/account/list"));
        assert!(!offered("/xrm/entity/contact/list"));
        assert!(!offered("/xrm/admin/security/oidc-providers"));
        assert!(!offered("/xrm/admin/not-listed"));
    }

    // regression: whoever may read the catalogue did not find it, and a
    // compliance administrator was refused on the page the menu offered.
    #[test]
    fn the_catalogue_is_offered_to_its_readers_and_its_keepers() {
        for key in ["metadata.read", "admin.compliance"] {
            let ctx = person(&[key]);
            assert!(
                offered(&ctx, everywhere, "/xrm/admin/data/catalog", true),
                "{key}"
            );
        }
        let ctx = person(&["admin.data_model"]);
        assert!(!offered(&ctx, everywhere, "/xrm/admin/data/catalog", true));
    }

    // regression: pages of a pack that is not installed stood in the menu and
    // answered "This page belongs to an app that is not installed here".
    #[test]
    fn a_page_without_its_record_type_is_offered_to_nobody() {
        let mut admin = person(&[]);
        admin.is_admin = true;
        for route in [
            "/xrm/entity/forum_thread/list",
            "/xrm/service/oncall",
            "/xrm/workforce/me",
        ] {
            assert!(offered(&admin, everywhere, route, false), "{route}");
            assert!(!offered(&admin, |_| false, route, false), "{route}");
        }
    }

    #[test]
    fn administration_is_for_those_who_look_after_the_records() {
        let list = "/xrm/entity/team/list";
        let in_administration = |keys: &[&str]| offered(&person(keys), everywhere, list, true);
        assert!(!in_administration(&["team.read"]));
        assert!(in_administration(&["team.read", "team.update"]));
        assert!(in_administration(&["team.read", "admin.audit"]));
        assert!(!in_administration(&["team.update"]));
        assert!(offered(&person(&["team.read"]), everywhere, list, false));
    }
}
