# Documentation

## Guides

- [Install](content/install.md): Linux, Windows, PostgreSQL in Docker, and the first steps after.
- [Admin](content/admin.md): people and access, settings, health, records and compliance.
- [Builder](content/builder.md): entities and fields, model objects, rules and flows, packs.
- [Developer](content/developer.md): the API, and building from source.
- [Extension](content/extension.md): packs, agents, integrations, web forms, branding.
- [The phone app, for administrators](mobile-app.md): connecting phones, devices and remote wipe,
  managed phones, branded apps.
- [Extension developer guide](content/extensions/README.md): code that runs in the server: record hooks,
  jobs and webhook handlers in Rust, with testing, publishing and the compatibility promise.
- [Partners](content/partners/README.md): the partner programme, its tiers and the implementation methodology.
- [Trust centre](content/trust/README.md): certifications and reports, and who operates each security control per hosting profile.
- [Upgrade](content/upgrade.md): upgrading and rolling back.
- [Learning paths](content/learn/README.md): four paths with exercises and answer checks on a local Solo install.

## Reference

- [Architecture](architecture.md)
- [Rollup fields](rollups.md): values computed from related records, fast and exact modes, backfill, the nightly heal and explaining a value.
- [Time travel](time-travel.md): keeping every earlier version of an entity's records, reading a record as it was and putting a version back.
- [High-volume entities](high-volume-entities.md): entities partitioned by month for many records, their required date window and what they do not take.
- [Master data](master-data.md): master entities, contributions, survivorship by source system, golden records, stewards, cross-references and distribution.
- [Flow designer](flow-designer.md): building flows on the canvas, typed connections checked while dragging, groups, notes and sub-flows.
- [Dashboard drill-down and explain](dashboard-drill.md): the records behind a number, parity, drill levels, drill-through, comparing periods and explanations in words.
- [Metadata layers](metadata-layers.md): the platform, app and customer layers, upgrade conflicts, resets, reserved names, locks and retiring `is_customized`.
- [The access model](access-model.md): privileges, levels per operation, child units, permission sets, sharing rules, masked fields, conflict rules and explaining access.
- [Secrets in the configuration](secrets.md): placeholders, environment variables, secret files, AWS Secrets Manager or Azure Key Vault read once at start, key rings and the rotation runbook.
- [Built-in edge](edge.md): TLS from files or ACME, HTTP/3, what the edge refuses before authentication and the route-policy extensions.
- [Agents](agents.md): what agents may do, their tools, delegation and safety.
- [Identity brokers](identity-brokers.md): signing in with a SAML-only identity provider through Entra ID, Okta, AD FS or Keycloak over OpenID Connect.
- [Hijri calendar](hijri.md): Umm al-Qura dates, corrections, grouping, autonumbers and holidays.
- [Duplicate rules](duplicates.md): comparators, what saving a duplicate does, scans, merges and undo.
- [OData feed](odata.md): reading records live from Excel and Power BI.
- [Reporting tools](content/bi/README.md): connecting Power BI, Excel and Metabase, with starter queries.
- [Data catalogue](data-catalog.md): the asset index, who sees what, search, descriptions, access requests, usage, the personal data map, agent tools and the export.
- [Record timeline](record-timeline.md): what a record's timeline shows, who sees what, related records, filters, pins and the panel.
- [Delta tokens](delta-tokens.md): keeping a copy of a list up to date with only what changed.
- [Change data capture](change-data-capture.md): change-stream subscriptions, erasure and schema events, a first copy without gaps, resync and consumer health.
- [Marketing profiles](marketing-profiles.md): profile events and traits, identity links and their conflicts, attribution of won deals, and campaign members from a list.
- [Marketing lists and segments](marketing-segments.md): static lists and segments, combinations, refresh modes and live eligibility, counts after consent, explanations, history, and the wide-access grant.
- [Marketing nurture](marketing-nurture.md): programmes, tracks and content, the drip and why it is scheduler-driven, the switches, hand-off to sales and its SLA, and the agent tools.
- [Marketing journeys](marketing-journeys.md): entry sources, admission, steps and their rules, versions, counts, a person's path and erasure.
- [Forms on your website](marketing-forms.md): setting up a marketing form, what it asks and records, the code for the page, and what is refused.
- [Consent](consent.md): what people allow you to send them, the rule every sender asks, how a consent gets in and
  where it is shown.
