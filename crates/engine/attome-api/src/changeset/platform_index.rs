//! The platform changesets compiled into this binary, in folder order (the
//! order `changeset::boot::apply_platform_changesets` applies them in). A new
//! `changesets/platform/*.json` adds its entry at the end; a test in
//! `changeset::boot` compares this list with the folder.

/// One compiled platform changeset.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlatformChangeset {
    /// `NNNN-<name>.json`.
    pub file: &'static str,
    /// The changeset's `name` .
    pub name: &'static str,
    /// The file content.
    pub json: &'static str,
}

/// Every `changesets/platform/*.json`, in folder order.
pub const PLATFORM_CHANGESETS: &[PlatformChangeset] = &[
    PlatformChangeset {
        file: "0001-attome-audit.json",
        name: "attome-audit",
        json: include_str!("../../../../../changesets/platform/0001-attome-audit.json"),
    },
    PlatformChangeset {
        file: "0002-attome-metadata-autovalue.json",
        name: "attome-metadata-autovalue",
        json: include_str!(
            "../../../../../changesets/platform/0002-attome-metadata-autovalue.json"
        ),
    },
    PlatformChangeset {
        file: "0003-attome-workflow.json",
        name: "attome-workflow",
        json: include_str!("../../../../../changesets/platform/0003-attome-workflow.json"),
    },
    PlatformChangeset {
        file: "0004-attome-docgen.json",
        name: "attome-docgen",
        json: include_str!("../../../../../changesets/platform/0004-attome-docgen.json"),
    },
    PlatformChangeset {
        file: "0005-attome-integration.json",
        name: "attome-integration",
        json: include_str!("../../../../../changesets/platform/0005-attome-integration.json"),
    },
    PlatformChangeset {
        file: "0006-attome-ai-quality.json",
        name: "attome-ai-quality",
        json: include_str!("../../../../../changesets/platform/0006-attome-ai-quality.json"),
    },
    PlatformChangeset {
        file: "0007-attome-ai-personality.json",
        name: "attome-ai-personality",
        json: include_str!("../../../../../changesets/platform/0007-attome-ai-personality.json"),
    },
    PlatformChangeset {
        file: "0008-attome-ai-tone.json",
        name: "attome-ai-tone",
        json: include_str!("../../../../../changesets/platform/0008-attome-ai-tone.json"),
    },
    PlatformChangeset {
        file: "0009-attome-ai-tone-data.json",
        name: "attome-ai-tone-data",
        json: include_str!("../../../../../changesets/platform/0009-attome-ai-tone-data.json"),
    },
    PlatformChangeset {
        file: "0010-xrm-core-authentication-type.json",
        name: "xrm-core-authentication-type",
        json: include_str!(
            "../../../../../changesets/platform/0010-xrm-core-authentication-type.json"
        ),
    },
    PlatformChangeset {
        file: "0011-xrm-core-authentication-type-data.json",
        name: "xrm-core-authentication-type-data",
        json: include_str!(
            "../../../../../changesets/platform/0011-xrm-core-authentication-type-data.json"
        ),
    },
    PlatformChangeset {
        file: "0012-attome-ai-provider.json",
        name: "attome-ai-provider",
        json: include_str!("../../../../../changesets/platform/0012-attome-ai-provider.json"),
    },
    PlatformChangeset {
        file: "0013-attome-ai-provider-data.json",
        name: "attome-ai-provider-data",
        json: include_str!("../../../../../changesets/platform/0013-attome-ai-provider-data.json"),
    },
    PlatformChangeset {
        file: "0014-attome-ai-model-catalog.json",
        name: "attome-ai-model-catalog",
        json: include_str!("../../../../../changesets/platform/0014-attome-ai-model-catalog.json"),
    },
    PlatformChangeset {
        file: "0015-attome-ai-model-catalog-data.json",
        name: "attome-ai-model-catalog-data",
        json: include_str!(
            "../../../../../changesets/platform/0015-attome-ai-model-catalog-data.json"
        ),
    },
    PlatformChangeset {
        file: "0016-attome-ai-agent.json",
        name: "attome-ai-agent",
        json: include_str!("../../../../../changesets/platform/0016-attome-ai-agent.json"),
    },
    PlatformChangeset {
        file: "0017-attome-ai-capability-pack.json",
        name: "attome-ai-capability-pack",
        json: include_str!(
            "../../../../../changesets/platform/0017-attome-ai-capability-pack.json"
        ),
    },
    PlatformChangeset {
        file: "0018-attome-ai-agent-data.json",
        name: "attome-ai-agent-data",
        json: include_str!("../../../../../changesets/platform/0018-attome-ai-agent-data.json"),
    },
    PlatformChangeset {
        file: "0019-xrm-core-api-key.json",
        name: "xrm-core-api-key",
        json: include_str!("../../../../../changesets/platform/0019-xrm-core-api-key.json"),
    },
    PlatformChangeset {
        file: "0020-attome-search-saved-search.json",
        name: "attome-search-saved-search",
        json: include_str!(
            "../../../../../changesets/platform/0020-attome-search-saved-search.json"
        ),
    },
    PlatformChangeset {
        file: "0021-attome-s2s.json",
        name: "attome-s2s",
        json: include_str!("../../../../../changesets/platform/0021-attome-s2s.json"),
    },
    PlatformChangeset {
        file: "0022-attome-notification.json",
        name: "attome-notification",
        json: include_str!("../../../../../changesets/platform/0022-attome-notification.json"),
    },
    PlatformChangeset {
        file: "0023-attome-security.json",
        name: "attome-security",
        json: include_str!("../../../../../changesets/platform/0023-attome-security.json"),
    },
    PlatformChangeset {
        file: "0024-attome-webcrawl.json",
        name: "attome-webcrawl",
        json: include_str!("../../../../../changesets/platform/0024-attome-webcrawl.json"),
    },
    PlatformChangeset {
        file: "0025-attome-document.json",
        name: "attome-document",
        json: include_str!("../../../../../changesets/platform/0025-attome-document.json"),
    },
    PlatformChangeset {
        file: "0026-attome-api-note.json",
        name: "attome-api-note",
        json: include_str!("../../../../../changesets/platform/0026-attome-api-note.json"),
    },
    PlatformChangeset {
        file: "0027-attome-api-activity.json",
        name: "attome-api-activity",
        json: include_str!("../../../../../changesets/platform/0027-attome-api-activity.json"),
    },
    PlatformChangeset {
        file: "0028-attome-api-communication.json",
        name: "attome-api-communication",
        json: include_str!("../../../../../changesets/platform/0028-attome-api-communication.json"),
    },
    PlatformChangeset {
        file: "0029-attome-api-communication-event.json",
        name: "attome-api-communication-event",
        json: include_str!(
            "../../../../../changesets/platform/0029-attome-api-communication-event.json"
        ),
    },
    PlatformChangeset {
        file: "0030-attome-api-glossary.json",
        name: "attome-api-glossary",
        json: include_str!("../../../../../changesets/platform/0030-attome-api-glossary.json"),
    },
    PlatformChangeset {
        file: "0031-attome-api-relationship.json",
        name: "attome-api-relationship",
        json: include_str!("../../../../../changesets/platform/0031-attome-api-relationship.json"),
    },
    PlatformChangeset {
        file: "0032-attome-api-follow.json",
        name: "attome-api-follow",
        json: include_str!("../../../../../changesets/platform/0032-attome-api-follow.json"),
    },
    PlatformChangeset {
        file: "0033-attome-api-resource.json",
        name: "attome-api-resource",
        json: include_str!("../../../../../changesets/platform/0033-attome-api-resource.json"),
    },
    PlatformChangeset {
        file: "0034-attome-api-tag.json",
        name: "attome-api-tag",
        json: include_str!("../../../../../changesets/platform/0034-attome-api-tag.json"),
    },
    PlatformChangeset {
        file: "0035-attome-api-license.json",
        name: "attome-api-license",
        json: include_str!("../../../../../changesets/platform/0035-attome-api-license.json"),
    },
    PlatformChangeset {
        file: "0036-xrm-reminder.json",
        name: "xrm-reminder",
        json: include_str!("../../../../../changesets/platform/0036-xrm-reminder.json"),
    },
    PlatformChangeset {
        file: "0037-attome-compliance-consent.json",
        name: "attome-compliance-consent",
        json: include_str!(
            "../../../../../changesets/platform/0037-attome-compliance-consent.json"
        ),
    },
    PlatformChangeset {
        file: "0038-attome-compliance-legal-matter.json",
        name: "attome-compliance-legal-matter",
        json: include_str!(
            "../../../../../changesets/platform/0038-attome-compliance-legal-matter.json"
        ),
    },
    PlatformChangeset {
        file: "0039-attome-project.json",
        name: "attome-project",
        json: include_str!("../../../../../changesets/platform/0039-attome-project.json"),
    },
    PlatformChangeset {
        file: "0040-attome-service.json",
        name: "attome-service",
        json: include_str!("../../../../../changesets/platform/0040-attome-service.json"),
    },
    PlatformChangeset {
        file: "0041-attome-portal.json",
        name: "attome-portal",
        json: include_str!("../../../../../changesets/platform/0041-attome-portal.json"),
    },
    PlatformChangeset {
        file: "0042-attome-grc.json",
        name: "attome-grc",
        json: include_str!("../../../../../changesets/platform/0042-attome-grc.json"),
    },
    PlatformChangeset {
        file: "0043-attome-metric.json",
        name: "attome-metric",
        json: include_str!("../../../../../changesets/platform/0043-attome-metric.json"),
    },
    PlatformChangeset {
        file: "0044-attome-dashboard.json",
        name: "attome-dashboard",
        json: include_str!("../../../../../changesets/platform/0044-attome-dashboard.json"),
    },
    PlatformChangeset {
        file: "0045-attome-api-profiler-finding.json",
        name: "attome-api-profiler-finding",
        json: include_str!(
            "../../../../../changesets/platform/0045-attome-api-profiler-finding.json"
        ),
    },
    PlatformChangeset {
        file: "0046-attome-report-reports.json",
        name: "attome-report-reports",
        json: include_str!("../../../../../changesets/platform/0046-attome-report-reports.json"),
    },
    PlatformChangeset {
        file: "0047-attome-ai-bot-analytics.json",
        name: "attome-ai-bot-analytics",
        json: include_str!("../../../../../changesets/platform/0047-attome-ai-bot-analytics.json"),
    },
    PlatformChangeset {
        file: "0048-attome-ai-bot-analytics-data.json",
        name: "attome-ai-bot-analytics-data",
        json: include_str!(
            "../../../../../changesets/platform/0048-attome-ai-bot-analytics-data.json"
        ),
    },
    PlatformChangeset {
        file: "0049-attome-ai-followup.json",
        name: "attome-ai-followup",
        json: include_str!("../../../../../changesets/platform/0049-attome-ai-followup.json"),
    },
    PlatformChangeset {
        file: "0050-attome-ai-collections.json",
        name: "attome-ai-collections",
        json: include_str!("../../../../../changesets/platform/0050-attome-ai-collections.json"),
    },
    PlatformChangeset {
        file: "0051-attome-ai-meeting.json",
        name: "attome-ai-meeting",
        json: include_str!("../../../../../changesets/platform/0051-attome-ai-meeting.json"),
    },
    PlatformChangeset {
        file: "0052-attome-ai-work-share.json",
        name: "attome-ai-work-share",
        json: include_str!("../../../../../changesets/platform/0052-attome-ai-work-share.json"),
    },
    PlatformChangeset {
        file: "0053-attome-ai-work-share-data.json",
        name: "attome-ai-work-share-data",
        json: include_str!(
            "../../../../../changesets/platform/0053-attome-ai-work-share-data.json"
        ),
    },
    PlatformChangeset {
        file: "0054-attome-contract.json",
        name: "attome-contract",
        json: include_str!("../../../../../changesets/platform/0054-attome-contract.json"),
    },
    PlatformChangeset {
        file: "0055-attome-callintel.json",
        name: "attome-callintel",
        json: include_str!("../../../../../changesets/platform/0055-attome-callintel.json"),
    },
    PlatformChangeset {
        file: "0056-attome-metric-governance.json",
        name: "attome-metric-governance",
        json: include_str!("../../../../../changesets/platform/0056-attome-metric-governance.json"),
    },
    PlatformChangeset {
        file: "0057-attome-grc-regulatory-change.json",
        name: "attome-grc-regulatory-change",
        json: include_str!(
            "../../../../../changesets/platform/0057-attome-grc-regulatory-change.json"
        ),
    },
    PlatformChangeset {
        file: "0058-attome-scan.json",
        name: "attome-scan",
        json: include_str!("../../../../../changesets/platform/0058-attome-scan.json"),
    },
    PlatformChangeset {
        file: "0059-attome-contract-counterparty.json",
        name: "attome-contract-counterparty",
        json: include_str!(
            "../../../../../changesets/platform/0059-attome-contract-counterparty.json"
        ),
    },
    PlatformChangeset {
        file: "0060-attome-task-checklist.json",
        name: "attome-task-checklist",
        json: include_str!("../../../../../changesets/platform/0060-attome-task-checklist.json"),
    },
    PlatformChangeset {
        file: "0061-attome-service-supplier-sla.json",
        name: "attome-service-supplier-sla",
        json: include_str!(
            "../../../../../changesets/platform/0061-attome-service-supplier-sla.json"
        ),
    },
    PlatformChangeset {
        file: "0062-attome-sales-scoring.json",
        name: "attome-sales-scoring",
        json: include_str!("../../../../../changesets/platform/0062-attome-sales-scoring.json"),
    },
    PlatformChangeset {
        file: "0063-attome-project-signoff.json",
        name: "attome-project-signoff",
        json: include_str!("../../../../../changesets/platform/0063-attome-project-signoff.json"),
    },
    PlatformChangeset {
        file: "0064-attome-ai-collections-review.json",
        name: "attome-ai-collections-review",
        json: include_str!(
            "../../../../../changesets/platform/0064-attome-ai-collections-review.json"
        ),
    },
    PlatformChangeset {
        file: "0065-attome-ai-service-agent.json",
        name: "attome-ai-service-agent",
        json: include_str!("../../../../../changesets/platform/0065-attome-ai-service-agent.json"),
    },
    PlatformChangeset {
        file: "0066-attome-ai-lead-agent.json",
        name: "attome-ai-lead-agent",
        json: include_str!("../../../../../changesets/platform/0066-attome-ai-lead-agent.json"),
    },
    PlatformChangeset {
        file: "0067-attome-ai-inbox-agent.json",
        name: "attome-ai-inbox-agent",
        json: include_str!("../../../../../changesets/platform/0067-attome-ai-inbox-agent.json"),
    },
    PlatformChangeset {
        file: "0068-attome-ai-ops-agent.json",
        name: "attome-ai-ops-agent",
        json: include_str!("../../../../../changesets/platform/0068-attome-ai-ops-agent.json"),
    },
    PlatformChangeset {
        file: "0069-attome-dashboard-decision-outcomes.json",
        name: "attome-dashboard-decision-outcomes",
        json: include_str!(
            "../../../../../changesets/platform/0069-attome-dashboard-decision-outcomes.json"
        ),
    },
    PlatformChangeset {
        file: "0070-attome-records-bulk-quiet.json",
        name: "attome-records-bulk-quiet",
        json: include_str!(
            "../../../../../changesets/platform/0070-attome-records-bulk-quiet.json"
        ),
    },
    PlatformChangeset {
        file: "0071-attome-security-admin-areas.json",
        name: "attome-security-admin-areas",
        json: include_str!(
            "../../../../../changesets/platform/0071-attome-security-admin-areas.json"
        ),
    },
    PlatformChangeset {
        file: "0072-attome-security-company-walls.json",
        name: "attome-security-company-walls",
        json: include_str!(
            "../../../../../changesets/platform/0072-attome-security-company-walls.json"
        ),
    },
    PlatformChangeset {
        file: "0073-attome-ops.json",
        name: "attome-ops",
        json: include_str!("../../../../../changesets/platform/0073-attome-ops.json"),
    },
    PlatformChangeset {
        file: "0074-attome-dashboard-variable-expression.json",
        name: "attome-dashboard-variable-expression",
        json: include_str!(
            "../../../../../changesets/platform/0074-attome-dashboard-variable-expression.json"
        ),
    },
    PlatformChangeset {
        file: "0075-attome-project-queue.json",
        name: "attome-project-queue",
        json: include_str!("../../../../../changesets/platform/0075-attome-project-queue.json"),
    },
    PlatformChangeset {
        file: "0076-attome-service-queue-skills.json",
        name: "attome-service-queue-skills",
        json: include_str!(
            "../../../../../changesets/platform/0076-attome-service-queue-skills.json"
        ),
    },
    PlatformChangeset {
        file: "0077-attome-project-queue-alerts.json",
        name: "attome-project-queue-alerts",
        json: include_str!(
            "../../../../../changesets/platform/0077-attome-project-queue-alerts.json"
        ),
    },
    PlatformChangeset {
        file: "0078-attome-service-router.json",
        name: "attome-service-router",
        json: include_str!("../../../../../changesets/platform/0078-attome-service-router.json"),
    },
    PlatformChangeset {
        file: "0079-attome-omnichannel-social-profile.json",
        name: "attome-omnichannel-social-profile",
        json: include_str!(
            "../../../../../changesets/platform/0079-attome-omnichannel-social-profile.json"
        ),
    },
    PlatformChangeset {
        file: "0080-attome-records-polymorphic-children.json",
        name: "attome-records-polymorphic-children",
        json: include_str!(
            "../../../../../changesets/platform/0080-attome-records-polymorphic-children.json"
        ),
    },
    PlatformChangeset {
        file: "0081-attome-report-sql-authoring.json",
        name: "attome-report-sql-authoring",
        json: include_str!(
            "../../../../../changesets/platform/0081-attome-report-sql-authoring.json"
        ),
    },
    PlatformChangeset {
        file: "0082-attome-document-polymorphic.json",
        name: "attome-document-polymorphic",
        json: include_str!(
            "../../../../../changesets/platform/0082-attome-document-polymorphic.json"
        ),
    },
    PlatformChangeset {
        file: "0083-attome-default-list-views.json",
        name: "attome-default-list-views",
        json: include_str!(
            "../../../../../changesets/platform/0083-attome-default-list-views.json"
        ),
    },
    PlatformChangeset {
        file: "0084-attome-webcrawl-item-versions.json",
        name: "attome-webcrawl-item-versions",
        json: include_str!(
            "../../../../../changesets/platform/0084-attome-webcrawl-item-versions.json"
        ),
    },
    PlatformChangeset {
        file: "0085-attome-service-case-links.json",
        name: "attome-service-case-links",
        json: include_str!(
            "../../../../../changesets/platform/0085-attome-service-case-links.json"
        ),
    },
    PlatformChangeset {
        file: "0086-attome-portal-service-user.json",
        name: "attome-portal-service-user",
        json: include_str!(
            "../../../../../changesets/platform/0086-attome-portal-service-user.json"
        ),
    },
    PlatformChangeset {
        file: "0087-attome-work-item.json",
        name: "attome-work-item",
        json: include_str!("../../../../../changesets/platform/0087-attome-work-item.json"),
    },
    PlatformChangeset {
        file: "0088-attome-service-ticket-work-item.json",
        name: "attome-service-ticket-work-item",
        json: include_str!(
            "../../../../../changesets/platform/0088-attome-service-ticket-work-item.json"
        ),
    },
    PlatformChangeset {
        file: "0089-attome-callintel-trends.json",
        name: "attome-callintel-trends",
        json: include_str!("../../../../../changesets/platform/0089-attome-callintel-trends.json"),
    },
    PlatformChangeset {
        file: "0090-attome-service-quality-review.json",
        name: "attome-service-quality-review",
        json: include_str!(
            "../../../../../changesets/platform/0090-attome-service-quality-review.json"
        ),
    },
    PlatformChangeset {
        file: "0091-attome-develop.json",
        name: "attome-develop",
        json: include_str!("../../../../../changesets/platform/0091-attome-develop.json"),
    },
    PlatformChangeset {
        file: "0092-attome-ai-agent-principal.json",
        name: "attome-ai-agent-principal",
        json: include_str!(
            "../../../../../changesets/platform/0092-attome-ai-agent-principal.json"
        ),
    },
    PlatformChangeset {
        file: "0093-attome-service-resolution-article.json",
        name: "attome-service-resolution-article",
        json: include_str!(
            "../../../../../changesets/platform/0093-attome-service-resolution-article.json"
        ),
    },
    PlatformChangeset {
        file: "0094-attome-service-queue-claim-report.json",
        name: "attome-service-queue-claim-report",
        json: include_str!(
            "../../../../../changesets/platform/0094-attome-service-queue-claim-report.json"
        ),
    },
    PlatformChangeset {
        file: "0095-attome-callintel-trends-queryspec.json",
        name: "attome-callintel-trends-queryspec",
        json: include_str!(
            "../../../../../changesets/platform/0095-attome-callintel-trends-queryspec.json"
        ),
    },
    PlatformChangeset {
        file: "0096-attome-service-kpi-queryspec.json",
        name: "attome-service-kpi-queryspec",
        json: include_str!(
            "../../../../../changesets/platform/0096-attome-service-kpi-queryspec.json"
        ),
    },
    PlatformChangeset {
        file: "0097-attome-service-ticket-numbers.json",
        name: "attome-service-ticket-numbers",
        json: include_str!(
            "../../../../../changesets/platform/0097-attome-service-ticket-numbers.json"
        ),
    },
    PlatformChangeset {
        file: "0098-attome-list-columns.json",
        name: "attome-list-columns",
        json: include_str!("../../../../../changesets/platform/0098-attome-list-columns.json"),
    },
    PlatformChangeset {
        file: "0099-attome-message-sender.json",
        name: "attome-message-sender",
        json: include_str!("../../../../../changesets/platform/0099-attome-message-sender.json"),
    },
];

#[cfg(test)]
mod tests {
    use super::*;

    /// `PLATFORM_CHANGESETS` names every `changesets/platform/*.json`, once,
    /// in folder order.
    #[test]
    fn the_compiled_list_equals_the_folder() {
        let dir =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../changesets/platform");
        let mut on_disk: Vec<String> = std::fs::read_dir(&dir)
            .expect("changesets/platform/ is readable")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".json"))
            .collect();
        on_disk.sort();
        let compiled: Vec<String> = PLATFORM_CHANGESETS
            .iter()
            .map(|c| c.file.to_owned())
            .collect();
        assert_eq!(compiled, on_disk);
    }
}
