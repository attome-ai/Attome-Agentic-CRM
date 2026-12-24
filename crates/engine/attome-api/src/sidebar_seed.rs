//! The built-in menu: the work areas and Administration, with the platform's
//! own pages in them.
//!
//! [`MENU`] is the one list of what the platform brings, and [`seed`] makes
//! the stored menu match it: it writes what is missing or different and
//! retires a platform row that is no longer listed. Packs put their pages in
//! the same areas and groups through their changesets, which run after this
//! seed, so every place exists when a pack adds to it. A pack never brings an
//! area of its own, except an industry pack its one industry.
//!
//! Who may change what (P-environment-promotion §4): a row an administrator
//! changed (`is_customized = true`) stays exactly as they left it, and a row
//! of another layer is never retired.
//!
//! What a person needs to see a page is not written here: `page_access` reads
//! it from the page's address, so the menu and the API cannot disagree.
//!
//! Called once at startup from `EngineSystemBuilder::build()`. A change to
//! [`MENU`] needs a new [`SEED_VERSION`], or an existing database keeps its
//! old menu.

use std::collections::{HashMap, HashSet, VecDeque};

use attome_db::DbPool;
use attome_types::AppError;
use uuid::Uuid;

use crate::sidebar::ADMINISTRATION_ROUTE;

/// Bump with every change to [`MENU`].
const SEED_VERSION: &str = "22";

const PLATFORM: &str = "platform";

/// One entry of the menu.
#[derive(Debug, Clone, Copy)]
struct Entry {
    /// The place among its siblings. The gaps are for the packs' pages.
    order: i32,
    /// The name, and with its parent the key of the row. Its Arabic is in the
    /// web app (`sidebar-labels.ar.ts`).
    name: &'static str,
    /// Line Awesome class, from the web app's icon subset.
    icon: &'static str,
    /// The page it opens; empty for a group.
    route: &'static str,
    /// The module it belongs to: with the module off, the entry and all below
    /// it are hidden. Entries below take it over.
    module: Option<&'static str>,
    entries: &'static [Entry],
}

const fn page(order: i32, name: &'static str, icon: &'static str, route: &'static str) -> Entry {
    Entry {
        order,
        name,
        icon,
        route,
        module: None,
        entries: &[],
    }
}

const fn group(
    order: i32,
    name: &'static str,
    icon: &'static str,
    entries: &'static [Entry],
) -> Entry {
    Entry {
        order,
        name,
        icon,
        route: "",
        module: None,
        entries,
    }
}

/// A group that only packs fill; it shows once one of them has.
const fn for_packs(order: i32, name: &'static str, icon: &'static str) -> Entry {
    group(order, name, icon, &[])
}

impl Entry {
    const fn of(self, module: &'static str) -> Self {
        Self {
            module: Some(module),
            ..self
        }
    }

    const fn opens(self, route: &'static str) -> Self {
        Self { route, ..self }
    }
}

/// The whole built-in menu.
const MENU: &[Entry] = &[
    page(10, "Home", "las la-home", "/xrm/dashboard"),
    group(20, "My work", "las la-check-circle", MY_WORK).opens("/xrm/my-work"),
    group(100, "Sales", "las la-handshake", SALES),
    group(110, "Marketing", "las la-bullhorn", MARKETING),
    group(120, "Service", "las la-headset", SERVICE),
    group(130, "Projects", "las la-project-diagram", PROJECTS).of("project"),
    group(140, "Finance", "las la-coins", FINANCE),
    page(160, "Documents", "las la-folder", "/xrm/documents").of("document"),
    group(170, "Reports", "las la-chart-bar", REPORTS),
    group(1000, "Administration", "las la-cog", ADMINISTRATION).opens(ADMINISTRATION_ROUTE),
];

const MY_WORK: &[Entry] = &[
    page(
        10,
        "My approvals",
        "las la-user-check",
        "/xrm/my-work/approvals",
    ),
    page(
        20,
        "Activities",
        "las la-tasks",
        "/xrm/entity/activity/list",
    ),
    page(
        30,
        "Follow-ups",
        "las la-calendar-check",
        "/xrm/ai/follow-ups",
    )
    .of("ai"),
    page(40, "Shared inbox", "las la-inbox", "/xrm/service/inbox").of("service"),
    page(
        50,
        "My hand-offs",
        "las la-exchange-alt",
        "/xrm/service/handoffs",
    )
    .of("service"),
    page(
        70,
        "My timesheet",
        "las la-clock",
        "/xrm/project/timesheet/week",
    )
    .of("project"),
    page(80, "Chat", "las la-comments", "/xrm/chat").of("chat"),
    page(90, "Feed", "las la-stream", "/xrm/feed"),
    page(100, "Records you follow", "las la-star", "/xrm/following"),
];

const SALES: &[Entry] = &[
    page(90, "Forecast", "las la-chart-line", "/xrm/sales/forecast").of("sales"),
    for_packs(200, "Planning", "las la-map-marked-alt"),
    group(
        210,
        "Outreach",
        "las la-phone",
        &[page(10, "Sequences", "las la-stream", "/xrm/sales/sequences").of("sales")],
    ),
    for_packs(220, "Prices and offers", "las la-tags"),
    for_packs(230, "Contract terms", "las la-file-contract"),
    for_packs(240, "Delivery", "las la-truck"),
    for_packs(250, "Partners", "las la-user-friends"),
    for_packs(260, "Commission", "las la-percent"),
];