- [Website tracking](marketing-tracking.md): the flags, setting up a site and its embed code, consent, collection and its limits, known visitors and alerts, likely company, the tracking screen, retention and erasure.
- [Marketing email deliverability](marketing-deliverability.md): the dashboard, the pre-send check, alerts, sunset, blocklists, reputation and DMARC reports, and what is off by default.
- [Device sign-in](device-sign-in.md): the CLI and the mail add-ins signing a person in with the RFC 8628 device grant, approved from a signed-in browser.
- [Pages](pages.md): component pages, their bindings to views, queries, entities and the record, and an entity's record page such as the crm pack's Account 360.
- [SQL reports](sql-reports.md): report authors writing SQL that reads only what they can read, and how PostgreSQL keeps it so.
- [SQL gateway](sql-gateway.md): BI tools connecting over the PostgreSQL wire protocol with an API key, every query through the secured SQL runner; off by default.
- [Packages](packages.md): building, signing, publishing and installing packages with `attome package`.
- [Partners](partners.md): deal registration conflicts, decisions, protection and lapse.
- [Polymorphic lookups](polymorphic-lookups.md): fields that point at a record of several entities, their targets and per-target delete rules.
- [Metrics](metrics.md): building a metric from its parts, periods and calendars, dimensions, status bands, KPI trees, versions, backfill, cascading targets, who sees what, scorecards and the drafting actions.
- [Printing labels](labels.md): QR and Code 128 codes in a document template, and one PDF of labels for up to 500 records.
- [The portal shop](portal-shop.md): what is on sale to a portal member, the cart, checkout into a draft order and approval above a limit.
- [Subscriptions](subscriptions.md): the routes, how charges become invoices, the renewal, trial and portal settings, and the open points.
- [Subscriptions on the portal](billing-portal.md): what a portal user sees of their account's subscriptions, open invoices and saved payment methods, and what they cannot change yet.
- [Telling customers where their order is](fulfilment-customer-updates.md): consent-checked order updates by email and text, their templates, and the portal's where-is-my-order route.
- [Delivery by your own drivers](fulfilment-delivery.md): out for delivery, delivery codes, proof, cash on delivery, and where an order ships from (sourcing rules and the override).
- [Data lineage](lineage.md): the graph of what uses what, impact before a field change, hand-documented links and the OpenLineage export.
- [Imports and exports](imports-and-exports.md): import jobs (upload, dry run, apply, undo, error file, policy, recurring sources, agent tools) and exports (CSV, XLSX, JSON, Parquet, parts, labels).
- [Moving from another system](moving-from-another-system.md): records of Salesforce, Dynamics 365, HubSpot, Zoho CRM or Odoo with their links, files and owners: connecting it, saying where everything goes, loads, comparing and taking back.
- [Data profiling](data-profiling.md): what a profile measures, masking, personal-data proposals, drift and schedules.
- [Data governance](data-governance.md): domains, governance roles, policies and exceptions, the steward inbox, governed change, certification and coverage.
- [Personal data requests](personal-data-requests.md): what a person may ask about their data, finding it, copies, erasure, restriction and deadlines.
- [Legal holds](legal-holds.md): what a hold keeps, the people asked to keep it, and what happens when it ends.
- [Data quality](data-quality.md): dimensions, measure-only rules, targets, issues and their owners, fixes and alerts.
- [Data enrichment](enrichment.md): proposals with provenance, budgets, and the free sources (commercial register, National Address, the company website).
- [Arabic page paths: the link-preview check](content/seo-arabic-preview-check.md): the manual WhatsApp, X and LinkedIn check that keeps `content.seo_arabic_paths` off until it passes.
- [Scanning](scanning.md): scannable fields, GS1 codes, finding records by code, scan actions and the deep-link rule.
- [Offline use](offline.md): offline profiles, what a device gets and never gets, remote wipe and the device view.
- [Virtual entities](virtual-entities.md): entities whose rows live elsewhere, served by a provider, with entity-level access.
- [Leaving Attome: the clean exit](clean-exit.md): every record, file and the audit log in open formats, then deletion after two approvals, with a signed certificate.
- [Packs: manifests, levels and the quality bar](pack-quality-bar.md): `pack.json`, the seven things a pack is judged on, and what each level needs.
- [Predictive models](predictive-models.md): a model from a definition over any entity, trained on closed history and scored nightly with its top factors.
- [State models](state-models.md): transition actions and automatic transitions (conditions checked after each write and daily).
- [Sales sequences](sequences.md): the sequence kind, exits on reply, meeting or stage change, the sending window in the contact's time zone, and enrolling contacts.
- [Deal teams and splits](deal-teams.md): team members, revenue and overlay splits, won deals and leavers.
- [Opportunity lines](opportunity-lines.md): lines and the product picker, pricing order, the deal's amount, schedules, quote sync, undo and the feature flags.
- [Web crawling into knowledge](web-crawling.md): crawled sites, their settings, crawls and the reasons they give, taking pages in as drafts or published, changes to review, watch-only sites and the safety rules.
- [Contracts](contracts.md): the repository, renewal reminders, drafting, the playbook, approval, negotiation and signature.
- [E-signature and the PDF seal](esign.md): envelopes, the completion certificate, and the PAdES seal of completed PDFs with the deployment's certificate.
- [Procurement](procurement.md): requisitions, orders, receipts, vendor bills, budget checks and scorecards.
- [Call analysis](call-analysis.md): what is analysed after a recorded call, the redacted copy it reads, speaker roles, and what makes a call skipped.
- [Revenue recognition policy](revenue-recognition.md): every revenue setting, the SSP order, change treatments and the close, for finance and auditors.
- [The monthly revenue close](revenue-close.md): closing a month, its approval and posting.
- [Revenue contract changes](revenue-contract-changes.md): previewing and applying an amendment, change order or credit note by its IFRS 15 treatment.
- [Invoicing](invoicing.md): drafts, issue and numbering, notes, the invoice document, statements, ageing and write-offs.
- [Workforce](workforce.md): planning groups, staffing, schedule builds, self-service, swaps and intraday offers.
- [Rule language functions](rule-language.md): language versions and the functions V2 adds.
- [Data layer](data-layer.md): pools, statement classes, retry, locks, query tags, read-your-writes and the censuses.
- [Caching](caching.md): adding a cache with a CacheSpec and TieredCache, partitions, sensitivity, failure, dependencies, warm start, quotas and purging.
- [Metadata versions](metadata-versions.md): how a publish reaches every node, the version header, readiness, pins and rollback.
- [Background jobs](jobs.md): registering a job type, schedules and batch jobs with checkpoints, progress and cancel.
- [Slow statements](slow-queries.md): turning on pg_stat_statements and auto_explain, reading query tags and plans.
- [Backup](backup.md), [Recovery drills](drills.md), [Versions and support](versions-and-support.md), [API versions](api-versions.md), [API workflows (Arazzo)](api/arazzo/), [Model servers](model-servers.md)
- [Release](release.md), [Release signing](release-signing.md), [SLOs](slo.md), [Testing](testing.md), [Build machine](build-machine.md)
- `evidence/`: dated measurements (latency, memory, AI quality) that releases are checked against.

## Building the documentation site

```sh
node scripts/docs-build.mjs        # target/docs-site/<version>/en and /ar, with the API reference
node --test scripts/docs-build.test.mjs
```

The site is static HTML, one folder per version (from `Cargo.toml`, or `--version`), in English and
Arabic (right to left). An Arabic page is the same path under `docs/ar/`; until it exists the Arabic
site shows the English page with a note. The API reference is generated from `openapi.json`.
`--out <dir>` keeps several versions side by side; `versions.json` lists them.