const MARKETING: &[Entry] = &[
    page(20, "Calendar", "las la-calendar", "/xrm/marketing/calendar").of("marketing"),
    for_packs(200, "Nurture", "las la-water"),
];

const SERVICE: &[Entry] = &[
    page(
        10,
        "Tickets",
        "las la-ticket-alt",
        "/xrm/entity/service_ticket/list",
    )
    .of("service"),
    page(30, "Workspace", "las la-desktop", "/xrm/service/workspace").of("service"),
    page(
        40,
        "New request",
        "las la-plus-circle",
        "/xrm/service/new-request",
    )
    .of("service"),
    page(
        50,
        "Service catalog",
        "las la-book-open",
        "/xrm/service/catalog",
    )
    .of("service"),
    page(60, "Triage", "las la-filter", "/xrm/service/triage").of("service"),
    page(70, "Queues", "las la-list-alt", "/xrm/service/queues").of("service"),
    page(80, "On call", "las la-phone", "/xrm/service/oncall").of("service"),
    page(
        90,
        "Knowledge",
        "las la-book",
        "/xrm/entity/knowledge_data_item/list",
    ),
    group(
        200,
        "Field service",
        "las la-truck",
        &[page(10, "Dispatch", "las la-route", "/xrm/service/dispatch").of("service")],
    ),
    for_packs(210, "IT service", "las la-server"),
    for_packs(220, "Status page", "las la-heartbeat"),
    for_packs(230, "Community", "las la-comments"),
];

const PROJECTS: &[Entry] = &[
    page(
        10,
        "All projects",
        "las la-folder-open",
        "/xrm/entity/attome_project/list",
    ),
    page(
        20,
        "Tasks",
        "las la-tasks",
        "/xrm/entity/project_work_item/list",
    ),
    page(
        30,
        "Deliverables",
        "las la-cube",
        "/xrm/entity/project_deliverable/list",
    ),
    page(
        40,
        "Change requests",
        "las la-redo",
        "/xrm/entity/project_change_request/list",
    ),
    page(
        50,
        "Issues and risks",
        "las la-exclamation-triangle",
        "/xrm/entity/project_issue/list",
    ),
    page(
        60,
        "Timesheets",
        "las la-history",
        "/xrm/project/timesheet/list",
    ),
    page(
        70,
        "Bookings",
        "las la-calendar-check",
        "/xrm/project/booking",
    ),
    page(
        80,
        "Capacity",
        "las la-chart-bar",
        "/xrm/resources/capacity",
    ),
    page(
        90,
        "Portfolios",
        "las la-briefcase",
        "/xrm/entity/project_portfolio/list",
    ),
    page(
        100,
        "Programs",
        "las la-layer-group",
        "/xrm/entity/project_program/list",
    ),
];

const FINANCE: &[Entry] = &[
    for_packs(200, "Purchasing", "las la-shopping-cart"),
    for_packs(210, "Revenue recognition", "las la-chart-line"),
    for_packs(220, "General ledger", "las la-book"),
];

const REPORTS: &[Entry] = &[
    page(
        10,
        "Dashboards",
        "las la-th-large",
        "/xrm/entity/attome_dashboard/list",
    )
    .of("dashboard"),
    page(
        20,
        "Scorecards",
        "las la-tachometer-alt",
        "/xrm/metric/scorecard",
    )
    .of("dashboard"),
    page(
        30,
        "Metric catalogue",
        "las la-chart-line",
        "/xrm/metric/catalogue",
    )
    .of("dashboard"),
    page(40, "Report builder", "las la-table", "/xrm/reports/builder").of("report"),
    page(
        50,
        "Saved reports",
        "las la-file-alt",
        "/xrm/entity/attome_report/list",
    )
    .of("report"),
    page(
        60,
        "Report schedules",
        "las la-clock",
        "/xrm/entity/report_schedule/list",
    )
    .of("report"),
    page(
        70,
        "Decisions",
        "las la-gavel",
        "/xrm/entity/dashboard_decision/list",
    )
    .of("dashboard"),
    page(
        80,
        "Scenarios",
        "las la-code-branch",
        "/xrm/entity/dashboard_scenario/list",
    )
    .of("dashboard"),
    page(
        90,
        "Dashboard pages",
        "las la-copy",
        "/xrm/entity/dashboard_page/list",
    )
    .of("dashboard"),
    page(
        100,
        "Dashboard templates",
        "las la-columns",
        "/xrm/dashboard-templates",
    )
    .of("dashboard"),
];

const ADMINISTRATION: &[Entry] = &[
    group(10, "People and access", "las la-users", PEOPLE),
    group(20, "Data", "las la-database", DATA),
    group(30, "Screens", "las la-desktop", SCREENS),
    group(40, "Automation", "las la-bolt", AUTOMATION),
    group(50, "AI", "las la-brain", AI).of("ai"),
    group(60, "Knowledge base", "las la-book-open", KNOWLEDGE),
    group(70, "Connections", "las la-plug", CONNECTIONS),
    group(80, "Health", "las la-tachometer-alt", HEALTH),
    group(90, "Compliance", "las la-landmark", COMPLIANCE),
    group(100, "Company setup", "las la-sliders-h", COMPANY),
];

const PEOPLE: &[Entry] = &[
    page(10, "Users", "las la-user", "/xrm/admin/security/users/list"),
    page(20, "Teams", "las la-users", "/xrm/entity/team/list"),
    page(
        30,
        "Organizations",
        "las la-sitemap",
        "/xrm/admin/security/organizations",
    ),
    page(40, "Roles", "las la-users-cog", "/xrm/entity/role/list"),
    page(
        50,
        "Access levels",
        "las la-th-list",
        "/xrm/admin/security/role-entity-access",
    ),
    page(
        60,
        "Field profiles",
        "las la-user-lock",
        "/xrm/admin/security/field-profiles",
    ),
    page(
        70,
        "User access",
        "las la-user-friends",
        "/xrm/admin/security/users",
    ),
    page(
        80,
        "Sessions",
        "las la-desktop",
        "/xrm/admin/security/sessions",
    ),
    page(
        90,
        "Access reviews",
        "las la-clipboard-check",
        "/xrm/admin/security/access-reviews",
    ),
    group(
        200,
        "Sign-in",
        "las la-sign-in-alt",
        &[
            page(
                10,
                "Sign-in providers",
                "las la-sign-in-alt",
                "/xrm/admin/security/oidc-providers",
            ),
            page(
                20,
                "Two-step sign-in",
                "las la-user-shield",
                "/xrm/admin/security/mfa-coverage",
            ),
        ],
    ),
    group(
        210,
        "More on rights",
        "las la-key",
        &[
            page(
                10,
                "Permission sets",
                "las la-layer-group",
                "/xrm/admin/security/permission-sets",
            ),
            page(
                20,
                "Role templates",
                "las la-copy",
                "/xrm/admin/security/role-templates",
            ),
            page(
                30,
                "Role conflicts",
                "las la-exclamation-triangle",
                "/xrm/admin/security/role-conflicts",
            ),
            page(
                40,
                "Record shares",
                "las la-share-alt",
                "/xrm/admin/security/record-shares",
            ),
            page(50, "Privileges", "las la-key", "/xrm/entity/privilege/list"),
            page(
                60,
                "Team members",
                "las la-users",
                "/xrm/entity/user_account_mm_team/list",
            ),
            page(
                70,
                "Direct privileges",
                "las la-user-shield",
                "/xrm/entity/user_account_mm_privilege/list",
            ),
        ],
    ),
];

const DATA: &[Entry] = &[
    page(10, "Record types", "las la-database", "/xrm/admin/entities"),
    page(
        20,
        "Data model",
        "las la-project-diagram",
        "/xrm/admin/data-model",
    ),
    page(
        30,
        "Option lists",
        "las la-list-ul",
        "/xrm/model/option-sets",
    ),
    page(40, "Queries", "las la-code", "/xrm/admin/queries"),
    page(50, "Import", "las la-upload", "/xrm/admin/migration"),
    page(60, "Duplicates", "las la-clone", "/xrm/admin/duplicates"),
    page(
        70,
        "Data quality",
        "las la-check-circle",
        "/xrm/admin/data/quality",
    ),
    page(
        80,
        "Data catalog",
        "las la-book-open",
        "/xrm/admin/data/catalog",
    ),
    page(90, "Lineage", "las la-stream", "/xrm/admin/lineage"),
    group(
        200,
        "Values and states",
        "las la-hashtag",
        &[
            page(
                10,
                "Dependent values",
                "las la-link",
                "/xrm/model/dependencies",
            ),
            page(
                20,
                "Automatic numbers",
                "las la-hashtag",
                "/xrm/entity/autovalue/list",
            ),
            page(
                30,
                "State models",
                "las la-code-branch",
                "/xrm/admin/state-models",
            ),
            page(
                40,
                "Derived record types",
                "las la-clone",
                "/xrm/admin/derived-entities",
            ),
            page(50, "Master data", "las la-cubes", "/xrm/admin/master-data"),
            page(60, "Change feed", "las la-history", "/xrm/admin/changes"),
        ],
    ),
    group(
        210,
        "Tags",
        "las la-tags",
        &[
            page(
                10,
                "Tag categories",
                "las la-tags",
                "/xrm/entity/tag_category/list",
            ),
            page(20, "All tags", "las la-tag", "/xrm/entity/tag_item/list"),
        ],
    ),
    group(
        220,
        "Web crawling",
        "las la-globe",
        &[
            page(
                10,
                "Crawled sites",
                "las la-globe",
                "/xrm/admin/webcrawl/targets",
            ),
            page(
                20,
                "Crawled pages",
                "las la-file-alt",
                "/xrm/admin/webcrawl/website",
            ),
        ],
    ),
];

const SCREENS: &[Entry] = &[
    page(10, "Views", "las la-table", "/xrm/admin/views"),
    page(12, "Record forms", "las la-list-alt", "/xrm/admin/forms"),
    page(14, "Custom pages", "las la-columns", "/xrm/admin/pages"),
    page(20, "Menu", "las la-stream", "/xrm/admin/sidebar"),
    page(30, "Apps", "las la-th-large", "/xrm/admin/apps"),
    page(40, "Branding", "las la-adjust", "/xrm/admin/branding"),
    page(
        50,
        "Translations",
        "las la-language",
        "/xrm/admin/translations",
    ),
    page(
        60,
        "Web pages",
        "las la-file-code",
        "/xrm/admin/content/pages",
    )
    .of("content"),
    page(
        70,
        "Search topics",
        "las la-search-dollar",
        "/xrm/admin/content/seo",
    )
    .of("content"),
    page(
        80,
        "Search settings",
        "las la-search",
        "/xrm/admin/search/settings",
    )
    .of("search"),
    page(
        90,
        "All definitions",
        "las la-sitemap",
        "/xrm/model/explorer",
    ),
];

const AUTOMATION: &[Entry] = &[
    page(10, "Rules", "las la-code", "/xrm/admin/rules"),
    page(
        20,
        "Flows",
        "las la-sitemap",
        "/xrm/entity/workflow_definition/list",
    )
    .of("workflow"),
    page(
        30,
        "Flow runs",
        "las la-tasks",
        "/xrm/admin/workflow/instances",
    )
    .of("workflow"),
    page(
        40,
        "Flow templates",
        "las la-copy",
        "/xrm/admin/workflow/templates",
    )
    .of("workflow"),
    page(
        50,
        "Approvals waiting",
        "las la-gavel",
        "/xrm/admin/approvals",
    ),
    page(
        60,
        "Approval policies",
        "las la-clipboard-check",
        "/xrm/admin/approvals/policies",
    ),
    page(70, "Timers", "las la-stopwatch", "/xrm/admin/timers"),
    page(
        80,
        "Schedules",
        "las la-calendar-alt",
        "/xrm/admin/jobs/schedules",
    ),
    page(
        100,
        "Message templates",
        "las la-envelope",
        "/xrm/entity/notification_template/list",
    )
    .of("notification"),
];

const AI: &[Entry] = &[
    page(10, "AI status", "las la-heartbeat", "/xrm/ai/status"),
    page(
        20,
        "Agents",
        "las la-user-astronaut",
        "/xrm/entity/ai_agent/list",
    ),
    page(30, "Agent designer", "las la-robot", "/xrm/model/agents"),
    page(
        40,
        "Agent performance",
        "las la-chart-line",
        "/xrm/ai/agents/performance",
    ),
    page(
        50,
        "Actions waiting",
        "las la-hourglass-half",
        "/xrm/ai/pending-actions",
    ),
    page(60, "Live sessions", "las la-comments", "/xrm/ai/sessions"),
    page(70, "Playground", "las la-flask", "/xrm/ai/playground"),
    page(80, "AI spend", "las la-coins", "/xrm/ai/spend"),
    page(90, "AI switches", "las la-power-off", "/xrm/ai/switches"),
    group(
        200,
        "Models and voice",
        "las la-brain",
        &[
            page(10, "Models", "las la-brain", "/xrm/entity/ai_model/list"),
            page(
                20,
                "Model providers",
                "las la-server",
                "/xrm/entity/ai_provider/list",
            ),
            page(
                30,
                "Personalities",
                "las la-user-friends",
                "/xrm/entity/ai_personality/list",
            ),
            page(
                40,
                "Tones",
                "las la-comment-dots",
                "/xrm/entity/ai_tone/list",
            ),
            page(50, "Prompts", "las la-edit", "/xrm/model/prompts"),
        ],
    ),
    group(
        210,
        "Control",
        "las la-landmark",
        &[
            page(10, "AI governance", "las la-landmark", "/xrm/ai/governance"),
            page(
                20,
                "Agent identities",
                "las la-id-badge",
                "/xrm/ai/principals",
            ),
            page(30, "Outside tools", "las la-tools", "/xrm/ai/mcp"),
        ],
    ),
];

const KNOWLEDGE: &[Entry] = &[
    page(
        10,
        "Knowledge sources",
        "las la-database",
        "/xrm/entity/knowledge_data_source/list",
    ),
    page(
        20,
        "Knowledge drafts",
        "las la-clipboard-check",
        "/xrm/admin/knowledge/drafts",
    ),
    page(
        30,
        "Knowledge gaps",
        "las la-question-circle",
        "/xrm/admin/knowledge/gaps",
    )
    .of("search"),
    page(
        40,
        "Knowledge coverage",
        "las la-chart-pie",
        "/xrm/admin/knowledge/coverage",
    )
    .of("search"),
];

const CONNECTIONS: &[Entry] = &[
    page(
        10,
        "Connected systems",
        "las la-server",
        "/xrm/entity/integration_system/list",
    )
    .of("integration"),
    page(
        20,
        "Integration clients",
        "las la-plug",
        "/xrm/admin/s2s/clients",
    )
    .of("s2s"),
    page(
        30,
        "Client access log",
        "las la-history",
        "/xrm/entity/s2s_access_log/list",
    )
    .of("s2s"),
    page(40, "API keys", "las la-key", "/xrm/entity/api_key/list"),
    page(50, "API usage", "las la-chart-bar", "/xrm/admin/api-usage"),
    page(60, "Webhooks", "las la-share-square", "/xrm/admin/webhooks"),
    page(70, "WhatsApp", "las la-comment-dots", "/xrm/admin/whatsapp"),
    page(80, "Web portals", "las la-globe", "/xrm/admin/portals").of("portal"),
    page(90, "Secrets", "las la-lock", "/xrm/admin/secrets"),
    page(
        100,
        "Extensions",
        "las la-puzzle-piece",
        "/xrm/admin/extensions",
    ),
    page(
        110,
        "Environment values",
        "las la-sliders-h",
        "/xrm/admin/env-variables",
    ),
    page(
        120,
        "Authentication types",
        "las la-fingerprint",
        "/xrm/entity/authentication_type/list",
    ),
];

const HEALTH: &[Entry] = &[
    page(10, "Operations", "las la-heartbeat", "/xrm/admin/ops"),
    page(
        20,
        "Service levels",
        "las la-check-circle",
        "/xrm/admin/slo",
    ),
    page(
        30,
        "Failed jobs",
        "las la-exclamation-triangle",
        "/xrm/admin/jobs/failed",
    ),
    page(
        40,
        "Undelivered messages",
        "las la-inbox",
        "/xrm/admin/jobs/dead-letters",
    ),
    page(
        50,
        "Dependencies",
        "las la-network-wired",
        "/xrm/admin/dependencies",
    ),
    page(
        60,
        "Response times",
        "las la-stopwatch",
        "/xrm/admin/license/latency",
    ),
    page(70, "Metrics", "las la-chart-line", "/xrm/admin/ops/metrics"),
    page(80, "Usage", "las la-chart-bar", "/xrm/admin/license/usage"),
    group(
        200,
        "Incidents and recovery",
        "las la-life-ring",
        &[
            page(
                10,
                "Incidents",
                "las la-exclamation-circle",
                "/xrm/ops/incidents",
            ),
            page(20, "Maintenance", "las la-calendar", "/xrm/ops/maintenance"),
            page(30, "Recovery", "las la-undo", "/xrm/ops/recovery"),
            page(40, "Drills", "las la-life-ring", "/xrm/ops/drills"),
            page(50, "Upgrades", "las la-arrow-up", "/xrm/ops/upgrades"),
            page(60, "Cluster", "las la-server", "/xrm/ops/cluster"),
        ],
    )
    .of("ops"),
    group(
        210,
        "More on health",
        "las la-tools",
        &[
            page(
                10,
                "Bulk operations",
                "las la-tasks",
                "/xrm/admin/jobs/operations",
            ),
            page(20, "Events", "las la-stream", "/xrm/admin/events-monitor"),
            page(30, "Limits", "las la-ban", "/xrm/admin/limits"),
            page(
                40,
                "Blocked callers",
                "las la-user-times",
                "/xrm/admin/rate-limit-bans",
            ),
            page(50, "Caches", "las la-layer-group", "/xrm/admin/caches"),
            page(
                60,
                "Profiler",
                "las la-tachometer-alt",
                "/xrm/admin/profiler",
            ),
            page(
                70,
                "Profiler findings",
                "las la-search",
                "/xrm/entity/profiler_finding/list",
            ),
            page(80, "Search lab", "las la-flask", "/xrm/admin/search/lab").of("search"),
        ],
    ),
];

const COMPLIANCE: &[Entry] = &[
    page(
        10,
        "Audit search",
        "las la-search",
        "/xrm/admin/audit/search",
    )
    .of("audit"),
    page(
        20,
        "Audit log",
        "las la-history",
        "/xrm/entity/audit_header/list",
    )
    .of("audit"),
    page(
        30,
        "What is audited",
        "las la-cog",
        "/xrm/entity/audit_config/list",
    )
    .of("audit"),
    page(
        40,
        "Personal data requests",
        "las la-paper-plane",
        "/xrm/admin/data-protection/dsr",
    ),
    page(
        50,
        "Legal holds",
        "las la-lock",
        "/xrm/admin/data-protection/legal-holds",
    ),
    page(
        60,
        "Data domains",
        "las la-sitemap",
        "/xrm/admin/data-protection/domains",
    ),
    page(
        70,
        "Record type settings",
        "las la-shield-alt",
        "/xrm/admin/entity-settings",
    ),
    group(
        200,
        "Data governance",
        "las la-landmark",
        &[
            page(
                10,
                "Governance domains",
                "las la-landmark",
                "/xrm/admin/governance-domains",
            ),
            page(
                20,
                "Stewards' inbox",
                "las la-inbox",
                "/xrm/admin/governance-inbox",
            ),
            page(
                30,
                "Governance coverage",
                "las la-chart-pie",
                "/xrm/admin/governance-coverage",
            ),
        ],
    ),
    group(
        210,
        "Risk and controls",
        "las la-check-circle",
        &[
            page(
                10,
                "Regulations",
                "las la-gavel",
                "/xrm/entity/grc_regulation/list",
            ),
            page(
                20,
                "Requirements",
                "las la-list-ol",
                "/xrm/entity/grc_requirement/list",
            ),
            page(
                30,
                "Controls",
                "las la-check-circle",
                "/xrm/entity/grc_control/list",
            ),
            page(
                40,
                "Control matrix",
                "las la-th-large",
                "/xrm/entity/grc_control_requirement/list",
            ),
            page(
                50,
                "Assessments",
                "las la-clipboard-check",
                "/xrm/entity/grc_assessment/list",
            ),
            page(
                60,
                "Findings",
                "las la-search",
                "/xrm/entity/grc_finding/list",
            ),
            page(
                70,
                "Evidence",
                "las la-folder-open",
                "/xrm/entity/grc_evidence/list",
            ),
            page(
                80,
                "Risks",
                "las la-exclamation-triangle",
                "/xrm/entity/grc_risk/list",
            ),
            page(
                90,
                "Policies",
                "las la-file-alt",
                "/xrm/entity/grc_policy/list",
            ),
        ],
    )
    .of("grc"),
    for_packs(220, "Internal audit", "las la-clipboard-check"),
    for_packs(230, "Business continuity", "las la-life-ring"),
    for_packs(240, "Privacy", "las la-user-shield"),
];

const COMPANY: &[Entry] = &[
    page(10, "System settings", "las la-cog", "/xrm/admin/settings"),
    page(20, "Country setup", "las la-globe", "/xrm/admin/first-run"),
    page(
        30,
        "Calendars",
        "las la-calendar-alt",
        "/xrm/admin/calendars",
    ),
    page(
        40,
        "Modules",
        "las la-puzzle-piece",
        "/xrm/admin/license/modules",
    ),
    page(
        50,
        "Feature flags",
        "las la-flag",
        "/xrm/admin/license/features",
    ),
    page(
        60,
        "Configuration history",
        "las la-history",
        "/xrm/admin/config-starts",
    ),
    group(
        200,
        "Changes and releases",
        "las la-code-branch",
        &[
            page(
                10,
                "Changes in progress",
                "las la-code-branch",
                "/xrm/admin/develop",
            ),
            page(
                20,
                "Environments",
                "las la-server",
                "/xrm/admin/environments",
            ),
            page(
                30,
                "Release reports",
                "las la-file-alt",
                "/xrm/admin/release-reports",
            ),
            page(
                40,
                "Definition versions",
                "las la-layer-group",
                "/xrm/admin/metadata-versions",
            ),
            page(
                50,
                "Upgrade conflicts",
                "las la-exchange-alt",
                "/xrm/admin/metadata-conflicts",
            ),
            page(
                60,
                "Where settings come from",
                "las la-stream",
                "/xrm/admin/metadata-layers",
            ),
            page(
                70,
                "Customer tests",
                "las la-vial",
                "/xrm/admin/customer-tests",
            ),
            page(
                80,
                "Acceptance scripts",
                "las la-clipboard-check",
                "/xrm/acceptance-scripts",
            ),
        ],
    ),
];

/// One stored row, as far as the seed looks at it.
#[derive(Debug, Clone, sqlx::FromRow)]
struct Stored {
    id: Uuid,
    name: String,
    route: Option<String>,
    icon: Option<String>,
    color: Option<String>,
    parent_ref: Option<Uuid>,
    display_order: i32,
    module_key: Option<String>,
    is_active: bool,
    is_disabled: bool,
    is_customized: bool,
    owner_layer: String,
}

/// Makes the stored menu match [`MENU`], once per [`SEED_VERSION`].
pub async fn seed(db: &DbPool) -> Result<(), AppError> {
    attome_core::seed_gate::run_if_stale(db, "sidebar", SEED_VERSION, || seed_body(db)).await
}

async fn seed_body(db: &DbPool) -> Result<(), AppError> {
    let mut tx = attome_db::tx::begin(db).await?;
    let stored: Vec<Stored> = sqlx::query_as(
        "SELECT id, name, route, icon, color, parent_ref, display_order, module_key, \
                is_active, is_disabled, is_customized, owner_layer \
           FROM sidebar WHERE is_deleted = false \
          ORDER BY is_active DESC, created_at DESC, id DESC",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;

    let mut kept = HashSet::new();
    let mut todo: VecDeque<(Option<Uuid>, Option<&'static str>, &'static Entry)> =
        MENU.iter().map(|entry| (None, None, entry)).collect();
    while let Some((parent, module, entry)) = todo.pop_front() {
        let module = entry.module.or(module);
        // An entry an administrator switched off takes what is below it along.
        if let Some(id) = put(&mut tx, &stored, entry, module, parent).await? {
            kept.insert(id);
            todo.extend(entry.entries.iter().map(|below| (Some(id), module, below)));
        }
    }

    let outdated = outdated(&stored, &kept);
    sqlx::query(
        "UPDATE sidebar SET is_active = false, updated_at = NOW(), row_version = row_version + 1 \
          WHERE id = ANY($1)",
    )
    .bind(&outdated)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_db::tx::commit(tx).await?;
    tracing::info!(
        entries = kept.len(),
        retired = outdated.len(),
        "attome-api: menu seed complete"
    );
    Ok(())
}

/// Writes one entry below `parent` when it is missing or different. Answers
/// its id, or nothing when an administrator switched it off.
async fn put(
    tx: &mut attome_db::Tx<'_>,
    stored: &[Stored],
    entry: &Entry,
    module: Option<&str>,
    parent: Option<Uuid>,
) -> Result<Option<Uuid>, AppError> {
    let route = Some(entry.route).filter(|route| !route.is_empty());
    let Some(row) = stored
        .iter()
        .find(|row| row.name == entry.name && row.parent_ref == parent)
    else {
        return sqlx::query_scalar(
            "INSERT INTO sidebar \
                 (id, name, route, icon, parent_ref, display_order, is_active, module_key, \
                  is_disabled, owner_layer) \
             VALUES (uuidv7(), $1, $2, $3, $4, $5, true, $6, false, $7) \
             RETURNING id",
        )
        .bind(entry.name)
        .bind(route)
        .bind(entry.icon)
        .bind(parent)
        .bind(entry.order)
        .bind(module)
        .bind(PLATFORM)
        .fetch_one(&mut **tx)
        .await
        .map(Some)
        .map_err(AppError::internal);
    };
    if row.is_customized {
        return Ok(row.is_active.then_some(row.id));
    }
    let same = row.route.as_deref() == route
        && row.icon.as_deref() == Some(entry.icon)
        && row.color.is_none()
        && row.display_order == entry.order
        && row.module_key.as_deref() == module
        && row.is_active
        && !row.is_disabled
        && row.owner_layer == PLATFORM;
    if !same {
        sqlx::query(
            "UPDATE sidebar \
                SET route = $2, icon = $3, color = NULL, display_order = $4, module_key = $5, \
                    is_active = true, is_disabled = false, owner_layer = $6, updated_at = NOW(), \
                    row_version = row_version + 1 \
              WHERE id = $1",
        )
        .bind(row.id)
        .bind(route)
        .bind(entry.icon)
        .bind(entry.order)
        .bind(module)
        .bind(PLATFORM)
        .execute(&mut **tx)
        .await
        .map_err(AppError::internal)?;
    }
    Ok(Some(row.id))
}

/// The live rows to retire: the platform's own, no longer in the menu, not
/// changed by an administrator, and with nothing below them that stays. Pure.
fn outdated(stored: &[Stored], kept: &HashSet<Uuid>) -> Vec<Uuid> {
    let parents: HashMap<Uuid, Uuid> = stored
        .iter()
        .filter_map(|row| Some((row.id, row.parent_ref?)))
        .collect();
    let mut staying: HashSet<Uuid> = HashSet::new();
    for row in stored {
        let stays = row.is_active
            && (kept.contains(&row.id) || row.is_customized || row.owner_layer != PLATFORM);
        // With the whole way up to it, or nobody could reach it.
        let mut at = stays.then_some(row.id);
        while let Some(id) = at {
            at = if staying.insert(id) {
                parents.get(&id).copied()
            } else {
                None
            };
        }
    }
    stored
        .iter()
        .filter(|row| row.is_active && !staying.contains(&row.id))
        .map(|row| row.id)
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::{Path, PathBuf};

    use serde_json::Value;

    use super::*;

    /// The packs that bring one area of their own.
    const INDUSTRIES: [&str; 10] = [
        "Clinics",
        "Education",
        "Enterprise Architecture",
        "Financial Services",
        "Government",
        "Human Resources",
        "Manufacturing",
        "Nonprofit",
        "Retail",
        "Telecom & Energy",
    ];

    fn repo() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
    }

    /// Every built-in entry with its path, parents first.
    fn built_in() -> Vec<(String, &'static Entry)> {
        fn walk(at: &str, entries: &'static [Entry], out: &mut Vec<(String, &'static Entry)>) {
            for entry in entries {
                let path = if at.is_empty() {
                    entry.name.to_owned()
                } else {
                    format!("{at}/{}", entry.name)
                };
                out.push((path.clone(), entry));
                walk(&path, entry.entries, out);
            }
        }
        let mut out = Vec::new();
        walk("", MENU, &mut out);
        out
    }

    fn json(file: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
    }

    /// Every pack's changesets, a pack after the packs it depends on.
    fn changesets() -> Vec<Value> {
        let mut waiting: BTreeMap<String, (PathBuf, Vec<String>)> = BTreeMap::new();
        for entry in std::fs::read_dir(repo().join("packs")).unwrap() {
            let dir = entry.unwrap().path();
            if !dir.join("pack.json").is_file() {
                continue;
            }
            let manifest = json(&dir.join("pack.json"));
            let depends = manifest["depends"]
                .as_array()
                .unwrap()
                .iter()
                .map(|name| name.as_str().unwrap().to_owned())
                .collect();
            let name = manifest["name"].as_str().unwrap().to_owned();
            waiting.insert(name, (dir.join("changesets"), depends));
        }
        let mut out = Vec::new();
        while !waiting.is_empty() {
            let ready: Vec<String> = waiting
                .iter()
                .filter(|(_, (_, depends))| depends.iter().all(|d| !waiting.contains_key(d)))
                .map(|(name, _)| name.clone())
                .collect();
            assert!(!ready.is_empty(), "packs depend on each other in a circle");
            for (dir, _) in ready.iter().filter_map(|name| waiting.remove(name)) {
                let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
                    .unwrap()
                    .map(|file| file.unwrap().path())
                    .filter(|file| file.extension().is_some_and(|ext| ext == "json"))
                    .collect();
                files.sort();
                out.extend(files.iter().map(|file| json(file)));
            }
        }
        out
    }

    /// What the packs leave in the menu: path to `(route, icon)`.
    fn packs() -> BTreeMap<String, (String, String)> {
        let mut menu = BTreeMap::new();
        for doc in changesets() {
            for op in doc["operations"].as_array().unwrap() {
                let path = op["target"]["path"].as_str().unwrap_or_default().to_owned();
                match op["op"].as_str() {
                    Some("upsert_sidebar_item") => {
                        let text = |key: &str| {
                            op["args"]["definition"][key]
                                .as_str()
                                .unwrap_or_default()
                                .to_owned()
                        };
                        menu.insert(path, (text("route"), text("icon")));
                    }
                    Some("retire_sidebar_item") => {
                        let below = format!("{path}/");
                        menu.retain(|at, _| *at != path && !at.starts_with(&below));
                    }
                    _ => {}
                }
            }
        }
        menu
    }

    /// Every entry of the platform and the packs: path, route, icon.
    fn whole_menu() -> Vec<(String, String, String)> {
        built_in()
            .into_iter()
            .map(|(path, entry)| (path, entry.route.to_owned(), entry.icon.to_owned()))
            .chain(
                packs()
                    .into_iter()
                    .map(|(path, (route, icon))| (path, route, icon)),
            )
            .collect()
    }

    #[test]
    fn every_built_in_entry_has_one_place() {
        let mut seen = HashSet::new();
        for (path, entry) in built_in() {
            assert!(seen.insert(path.clone()), "{path} twice");
            assert!(
                entry.entries.is_sorted_by(|a, b| a.order < b.order),
                "{path}: the order of its entries"
            );
        }
        assert!(MENU.is_sorted_by(|a, b| a.order < b.order));
    }

    // regression: nine groups of the menu led to "not built yet".
    #[test]
    fn every_group_has_a_page_in_it() {
        let menu = whole_menu();
        for (path, route, _) in &menu {
            let below = format!("{path}/");
            assert!(
                !route.is_empty() || menu.iter().any(|(at, ..)| at.starts_with(&below)),
                "{path} opens nothing"
            );
        }
    }

    // regression: invoices and payments stood in the menu twice.
    #[test]
    fn a_page_is_in_the_menu_once() {
        let mut places: BTreeMap<String, String> = BTreeMap::new();
        for (path, route, _) in whole_menu() {
            if let Some(other) = (!route.is_empty())
                .then(|| places.insert(route.clone(), path.clone()))
                .flatten()
            {
                assert_eq!(other, path, "{route} is in the menu twice");
            }
        }
    }

    // regression: every pack brought its own group, 44 entries at the top.
    #[test]
    fn packs_add_to_the_areas_and_only_an_industry_brings_one() {
        let areas: HashSet<&str> = MENU.iter().map(|e| e.name).chain(INDUSTRIES).collect();
        let groups: HashSet<String> = built_in()
            .into_iter()
            .filter(|(_, entry)| entry.route.is_empty())
            .map(|(path, _)| path)
            .chain(INDUSTRIES.map(str::to_owned))
            .collect();
        for path in packs().keys() {
            match path.rsplit_once('/') {
                None => assert!(areas.contains(path.as_str()), "{path} is not a menu area"),
                Some((parent, _)) => assert!(
                    groups.contains(parent),
                    "{path}: the menu has no group {parent}"
                ),
            }
        }
    }

    // regression: an icon outside the subset draws nothing.
    #[test]
    fn every_icon_is_in_the_web_apps_subset() {
        let css =
            std::fs::read_to_string(repo().join("web/src/styles/line-awesome-subset.css")).unwrap();
        for (path, _, icon) in whole_menu() {
            let name = icon.rsplit(' ').next().unwrap_or_default();
            assert!(!name.is_empty(), "{path} has no icon");
            assert!(
                css.contains(&format!(".{name}:before")),
                "{path}: {name} is not in the icon subset (npm run generate:icons)"
            );
        }
    }

    // regression: menu entries stood in English in the Arabic app.
    #[test]
    fn every_name_has_its_arabic() {
        let labels = std::fs::read_to_string(
            repo().join("web/projects/xrm/core/admin/data/sidebar-labels.ar.ts"),
        )
        .unwrap();
        for (path, ..) in whole_menu() {
            let name = path
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .replace('\'', "\\'");
            assert!(
                labels.contains(&format!("'{name}':")),
                "{path}: no Arabic name in sidebar-labels.ar.ts"
            );
        }
    }

    // regression: a page nobody listed showed to everyone, or to nobody.
    #[test]
    fn every_page_says_who_it_is_for() {
        for (path, route, _) in whole_menu() {
            assert!(
                route.is_empty() || crate::page_access::is_listed(&route),
                "{path}: {route} is not in page_access"
            );
        }
    }

    fn row(id: u128, parent: Option<u128>, layer: &str, customized: bool) -> Stored {
        Stored {
            id: Uuid::from_u128(id),
            name: id.to_string(),
            route: None,
            icon: None,
            color: None,
            parent_ref: parent.map(Uuid::from_u128),
            display_order: 0,
            module_key: None,
            is_active: true,
            is_disabled: false,
            is_customized: customized,
            owner_layer: layer.to_owned(),
        }
    }

    #[test]
    fn only_untouched_platform_rows_without_a_staying_entry_are_retired() {
        let mut gone = row(9, None, PLATFORM, false);
        gone.is_active = false;
        let stored = [
            // In the menu.
            row(1, None, PLATFORM, false),
            // An old group with an old page.
            row(2, None, PLATFORM, false),
            row(3, Some(2), PLATFORM, false),
            // An old group with a page the administrator changed, and one not.
            row(4, None, PLATFORM, false),
            row(5, Some(4), PLATFORM, true),
            row(6, Some(4), PLATFORM, false),
            // A pack's and the customer's own.
            row(7, None, "product", false),
            row(8, None, "customer", true),
            gone,
        ];
        let kept = HashSet::from([Uuid::from_u128(1)]);
        assert_eq!(
            outdated(&stored, &kept),
            [2, 3, 6].map(Uuid::from_u128).to_vec()
        );
    }
}
