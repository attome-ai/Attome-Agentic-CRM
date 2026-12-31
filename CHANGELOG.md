# Changelog

Every release lists what changed for administrators, users and developers. A breaking change to
`/api/v1` (a removed or renamed route, a removed response status or field, a newly required request
field, a changed type) is named under `### Breaking` in the `[Unreleased]` section in the same change
that makes it; the release gate's contract step refuses a release that breaks the API silently.

## [Unreleased]

### Breaking
- The price of one piece keeps up to six decimals (`docs/money.md`): SAR 0.045 each is SAR 4,500 for 100,000, and no
  longer 5,000. The unit prices of order, deal, invoice and subscription lines and the prices of price lists have the new
  option `decimals` for it; what a line comes to is rounded to the currency as before.
- `ScanService` of `@attome/base/scan` has no `stop()`: unsubscribing from `startCamera` releases the camera it opened, and
  no other. `EntityService.bulkCreate` gave way to `saveEach`, which answers for each record.
- `forecast_cell.adjusted_amount` is empty until somebody changes the amount. It was a copy of `pipeline_amount`, and the
  forecast never followed a deal again. Read the forecast as `adjusted_amount`, else `pipeline_amount`; `null` gives an
  amount back to the deals. The query "Sales: Forecast by Category" counts each deal once, for the one open period that
  today is in, and has no column `quota` any more.
- A confirmed order keeps its shipping cost and its billing rule, and an issued invoice its `source` (422).
- Merging two quotes, orders or invoices moves lines only between two drafts in the same currency; anything else is a
  422. A sent quote or an issued invoice took the lines of the other one, and its total stayed.
- `POST /api/v1/catalog/access-requests/{id}/decide` refuses to grant a request of one's own (422), except to a full
  administrator, and each request in the list says with `can_grant` whether the caller may give it. The owner of a data
  domain could give themselves a role that way.
- `@attome/xrm`: `RecordChangeNotifier` moved from `@attome/xrm/core/entity/fields` to `@attome/xrm/core/entity/data`,
  and its `created` names the record type with the id.
- The basket of the portal shop refuses a product beyond the hundredth (422); it left it out without a word.
- `@attome/xrm/portal/store` no longer exports `cents`, `fromCents` and `basketTotal`: a `StoreBasket` says itself what it
  comes to (`total`, `net`, `amount`), and `lineTotal` takes the decimals of the currency.
- A phone call is the kind of activity `phone_call` everywhere. The CRM pack had its own word, `call`, and with it the
  server's phone features could not write a call down.
- `POST /api/v1/{entity}/{id}/communications/{comm_id}/reply` answers emails and messages between colleagues. For a text
  or a chat message it is a 422 now; the answer was stored as sent before and reached nobody.
- `@attome/xrm`: `EmailComposerComponent` is now `EmailFormComponent` of `@attome/xrm/core/entity/record-activity`,
  `RecordTimelineService.logActivity` gave way to `Activities` there, and `RecordTimelinePanelComponent` has no output
  `reply`, because the answer is written in the timeline itself.
- `@attome/xrm/offline` no longer exports `ConflictDialogComponent`, `conflictRows`, `resolvedOp`, `ConflictRow`,
  `SyncErrorsPanelComponent` and `errorLink`: a clash is settled in the forms' own dialog. `SyncService` has `send` and
  `drop` in place of `dismiss`.
- `@attome/xrm/sales` no longer exports `valueLines`, `MatchRow` and `ConvertMode`, and `convertBody` takes the choices
  as one object.
- `ChatService.createFlowDraft` of `@attome/xrm/ai/chat` answers `{ flow, version }` instead of the flow's id.
- The server works out what a line of a quote, an order or an invoice costs. A line saved without a price gets
  the customer's or the price list's (422 `no_price` on `unit_price` when there is none), and `line_total`,
  `tax_amount`, `vat_rate` and `vat_amount` are replaced whatever is sent. The document's totals follow its
  lines, also after one is deleted or restored. Lines are added, changed and deleted only while the document is
  a draft (422 afterwards), a quote without lines is not sent, and an issued invoice is not deleted. An order that
  came with a `source`, an invoice mirrored from another system and what an import loads keep their amounts.
- A checkout of the portal shop answers the `total` with VAT, and `commerce.approval_limit` is compared with that.
- One rule decides whether a person may be contacted, and it reads the consent ledger only (`docs/consent.md`). A
  consent record without the record it is about no longer opens anything. Consents that signed-in people wrote down
  before are brought into the ledger by the daily retention job; until it has run, nothing is sent because of them.
- `POST /api/v1/consents/withdraw`: `regarding_id` is a UUID, it comes together with `regarding_entity`, and a record
  the caller cannot read answers 404. The answers of the preference page list the five channels and no longer `any`;
  a change may still name `any`.
- Pages people work on no longer stand under Administration, and the old addresses are gone. The same
  address without `admin/` now opens `/xrm/service/…` (new request, dispatch, workspace, catalogue, triage,
  queues, on call, handoffs), `/xrm/project/…` (booking, timesheets), `/xrm/resources/capacity`,
  `/xrm/calls/:id`, `/xrm/sales/{org-chart,committee-map,dialer}/:id`, `/xrm/contract/compare/:id`
  and `/xrm/device`. A contract change and a marketing form are opened like every other record, at
  `/xrm/entity/contract_change/form?id=` and `/xrm/entity/marketing_form/form?id=`. Also moved: an approval request to
  `/xrm/my-work/approvals/:id`, a person's own access to `/xrm/me/access`, their two-step sign-in to
  `/xrm/me/security`, a custom page to `/xrm/pages/:id`, a role's form to `/xrm/entity/role/form`. A
  portal's shop and community are places in the portal: `/p/{portal}/shop` and `/p/{portal}/community` (were
  `/shop/{portal}` and `/community/{portal}`). The project console is part of the project's own page.
- `/xrm/dashboard/page/editor` and `PageEditorComponent` are gone: a dashboard has one designer,
  `/xrm/dashboard/{id}/design` (`?page=` opens a page).
- Old addresses that only led on to another page are gone: `/admin/release-reports` with `/{id}`,
  `/xrm/admin/entities/{id}` and `/xrm/admin/workflow/definitions`.
- `@attome/xrm` exports that are gone because nothing stood behind them any more or one shared part took
  their place: `ListBase` with the entry `core/generic/base`, `RelationshipGridComponent` with its entry,
  `PolymorphicLookupComponent`, `BulkTagComponent`, `RecordTypePickerComponent`,
  `RecordAccessActionsComponent`, `TagsPanelComponent`, `MyApprovalsPageComponent` (now
  `@attome/xrm/shell/my-work`), `MetricListComponent`, `MetricScorecardComponent`,
  `TargetSpreadDialogComponent`, `ProjectDetailPageComponent`, `ProjectListComponent`,
  `WorkflowDefinitionListComponent`, `LeadBulkComponent`, `OmniSearchComponent`, `AppMenuComponent`,
  `ModelTestsPreviewComponent`, `PortalPageComponent`, `PolicyListComponent` (policies have the ordinary list),
  `ConsentAdminService` with `WithdrawConsentBody` and `ConsentRow`, `SharingPanelService` with its types,
  `InfoTipComponent`, and `SidebarPreferencesService`. The mention parts moved from `@attome/base` to the new entry `@attome/base/ui`. The
  pages of the data model and of Develop, with `dataModelEn` and `dataModelAr`, moved from `@attome/xrm/core/admin`
  to `@attome/xrm/core/admin/entity-metadata`.
- The people of a data domain are only its governance roles: `steward_ref` and `deputy_ref` are gone from
  `/api/v1/admin/governance/domains`, the domain report no longer has `steward_ref`, `deputy_ref`,
  `open_issues` and `last_review_date`, and a catalogue asset names the `stewards` of its domain. Two
  domains cannot share a name.
- `GET /api/v1/admin/changes` answers `actor_id`, `name`, `entity`, `action`, `version` and `changes`
  instead of `actor` and `description`, and its kind `license` is now `modules`.
- `GET /api/v1/admin/license/modules` no longer answers `projects` and `licensed`.
- A theme whose text has a contrast below 4.5:1 cannot be published.
- Data quality: `POST /api/v1/admin/data/quality/issues/{id}/resolve` is gone (`PATCH` the problem instead),
  and `PUT /api/v1/admin/data/quality/targets/{entity}` replaces the whole target. An item of `GET
  /api/v1/governance/inbox` has `since` and `field`, a `due_at` that is a real date or null, and a plain
  `detail`.
- Lineage: `at` is a time, and `GET /api/v1/lineage/compare` takes `since` and `until` and answers one list,
  `changes`; `graph_version` is gone, and `reads_personal` is now `personal`.
- The data catalogue is one list, `/api/v1/catalog/assets`; `/api/v1/catalog/entities*` are gone. An asset
  has its `fields`, and its `lineage` is one row for each definition; the personal data map answers
  `used_by` and `label`; assets of the kind `report` are saved reports only. Access can be asked for only
  what the catalogue shows. A field with a confirmed sensitivity label is not named to people without access
  to it, and a profile shows only the fields a person may read in bulk.
- Personal data requests: `POST /api/v1/admin/dsr/requests/{id}/rectify` is gone (`POST .../close` ends any
  request), `evidence_ref` is out of the answers, and `block_reason` is only the name of the matter. An
  erasure now empties the records it covers for good, also those in the recycle bin, and refuses the
  accounts people sign in with (422): close those where accounts are managed. It refuses record types that never
  change once they are saved (messages, posted entries, the audit log) as well.
- Imports: the mapping option `create_missing` is now `ignore_missing_links`, which is what it did. A move from
  another system (`source_kind` `connector`) has no `target_entity`, and the `problems` of its mapping are
  records with a `code` instead of English sentences.
- Crawled sites: their pages are `/xrm/admin/webcrawl/sites` and `/xrm/admin/webcrawl/sites/{id}`.
  `PATCH /api/v1/webcrawl/targets/{id}/pages/selection`, `is_selected` and the setting `audience`, which never
  had an effect, are gone. The reasons in `last_error`, a run's `error` and a page's `fault` are codes; a site's
  `row_version` counts only changes of its settings; and with crawling switched off, adding or reading a site
  answers `503 feature_unavailable` instead of 403.
- Webhooks: an empty list in `filter_entity_logicalnames`, `filter_operations` or `filter_event_names` of an
  event subscription (`/api/v1/admin/events/subscriptions`) now takes that filter away; it used to match nothing.
- `/xrm/admin/security` and `/xrm/admin/security/organizations` are gone: the menu lists every page, and
  organizations have an ordinary list. A web portal, a webhook, a permission set, a field profile and an access
  review each open at `?id=` of their list's address.
- `@attome/base` exports `refusalCode` instead of `CHANGESET_REFUSAL_CODES`, `changesetRefusalCode` and
  `ChangesetRefusalCode`: any refusal that starts with a code carries it in `ApiError.code`. The parts and services
  of the old security, integration client, webhook, WhatsApp, web portal and audit search pages are no longer
  exported from `@attome/xrm`.
- The search page is `/xrm/search` (was `/xrm/admin/search`); its words, record type and way of reading stand in
  the address (`?q=&type=&ask=1`). `@attome/xrm/search` no longer exports `formatTotal`, `matchQuality`,
  `MatchQuality` and `SearchTotal`, and `SearchAnswer` takes the place of `AskingSearchResponse`.
- A flow run has one page, `/xrm/admin/workflow/instances/{id}`; its address with `/graph` is gone. The parts and
  types of the old run and template pages (`WorkflowInstanceListComponent`, `WorkflowInstanceDetailComponent`,
  `WorkflowRunViewComponent`, `WorkflowTemplateGalleryComponent`, `InstanceListItem`, `InstanceDetail`,
  `NodeRunSummary`) are no longer exported from `@attome/xrm/workflow`, nor those of the old web page list and
  editor and of the old search topics page from `@attome/xrm/content`.
- A flow has one designer, at `/xrm/admin/workflow/definitions/{id}/versions/{version}`; the classic editor that stood
  there and the address with `/design` are gone. `@attome/xrm/workflow` no longer exports `WorkflowGraphEditorComponent`,
  `paletteMatches`, `placedGraph`, `NODE_TYPES`, `nodeTypeSpec`, `NODE_CONFIG_SCHEMA`, `nodeConfigFields`,
  `schemaFields` and their types, and `@attome/xrm/canvas` no longer the parts its drawing is made of (`CARD`,
  `cardHeight`, `droppableInputs`, `ensureLists`, `freshId`, `groupBox`, `moveNodeCommand`, `portPoint`, `reaches`,
  `removeNodeCommands`, `wireMiddle`, `wirePath`).
- The agent designer's component is exported from `@attome/xrm/ai` (was `@attome/xrm/model`). The parts of the old
  AI pages are no longer exported from `@attome/xrm/ai`.
- A search that asks for a number (`how many open tickets`) returns the records it matches beside
  `route_hint`; it returned an empty page. `route_hint.tool` is now `query.execute`: `query_records`,
  the name it gave, was never a tool.
- An agent has one search tool. The tool list, the assistant's and that of `/api/v1/mcp`, has
  `search.records` and no longer `search.knowledge`, `search.parse_filter` and `search.answer_records`
  beside it; they still run when they are called by name. A result of `search.records` for an agent has
  the passages that matched in place of `score`, `matched_legs` and `impression_id`, and published
  articles in `articles` (`docs/agents.md`).
- `@attome/xrm/search` and `@attome/xrm/search/omni` no longer export `isRelaxed`. The search answer
  says it itself: `relaxed` is `true` when no record has the whole query and the results are the closest.
- Configuration has one way in, the changeset engine; the bundle apply path is gone. Removed: `POST /api/v1/admin/metadata/import`, `/api/v1/admin/metadata/bundles*` (ledger, rollback) and the Bundles screen, `attome config diff|rollback`, and `attome promote`'s two-step bundle and draft import. Use `POST /api/v1/admin/metadata/changesets/from-configuration`, `/changesets/apply` and `/changesets/undo`, or `attome promote`, `attome promote undo` and `attome config push`. Packages install through `POST /api/v1/admin/packages/install`; `packages/{id}/uninstall` takes a `backup_ref`. `ChangeKind` `bundle` is now `changeset`.
- On the production profile a changeset apply names a backup the server knows (`POST /api/v1/admin/metadata/backups`): `backup_ref` is its id, and it is checked, not only present. Blocking customer tests always run there, and a plan is refused once the configuration changed after it.
- `platform-bundles/` is gone: `changesets/platform/*.json` is the one place the platform's own metadata is written.
- `rate_limit.pre_auth_rpm` defaults to 10,000 requests a minute per address (was 1,000), so an office behind one address no longer reaches it; the per-person and anonymous budgets are unchanged.
- A view that declares its columns returns only those (AA4-T8): `POST /api/v1/query/execute` with a `view_id`, or on an entity's default view, leaves out the entity's attributes that the view's query reads but the view does not show, and the list no longer offers them as extra columns. The system columns, the primary name, an amount's currency, the fields a column's link or the view's settings name, and the columns the query computes still come back; name any other attribute in `select`. A view with no declared columns is unchanged. Each view's query is now described once and reused until the view, its query or the entity changes.
- Entities whose pack ships their form open on it (A12-T5): `GET /api/v1/model/entities/{entity}/runtime-form` now answers the entity's own published main form (named after it, untargeted) when `forms.runtime_entities` names none, and its answer gains `source` (`setting` or `published`); the web app opens a `published` form only for an entity with no hand-written form, in the new `PlanFormComponent` (`@attome/xrm/core/entity/plan-form`) on the shared base form. The 30 hand-written forms those packs replace are deleted, and with them the entries `@attome/xrm/verticals/asset-management`, `customer-service` and `enterprise-architecture`; the crm account, contact and opportunity forms stay for their panels. `FormRendererComponent` loses its `creates` input and `ModelService.createRecord`: the renderer is the designer's preview only.
- `DashboardEmbedComponent` moved from `@attome/xrm/dashboard` to the new entry `@attome/xrm/dashboard/embed`, which loads the viewer only once there is a dashboard to show, so the home page's empty state renders without the viewer, the charts and the record form code (AA14-T6).
- `DuplicateBannerComponent`, `MergeDialogComponent` and `MergeUndoBarComponent` moved from `@attome/xrm/core/entity` to the new entry `@attome/xrm/core/entity/duplicates`, `Customer360Component` (with `SECTION_ROWS`, `sectionsFor` and its types) to `@attome/xrm/core/entity/customer-360`, `TeamRolesPanelComponent` to `@attome/xrm/core/entity/team-roles-panel` and `RelationshipGridComponent` to `@attome/xrm/core/entity/relationship-grid`; `duplicateWarningsOf` and `DuplicateNotice` now live in `@attome/xrm/core/entity/data` (still re-exported by the barrel). The base form defers the duplicate banner, and the account and contact forms the 360 panel, so a record form's first render downloads none of them (AA14-T6).
- `EntityListComponent` (with `resolveRouteTemplate`), `BulkTagComponent`, `ImageThumbComponent`, `RecordTypePickerComponent` and `RecordTypeOption` moved from `@attome/xrm/core/entity` and `@attome/xrm/core/entity/kit` to the new entry `@attome/xrm/core/entity/list`, so a record form, which uses the kit's shared widgets, no longer downloads the record list (AA14-T6). `@attome/xrm/core/entity/kit` now also exports `TagSuggestionItem`.
- `EntityListPageComponent` (and `CHART_VIEW_LOADER`, `RenderedViewKind`) moved from `@attome/xrm/core/entity/dispatcher` to the new entry `@attome/xrm/core/entity/list-page`; the entity router imports it only on a list URL, so a record form no longer downloads the record list (AA14-T6).
- The record tabs' panels moved from `@attome/xrm/core/entity` to the new entry `@attome/xrm/core/entity/tabs`: `ActivitiesPanelComponent` (new export), `CommunicationsPanelComponent`, `EmailComposerComponent`, `ConsentPanelComponent`, `ConsentAdminService` (and `ConsentRow`, `WithdrawConsentBody`), `DocumentFolderBrowserComponent`, `DocumentsPageComponent`, `NotesPanelComponent`, `RelatedGridComponent` (and its filter types), `RelationshipExplorerComponent` (and its graph types) and `TagsPanelComponent`. `RecordTabPanelsComponent` stays in `@attome/xrm/core/entity` and loads each panel in an `@defer` block, so a record form's first download no longer carries them (AA14-T6). `XrmFormTabDef`, `recordTabDefs` and the tab ids are now defined in `@attome/xrm/core/entity/data`; `@attome/xrm/core/entity` still exports them.
- `PersonalSettingsPageComponent` moved from `@attome/xrm/shell` to the new entry `@attome/xrm/shell/settings-page`, and `ImpersonationAccessPageComponent` to `@attome/xrm/shell/impersonation-access`, so the shell chunk every screen loads does not carry them (AA14-T6). `@attome/xrm/shell` now also exports `PERSONAL_KEYS`, `PersonalKey` and the personal-settings class names.
- `DocumentsPageComponent` moved from `@attome/xrm/core/entity/dispatcher` to `@attome/xrm/core/entity`, and the record list and its widgets moved to the new entry `@attome/xrm/core/entity/kit`, and the business-rule interpreter to `@attome/xrm/core/entity/rules` (both re-exported by `@attome/xrm/core/entity`), so the record list no longer downloads the record form (AA14-T6).
- `@attome/base` no longer exports `IdlePreloading`; use `prefetchWhenIdle(load)`. The web app has no route preloader: Angular's preloader built every route's injector after the first navigation, and each route's `provideLayerCatalog` then downloaded its whole module (AA14-T6).
- `cache.backend = "memory"` is now refused at boot unless `ops.profile` is `solo` (AB5-T12): the
  in-process store is private to one node, so on the team, ha or scale profiles a second node would
  keep its own rate windows, nonces and revocations. Set `cache.backend = "redis"` there.
- The shipped KPI queries now answer through the QuerySpec engine (V2-D1808): the service queue
  metrics name their queue column `work_queue_ref` (was `queue_ref`), the call trend reports name
  their week `day` (the start of the week bucket, was `week`), and a sum or average over no rows is
  `null` rather than `0`. A dashboard widget or metric reading those columns by name needs the new
  name.
- Four portal lists answer the standard `PaginatedResponse` envelope (`items`, `total`, `page`,
  `page_size`) instead of a bare array (Z14-T7): `GET /{keyword}/api/v1/billing/subscriptions`,
  `.../billing/invoices/open`, `.../billing/payment-methods` and `.../partner/members` (at most 500).
- `dashboard_metric_definition.certified` and `certified_at` can no longer be set through the record
  API (P9-T11): a create may only send `certified: false`, an update naming either is a 422, and a
  new metric starts uncertified. Certify with `POST /api/v1/metrics/{id}/certify`, which needs
  `attome_metric.certify`.
- An activity has one date, one state, one description and one record it is about, also with the CRM pack: its
  fields `activity_date`, `is_completed`, `notes`, `regarding_entity` and `regarding_id` are retired, and `due_at`,
  `completed_at`, `status`, `description`, `entity_name` and `record_id` say it (every one of them was there twice,
  and what people filled in was not what the server read). The values of the retired fields stay in the database.
- `@attome/xrm/sales` no longer exports `LineGridComponent`, `LineDraft`, `draftTotal`, `lineTotal`, `formatMoney`,
  `minorUnits`, `TEAM_FLAG` and `SPLITS_FLAG`: `DealLinesComponent` is the tab with the lines of a deal.
- `FavouritesService` and its types moved from `@attome/xrm/shell` to `@attome/xrm/core/entity/data`. `toggle(what, label)`
  takes the place of `toggleRecord` and `add`, `holding(what)` that of `listWithRecord`, and `MAX_PINNED` is called
  `MAX_PINNED_FAVOURITES`.
- What is wrong with a line of a deal is refused with its field in `details` (codes `product_not_on_price_list`
  and `invalid`, still 422), and a line's discount in percent is 0 to 100. So is a state that needs a reason
  (a lead that is given up): `details` names the field of the reason, with the code `required` or `invalid`.
- A revenue contract goes by its `contract_ref` (it went by `source_id`, the id of an order), which now holds the
  number of the order, the name of the subscription, or the number of the invoice and its line.

### Added
- `GET /api/v1/consents/status` says with `restricted` that somebody asked that their data not be used, and an erasure
  with `copies_deleted` how many copies made for earlier requests it took away.
- `GET /api/v1/admin/dsr/requests/{id}/places` counts what one more field holds about the person who asks. A place that
  is added by hand to an erasure shows its records before anything is erased, and whoever has to approve the erasure
  reads how many records it empties. Both were told nothing about them before.
- The forecast knows its targets: a revenue target (`sales_quota`) for a time inside the period stands beside the person
  it is for, or beside the position with that id or name. What a team owns has a row of its own (`team:{id}`).
- `GET /api/v1/sales/price-lists/{id}/products` takes `product`, up to 200 ids separated by commas, and finds a part of a
  SKU with `q`.
- `GET /api/v1/people` finds a colleague by name or email, for every signed-in person. Whoever is kept to their own
  companies finds the people of those.
- The Communications tab says of every message whom it came from or went to and what became of it: delivered, opened,
  came back. Messages are read and emails answered there, and a draft, such as the assistant's, is read over and then
  sent or discarded. Who wrote a received message is kept with it (`communication.from_address`); a new message takes
  the `draft` it was written from, an answer its own `to` and `subject`, and `DELETE
  /api/v1/{entity}/{id}/communications/{comm_id}` discards a draft.
- The Activities tab begins with what is left to do, the most urgent first. A task, a call or a meeting is planned there,
  and a call is written down with how it ended and what comes next; the timeline has the same two forms.
- An analysed call opens on the call itself: its recording, what was said, the moments that stood out, the scorecard in
  the words of its questions, and the comments. `GET /api/v1/callintel/calls/{id}` sends `comments`, `may_confirm` and
  each answer's `question` for it.
- A lead can be linked to any account, contact or deal while it is converted, not only to those that look alike, and its
  page shows afterwards what it became. Whoever converted it can undo that for a day, also after leaving the page:
  `GET /api/v1/sales/leads/{id}/convert` names the conversion as `undoable`.
- `npm run check:links` reads the addresses in the guides and the browser tests too.
- An answer of the assistant shows the records, lists and sums behind it the way every page does: records as rows that
  lead to them, one amount for each name as bars, and the technical facts folded away.
- Products, quote lines and order lines have a VAT category, and the lines a VAT rate. `GET
  /api/v1/sales/products/{id}/price` answers what a product costs a customer today with its VAT, and `GET
  /api/v1/billing/vat-rates` the rate of each VAT category on a day.
- The Consent tab says for every purpose what somebody allows, by which way and since when, also when their company
  has withdrawn, and lists what was said with how it is known. A consent or a withdrawal is written down there, for one
  way or all of them, also from an earlier day. Records of somebody who cannot be written to or called have no such tab.
- The Sharing tab says who owns a record and what everybody it is shared with may do, each once, and shares it with a
  person or a team found in one field. Whoever looks after security asks there what one person may do with the record,
  and reads why in plain words and in their language.
- Staff can write down that somebody gave consent: `POST /api/v1/consents/grant`. Until now that took the right to write
  the protected address by hand. Granting and withdrawing take the day it was said (`occurred_at`), and need no
  `subject_reference` when they name the record. `GET /api/v1/consents/status` answers what a person allows today, for
  every purpose and channel, with the changes that led there.
- The control matrix lists the requirements of one regulation, each with the controls that meet it, and says how many are
  met and which are still open. It was a table with one column per requirement. A control shows the requirements it
  meets, and a requirement the controls that meet it. Policies have the ordinary list with its search and filters, and
  one of those that expire in the next 90 days.
- An account's menu opens its org chart and its statement, a deal's menu its buying committee; no page led to them
  before. A manager and an influence can be set without a mouse and taken back, people with nobody above or below them
  stand in rows, and the committee shows only who is on the deal and who is above them.
- A form can show the records of a related list as rows that are typed in the form and saved with it: `related`
  takes `fields`, `editable` and `totals`. A section can be `folded`: its name and what is in it, until it is opened.
- A quote, an order and an invoice are written on one page: customer and dates, the lines, the totals under them. A
  line starts with the price of its product, and the totals follow as they are typed.
- Quotes, orders and invoices have a button for each thing that can be done with them: send, accept, turn down, a new
  version, price again and make an order of a quote; confirm and cancel an order; issue, credit, cancel and a payment
  link for an invoice. They are shown to whoever may use them, and also found with Ctrl+K. A bar under the name shows
  how far a document is, from draft to accepted, fulfilled or paid; an accepted quote also whether its order is made,
  and its button then opens the order.
- A record opens with what matters first: a quote, an order or an invoice with its lines, and beside them who it is for,
  its terms, its payment and what happened last. A customer or a contact shows how many deals, tasks, unpaid invoices and
  assets are open, each with its first few. Under the name stands how many days are left until a record's deadline, as
  a warning when it is near or past.
- The lines of a deal are written like those of a quote: products by name from the deal's price list, the totals
  while they are typed, and one Save for the lines, the price list and the discount. `PUT
  /api/v1/sales/opportunities/{id}/lines` writes them together or, with one line that cannot be, not at all; the
  products of a price list are also found by a part of their SKU (`q`) or by their id (`product`).
- The timeline and the history of a record tell in words what happened, who did it and when.
- The tabs of a record say how many entries stand behind them. On a phone a page has a way back, its two most
  important buttons stay in sight, and a line of a document takes two rows instead of a table to push sideways.
- Every form has the same look: named sections with their fields in two to four columns, in the order people fill
  them in; what is seldom needed is folded. The forms of the packs follow it, and a lead starts with its qualification.
- What a note, a task, a call, a risk, a decision, a consent, a booking or an address is about is chosen in one box:
  first the kind of record, then its name. Lists, filters and changes to many records no longer ask for its id.
- The lists of deals, quotes, orders, invoices, products, accounts, contacts, leads, contracts, campaigns, assets and
  work orders open with chosen columns: the customer, the amount in its currency, the days that count and whose it is.
  So do those of activities, tickets, projects, people, vendors, competitors, dashboards and knowledge articles. The list of people
  leaves out the accounts of the system itself; they have the list "System accounts".
  For readers of both calendars a day stands there in the Gregorian one, and hovering shows both.
- A currency is chosen from the deployment's list, its own first, and a new record about money starts in that one.
- A payment link says whether it can be paid (`payable`), which needs a payment provider.
- Sales representatives and their managers may take a line off a draft quote or order wherever they may change it.
- A search page with every result (`/xrm/search`, also from the last line of the quick search): results by record
  type, recent and saved searches, and a question answered with its sources. Search settings say how search is doing
  and set up one record type in a panel, with fixed results chosen by name.
- AI status, switches, spend, live sessions, performance, work share and governance have new pages: what an agent
  did reads as sentences instead of codes, an agent, a tool or a whole place can be switched off on one page, and
  every figure opens what stands behind it. The agent designer tests an agent beside its instructions.
- Flow runs name the flow, its version, the record and why a run failed, and can be narrowed to one flow
  (`GET /api/v1/workflow/instances?definition_id=`). One page shows the steps of a run beside the drawing of the
  flow, with what went into each step and what came out. Flow templates say what they do and ask for what they need
  by name.
- Web pages have one designer: the page as visitors see it, its parts at the side, one button that saves everything,
  and a list of what is left to do before it can be published. The list shows the pages of a site as they belong
  together (`GET /api/v1/admin/content/pages?whole=true` answers all of them with their `parent_page_id`), a page can
  be kept as a template, and search topics and the robots.txt file of a site have a page of their own.
- The report builder shows the result while a report is put together, in words from the record type to the last
  filter, asks for the report's own questions beside it, keeps its chart in the address and shares a report with
  roles and teams. A list shows the reports a person may run: `GET /api/v1/queries/shared` answers `query_spec`,
  and an administrator gets every report made on the deployment.
- A marketing form is set up on its own record: the questions in the words visitors read, what they may agree to,
  how the form looks and the code for the website. See `docs/marketing-forms.md`.
- Workforce planning in one place: a week or a day of a planning group, swaps, the day against its plan, adherence
  and measures, with a menu on every shift; people see their week, their requests and offers under "My schedule".
- `GET /api/v1/ledger/revrec/changes/{id}` answers a contract change as it was worked out and whether it was
  applied; its page shows every month before and after. The record names the contract, its kind and its state.
- The recycle bin, tags, a deal's team and splits, an account plan's open products, website tracking, the call
  screen and the page that takes files shared from a phone were rewritten with the shared parts.
- Knowledge gaps, coverage and drafts lead to the article to write, name the article that answers a question and say
  whether articles are also found by their meaning.
- Access levels, roles, permission sets, role conflicts, role templates, field profiles, sign-in providers,
  sessions, two-step sign-in, access reviews and record shares have new pages: what a role may do stands in one
  table in words ("sees every record, changes their own"), an access review can be started, and a feature that is
  off says what it is good for and offers to switch it on. "User access" lists what one person may do and where
  it comes from; people see their own under "My access".
- Webhooks can be narrowed to record types and kinds of change, get a new signing secret and be deleted, and show
  every call with the answer. The page of a WhatsApp number shows the address and the word Meta asks for. The
  page of an integration client names what still keeps it from working, and where the other system has to go.
- Web portals: what a role may see is set up in one panel that starts with "the records of the person who is
  signed in" and says what everybody could see before it is saved. `GET /api/v1/admin/webportals/{id}/users`
  names each person's role (`role_id`).
- Audit search takes a person and a record by name, keeps its filters in the address, and explains what is in an
  evidence pack before it is made.
- Import in three steps, with the earlier imports below: the server names a file's columns with a few values and
  proposes the field for each, also for Excel files and Arabic headings (`stage_only`,
  `GET /api/v1/{entity}/imports/{id}/columns`); the encoding of a CSV file and the sheet of an Excel file can be
  chosen; `GET /api/v1/admin/imports` lists the imports of every record type. Moves from Salesforce, Dynamics 365,
  HubSpot, Zoho CRM and Odoo have pages of their own. See `docs/imports-and-exports.md` and
  `docs/moving-from-another-system.md`.
- Crawled sites have one page each: what every page says and where it stands, pages taken in as drafts or
  published at once, the site's changes beside our text, the crawls, and settings with suggested paths. New
  routes: `GET /api/v1/webcrawl/status`, `GET /api/v1/webcrawl/targets/{id}`, `.../pages/{page_id}` and
  `POST .../changes/{page_id}/keep`. See `docs/web-crawling.md`.
- Personal data requests find the person's data themselves: `GET /api/v1/admin/dsr/requests/{id}` names
  every field that holds the person's address, phone or identity number, with the records. Finished copies
  can be downloaded, and any request can be closed or turned down with a note. See
  `docs/personal-data-requests.md`.
- Legal holds: name the people to ask when placing one (`user_ids`), see how many confirmed it
  (`people_told`, `people_confirmed`) and find holds by part of the matter's name (`matter`). See
  `docs/legal-holds.md`.
- Data domains can sit under one another and be deleted once nothing belongs to them. A compliance
  administrator looks after every domain.
- The data catalogue answers while typing, in both languages, counts what each choice would leave, and
  offers a request for access with the roles that would give it; people see their own requests, and those
  who may answer see all of them. People who hold `metadata.read` find it in the menu.
- The stewards' inbox lists requests for access too, and can be narrowed to one source. `status` of the data
  quality problems takes several states, and the history of a record type shows every dimension.
- Pages for data quality, master data, state models, duplicates, the change feed, governance domains,
  coverage, the catalogue and lineage say in plain words what they are for, and each has one place for its
  settings.
- An approval policy can say how many people at least must approve. Permissions are shown in words
  everywhere, and "confirm that it is you" names what is about to be done.
- Incidents, maintenance, recovery drills, failed jobs, schedules, licences, branding, translations,
  calendars and first setup were rewritten with the shared parts. A dialog starts in its first field, and
  choices with thousands of entries open at once.
- Shared parts for every page in the new entry `@attome/base/ui`: page header, message for loading, empty,
  failed and denied, data table, pager, menu, dialog, side panel, choice box with search, month, status. One
  stylesheet carries the look; a page no longer brings its own buttons, tables and colours. Everything works
  in light and dark, in Arabic from right to left, and on a phone.
- The dashboard designer sets up every kind of widget, with the real numbers in it while it is designed:
  `POST /api/v1/attome-dashboard/{id}/widgets/preview` runs a widget that is not saved yet, for whoever may
  change the dashboard. See `docs/dashboard-designer.md`.
- A chart's conditions take `neq`, `starts_with`, `ends_with` and `is_not_null`, and `@me`, `@my_team`,
  `@my_unit`, `@today`, `@this_month`, `@last_n_days(n)` and `@next_n_days(n)`, as a list's do.
- People sign in to a web portal with the portal's own sign-in providers, and the emails it sends (new
  password, invitation, confirm the address) lead to pages of the portal.
- A page published as `public` opens without signing in, also in a portal, and its editor says which parts a
  visitor will not see.
- Pages for links we send: an external review of a contract (`/contract-review/:token`), a legal hold notice
  to the person it is addressed to (`/xrm/legal-holds/:id`, `GET /api/v1/legal-holds/{id}`), and the page
  people come back to after paying (`/pay/:token/return`).
- `GET /api/v1/booking/manage/{token}/times` lists the free times of the person a meeting is with, so
  "choose another time" no longer offers the times of the whole team.
- Lists of the forms and of the custom pages (`/xrm/admin/forms`, `/xrm/admin/pages`), and what stands in
  the way of publishing on the page of every definition.
- The votes on an idea and on a reply are added up, and a discussion counts its replies (community pack
  1.3.0). A portal role needs to read the new fields `forum_idea.votes`, `forum_post.votes` and
  `forum_thread.replies` to show them.
- Emails for campaigns and journeys have a list (**Marketing > Email designs**) that says which could be sent
  as they are, five ready designs to start from, and a designer that draws the email as its reader gets it,
  puts in the reader's values by name and lists what is left to do before it can be sent. A button block takes
  `"plain": true`: an underlined link, for example the one to unsubscribe. See `docs/marketing-journeys.md`.
- Search finds a record by what is written about it: its notes and their replies, its emails, calls and
  messages, its tasks and meetings (`docs/search-builder.md`). Only somebody who may open both the item
  and the record finds it that way. Items written before are indexed in the background (migration 0422).
- Every search result shows the text it was found by, with the words to highlight and whether it is from
  a note, an email or a page of a file (`passages` in `GET /api/v1/search`). The search box and the
  results page have it under the title.
- The assistant is given that text with its results, and with them the published knowledge articles that
  speak of the question, from one search.
- A scanned page and a photo of a paper are found by what is written on them, in Arabic and English, once
  a model that reads images runs inside the deployment (`inference.ocr`; `docs/model-servers.md`,
  "Reading text from images"). Files stored before are read too (migration 0424).
- Arabic for what the product ships with: lists, queries, rules, state models, limits, menu entries and about 600 choice values (`GET /api/v1/schema/{entity}?locale=ar-SA` now returns `options.option_labels` for them). A name or label someone wrote always wins.
- An applied changeset can be undone: `attome promote undo`, `POST /api/v1/admin/metadata/changesets/undo` and `GET .../changesets/undo/{changeset_id}`. Every apply keeps what it replaced (migration 0420); the undo is a changeset of its own that returns each object member by member, puts back record values that data steps, type changes and field deletes replaced where nobody edited them since, and names what was changed again, what holds data and what stays. Plans show `undo_leaves` for the operations that cannot be taken back whole.
- A promotion carries forms, pages, flows, workflows, case definitions, data domains, permission sets and role bulk fields, backs up a production target first, and checks the target after the apply (ready, nothing left to change, changed entities readable, customer tests). `docs/promotion.md`.
- `attome changeset pull|validate|adopt|verify` keeps recorded changesets as files in a repository and compares them with a deployment.
- An entity with no form of its own opens in a **default form**: every field the person may see, the
  name and the required fields first. Before, its records could not be opened or created ("No form is
  registered"). A published form or a form in code still comes first.
- The packs' roles can do the work they are named for. **Sales Representative** and **Sales Manager**
  work accounts, contacts, leads, deals, activities, quotes and orders (a representative their own and
  their team's, a manager the business unit's); **Service Agent** can open tickets; **Marketing
  Manager** covers events, journeys, forms and email designs; and the field service pack adds **Field
  Technician** (only the jobs assigned to them) and **Field Dispatcher**. On upgrade, people who
  already hold one of these roles gain that access: review who holds them first.
- A browser test of the built web app on a real server (`e2e/live-screens.spec.ts`), in the
  time-to-CRM workflow: it fails on a blank page, a script error or a content security policy violation.
- An import's dry run lists `ignored_columns`: the file's columns whose values would go nowhere. Before, a column that named no field (`telephone1` on an account, whose field is `phone`) was dropped without a word, and the customer's data with it. Found installing v0.1.0.
- `POST /api/v1/auth/password`: a signed-in person changes their own password with the current one (Q7-T3). The same rules as a reset (policy, no recent reuse), and every session ends. Until now the only way was the emailed reset link, which a fresh install (email off) cannot send, so the one-time administrator password `attome init` prints stayed valid.
- Enrichment runs on its own (D24-T7): the setting `enrichment.rules` queues a new account's free sources and a new lead's contact providers (only while contact data is on), and a daily `enrich_refresh` job asks active records again, accounts after 365 days and people after 182. Each lookup is recorded in `enrichment_lookup` (migration 0415); a record never looked up is a backfill a person queues with its estimate.
- The enrichment provider catalogue (D24-T6): `dun_bradstreet`, `apollo`, `zoominfo` (company), `apollo_people` (contact) and `email_verifier` / `phone_verifier` (ZeroBounce, Twilio Lookup) run with the customer's own key through an integration connection named as the provider, each mapped to the crm pack's attributes (bands, ISO country, NAICS/SIC to the ISIC section). The people providers run only under `enrichment.contact_data`; agents still run only the free sources. `docs/enrichment.md` lists what each is sent and where.
- The release signing keys exist: the binary trusts two real Ed25519 release-manifest keys (current and next, `release_keys.rs`) and `deploy/cosign.pub` is the cosign release key, so `release.yml` signs the files of a tagged release. The private halves are only GitHub Actions secrets (`RELEASE_MANIFEST_KEY`, `RELEASE_MANIFEST_NEXT_KEY`, `COSIGN_KEY_PEM`, `COSIGN_PASSWORD`).
- What the customer bot is refused is in the audit trail (N18-T8): a `customer.*` action that is refused or fails writes an `Ai` / `Execute` event with outcome `Failed` on the chat session, naming the action and the error code (never the arguments or the message).
- Visitor writes through customer bots are capped at 30 a minute per portal across all chats, on top of each chat's own caps; the portal admin grant form takes lookup fields and, for the visitor role, lists the rows and fields anyone will see and needs a tick before it saves (N18-T9).
- A visitor at the `full` level may change or remove, through the customer bot, a record the same chat created and no other (migration 0414, N18-T9).
- A customer bot's setting may allow `trial_with_customers` (migration 0413, off by default): while its agent is in testing it answers on its chats, and every change is recorded for staff, not made, with the customer told nothing has changed yet (N18-T7).
- `POST /api/v1/s2s/ai/chats/{session_id}/sign-in`: a portal's trusted server signs the customer it has signed in in to the web chat on its own website, so the bot acts for them without a code (N18-T5). Every `/api/v1/s2s/` route is now documented as S2S-signed only.
- A portal grant may name 2 to 4 `lookup_fields` (migration 0412): `customer.record.lookup` then finds the one record whose fields all match, such as an order by its number and phone, even for a visitor and without `can_read`, answering the record or not found, with failed lookups limited per chat and per value (N18-T9).
- The customer bot does what a portal customer can do, not only their records (N18-T4): open invoices and payment links, subscriptions (change a quantity, cancel at term end), saved payment methods, orders and their tracking, the shop, cart, checkout and reviews, each as a `customer.*` action that runs the portal route's own code (`attome_portal::customer_tasks`) for the signed-in customer's own account and asks them before any change. An administrator gives a portal role published flows and custom actions one by one (`/api/v1/admin/webportals/{id}/roles/{role_id}/flows`, migration 0411), which the bot starts as the portal's service user with the customer named by the server. `PORTAL_PARITY` lists every portal route as a bot action or the reason it has none, checked by the `customer_bot` test.
- Mutation testing runs in CI: the `mutants` workflow splits the 35-hour run into 16 shards and `attome test mutants --outcomes` scores them together, writing or checking the baseline (AC5-T9).
- The grc pack's `0003` maps Attome's own controls to NCA ECC-2:2024 (AG5-T1): ten technical controls, each naming its evidence collector or platform feature, linked to 22 requirements with a note on what the platform covers and what stays the entity's.
- Extension runs can be watched (AE2-T4): each run records the most memory it held (migration 0405), a JavaScript extension's `console.log` and `console.error` lines show in its run log, a failed run's error names the frames it stopped in and `error_at` gives the first place in the extension's own source, and `GET /api/v1/admin/extensions/{name}/runs/live` streams new runs. The extensions screen shows memory and where a failed run stopped, and has **Follow live**. New Rust extensions build with line tables (`debug = "line-tables-only"`), so their errors name a source line.
- A customer-facing bot can act for the person it talks to (N18): `PUT /api/v1/admin/ai/agents/{id}/customer-access` sets, while the server runs, how far it goes for visitors and for signed-in customers (`knowledge`, `read` or `full`), with blocked entities and actions. It works with the customer's own portal role through six new actions (`customer.record.types`, `.list`, `.get`, `.create`, `.update`, `.delete`), and each change waits for the customer's yes in the chat. A portal role created with `is_visitor` says what people who are not signed in may read and create. `POST /{keyword}/api/v1/assistant/code` gives a signed-in portal page a single-use code the chat sends as `customer_code`; the embedded widget takes it through `AttomeWebchat.signIn`. Administrators set it on the agent's new Customers tab, and make the visitor role on the portal screen. With no setting a bot answers from its knowledge only, as before.
- Customers can sign in to a bot on WhatsApp and SMS (N18-T5): with the new `channel_sign_in` on an agent's customer access (off by default; a checkbox on the Customers tab), a person who sends `sign in` gets a one-time code on the same number for the one portal account linked to their contact, and replying with the code lets the bot act for that account, for 24 hours at most or until they send `sign out`. Accounts with two-step sign-in, and portals that require it, are refused. The code never reaches the model, the timeline or the job queue. Migration 0406 adds the columns.
- A customer's sign-in to a bot chat ends after `signed_in_idle_minutes` without a message (N18-T7; 30 by default, 5 to 1440, on the Customers tab). Chats signed in before this change follow it too. Migration 0407.
- In web chat (`choices` on a chat message, shown by the embed widget) and on WhatsApp a bot's question before a change carries Yes and No buttons (N18-T6), in the question's language; SMS keeps the typed answer. `attome_integration::whatsapp_send::send_buttons` sends any message with up to three reply buttons.
- A per-write approval policy may carry an amount limit, `field` and `above` (N18-T6/T7; on the AI governance screen): only a write setting that field above the amount waits for staff. Migration 0408. A WhatsApp or SMS customer is messaged once staff approve, decline or cannot carry out their change (`bot_staff_decision` job; migration 0409 keeps each thread's last number and time).
- A customer's yes no longer confirms a change once the sign-in it was proposed under has ended, and signing out of a chat drops the changes waiting in it (N18-T6).
- JavaScript extensions (Y10-T7): a module that imports `wasi_snapshot_preview1`, as Javy builds JavaScript, is called with its input JSON on standard input and its answer read from standard output (at most 1 MiB; exit status 0 or none is success), with no files, environment or network and the same fuel, memory and time limits; a Javy dynamic-mode module is refused. `attome new extension --lang js` writes a JavaScript hook, job or webhook with `node --test` tests, and `attome dev` builds a JavaScript folder with `javy build`. New dependency: `wasmtime-wasi` 36 (preview 1 only).
- The web build writes a quality-11 Brotli copy (`<file>.br`) of each text file it outputs (`web/scripts/precompress.mjs`, run as `postbuild`), and the server sends it to a browser that accepts `br` instead of compressing the file at level 4 per request: the app's code is about a fifth smaller on the wire (AA14-T6). `index.html` is still compressed per response, since it carries a fresh CSP nonce.
- A record a migration wave creates keeps when and by whom the source created it (A24-T4): the
  source's creation time (not in the future) restamps `created_at`, and its creator, when they map
  to an active user here, is `created_by`, beside the owner it already kept. Only a migration
  wave's import does this; an uploaded file's `__created_at` and `__created_by` columns are never
  read. Odoo's `[id, name]` people now map too.
- `attome release --check --trivy` (AC7-T3): the step `trivy_scan` scans the checkout with
  `trivy fs` (lockfile vulnerabilities, `deploy/` misconfigurations, secrets) and fails on a
  CRITICAL or HIGH finding not waived in `.trivyignore.yaml`; the JSON goes to
  `target/release-gate/scan/repository.json`.
- Enrichment's privacy gates (D24-T10): `enrichment.contact_data` (off by default) can be switched
  on only by naming a live record of processing that states its lawful basis, and a contact
  provider then runs only for people holding `enrichment.contact.run` (sales pack 1.36.0);
  `enrichment.free_sources` (on by default) switches the register, National Address and website
  sources off, including runs already queued. No contact provider ships yet.
- A view's publish preview warns when the view would be slow (AA14-T9): its query is planned
  against the deployment's data as it is now (nothing runs), and above a planner cost of 100,000
  for the whole result the preview names the rows and cost and suggests narrowing the query or
  indexing what it filters and sorts on.
- A record form has a Delete button (into the recycle bin, with the list's checks: what still
  points at the record stops it, what goes with it is named, and a reason is asked when the entity
  requires one). A phone had no way to delete a record: its list has no selection.
- Browser journeys for signing in and for creating, editing and deleting a record, in English,
  Arabic and at phone size (`e2e/tests/journey-*.spec.ts`, AC5-T5); for views, sort and filter and
  for approvals (AC5-T6); for the portal and the record form at phone width (AC5-T7).
- The SQL gateway (Y3-T1): BI tools connect over the PostgreSQL wire protocol, signing in with an API
  key (user name the public part, password the secret) whose user has `attome_report.author_sql`;
  every query runs through the secured SQL runner and is audited by fingerprint, never its text. Off
  by default (`sql_gateway.enabled`), loopback bind only, simple and extended protocol, no bound
  parameters yet. See `docs/sql-gateway.md`.
- `attome drill recover` (AB3-T3): with an approved disaster approval or two named people, restores the backup
  into a new or side-copy database, proves the configuration's secrets resolve and the server binary's digest,
  and writes `recover-state.json` for the next step.
- `attome drill recover --continue <dir> --key <file>` (AB3-T4): part 2 of a recovery. It puts the file manifest's files back into the store (never for a side copy), lists rows without objects and objects without rows (counts and the first 20 keys), checks the files, sealed values and search index of the recovered database, boots the pinned binary on a throwaway port, checks readiness and the audit chain, and writes signed `Recovery` evidence, stored on the booted deployment when `--api-key-file` is given.
- `attome drill recover --immutable-only --recovery-credential-file <file>` (AB3-T5): refuses (exit 4) a recovery credential whose access key is the production storage key, that can delete (a `DeleteObject` probe under `drill-probe/` must be denied), or whose probe fails for any reason but permissions; the result is the `recovery_credential_isolated` check.
- `attome drill recover --continue` (AB3-T6): before the booted server serves, the erasure ledger is applied again (the boot's restore marker) and the `erasure_replayed` check fails the recovery when the ledger cannot be applied.
- `attome drill recover compare` and `copy-back` (AB3-T9): list the records of an entity that differ between a side copy and live (`changed`, `missing_in_live`, `new_in_live`, as CSV), and put chosen ids back through `POST /api/v1/{entity}/bulk` (updates with the live `expected_row_version`, creates for records live lacks), 500 at a time with a stable `Idempotency-Key` per batch; live is only reached through its API.
- `attome drill agent` (AB4-T8): the drill host's long-running mode. It polls `/api/v1/ops/drills/due` every 10 minutes, checks `drill readiness` first (a failure uploads a signed `Restore` evidence with `readiness` failed, so it shows on the deployment), runs each due restore drill and uploads the signed evidence with five tries. Install notes: `deploy/drill-host/README.md`.
- The read-only database role no longer sees more than the application (Y2-T13): row-level security on every entity table (the application's roles keep every row, the read-only role sees the live rows), sensitive attributes are not granted to it, and the daily backup dumps with `--enable-row-security`. Not yet run against a database (`docs/data-layer.md`).
- `attome drill restore` also checks the restored files against the backup's copies, opens the sealed values and
  checks the restored search index, and records the copy's database size (AB4-T5).
- `attome upgrade rehearse` (AB8-T4): an upgrade tried on a restored copy, with the schema change, the new
  binary's reads and customer tests, the old binary's reads against the new schema, step timings, an impact
  report and signed Upgrade evidence; `attome upgrade apply --rehearsal <file>` keeps the report with the upgrade.
- `attome upgrade rehearse` lists customer-layer conflicts and runs your test command (AB8-T5): the open conflicts of the release report the new binary wrote on the copy, and `--customer-test-command <command>` with `ATTOME_URL` set to the upgraded copy, before anyone applies.
- `attome drill restore` (AB4-T4): restores the newest backup into a throwaway database, boots the given server
  binary against it with no jobs, email or shared cache, checks readiness, the audit chain and five entity reads,
  measures RPO and RTO, drops the copy and writes signed `Restore` evidence.
- An Upgrades page under `/xrm/ops/upgrades` (AB8-T8): the upgrade history, each upgrade's checks, verification
  evidence, rehearsal result when one was recorded, rollback status, and what changes for the modules switched on,
  in English or Arabic. `attome upgrade apply` now keeps the release manifest's impact items in the upgrade's
  `check_report` (`impact`) so the page needs no manifest file.
- A single-value choice field's values are a database CHECK too (`ck_<entity>_<field>_chc`, Y2-T6), rebuilt on
  every choice change: inline up to 10,000 rows, else by the `SyncChoiceCheck` job. Values records still
  hold after a choice is removed stay admitted.
- The install guide (English and Arabic) says how to check a download's signature and provenance, online or
  air-gapped (AC7-T12); the release page carries `cosign.pub`, each file's `.sig` and its SLSA attestation.
- `attome verify file|dir` checks a release file's signature offline, and `attome upgrade apply` refuses an
  unsigned or altered new binary unless `--allow-unsigned --reason` is given, which is logged (AC7-T8).
- SLSA v1 provenance for each release, attested with the release key on every signed file, and the Rust
  SBOM attested on the release binary (AC7-T6).
- Release signing covers more than the gate reports (AC7-T5): the tag also signs the SBOMs and a locally
  built binary, and the release workflow signs every published archive and package with cosign when the key
  is configured (`docs/release-signing.md`).
- UAE and Egypt privacy content in the privacy pack (1.3.0, AG6-T1): their transfer rules on the record of
  processing (UAE adequacy or Article 23 cases; Egypt's PDPC transfer licence) and a warning for Egyptian
  sensitive data processed without explicit consent.
- PDPL content in the privacy pack (1.2.0, AG5-T2): PDPL legal bases, the law an activity follows, the
  legitimate-interest assessment, transfer mechanisms and their risk assessment, with business rules that
  refuse a PDPL processing activity breaking those conditions.
- `extension.hook.draft` (AD9-T1): the building agent writes a record hook extension with its unit
  tests from a description, as files for `attome dev`, asking only for the grants the code uses.
- A form section can be shown only when filled: `visible_when: any_filled` on a section of a `form`
  object, carried in the form plan and applied by the runtime renderer (D24-T11). The CRM pack (1.14.0)
  ships account, contact and lead forms whose enrichment fields sit in such a section.
- In the phone app the power dialer calls through the phone's own dialer and asks for the outcome when
  the app comes back, timing the call by the time away (D21-T12); in a browser it rings through telephony
  as before.
- A customer test can name the customisation it guards (Y11-T13): `target` `{kind, key}` on create,
  import, export and PATCH, and `GET /api/v1/admin/customer-tests?target_kind=&target_key=` lists one
  object's tests. Migration `0402_customer_test_target.sql`.
- The entity schema's fields carry `is_sensitive` (additive). The phone app uses it: a record with a
  sensitive field turns the privacy screen on while it is open, and an MDM's `block_copy` refuses copying
  a sensitive field's value (B17-T5, B17-T9).
- The phone app now runs its device security (B17-T5): it registers after sign-in, asks for the
  fingerprint, face or PIN after the lock timeout (an MDM's `lock_timeout_minutes`, else five minutes),
  covers the app until an unlock succeeds, and checks for a remote wipe at sign-in and on every resume.
  Administrator guide: `docs/mobile-app.md`; release checklist in `mobile/README.md` (B17-T13).
- Salla and Zid shop adapters (F8-T3): orders with their lines, VAT, totals, cash on delivery and the
  customer's phone, paged by `updated_at`, through the guarded HTTP client; Salla customers and
  products too, and Salla webhook signatures checked. Built from the platforms' published API
  references; not yet run against a live store (`docs/shop-sync.md`).
- Shopify and WooCommerce shop adapters (F8-T4): orders with lines, VAT, totals, cash on delivery and delivery
  address, customers and products, through the guarded HTTP client; webhook signatures checked in constant
  time; a WooCommerce store URL that is not `https` is refused. Built from the platforms' published API
  references; not yet run against a live store (`docs/shop-sync.md`).
- Shop sync runs as a job (F8-T5): `shop_sync` per connection, queued by a signed shop webhook (an inbound hook with the new handler type `shop_sync`) and by a 15-minute tick for active connections; per-kind cursors in `shop_sync_cursor` (migration 0403) that move only after a page is written; a refused record sets the connection to `error`. Not yet run (`docs/shop-sync.md`).
- Four store roles in the sales pack (F8-T12, changeset 0036): Store Manager, Merchandiser, Order Desk and Store Viewer, with their per-entity privileges on the commerce entities and the products and orders the store sells. Nobody holds them until an administrator assigns them.
- The extension developer guide (M17-T5, `docs/content/extensions/`): when to write code, one page per
  kind (record hook, job, webhook handler) with Rust and TypeScript examples, the host API, limits,
  testing, publishing and the compatibility promise.
- `attome dev` refuses to upload an extension build whose `Cargo.lock` has a high-severity or unscored
  RustSec advisory (M17-T4), unless `--allow-advisory <ID>=<reason>` allows it; a check that cannot run
  needs `--skip-audit <reason>`.
- Reading the text of an image (B16-T14, N21): `POST /api/v1/ai/read-text` sends one image to the
  deployment's own vision model and answers its text (stored nowhere, ten a minute per person);
  `GET` on the same path says whether it is available. A text field's scan panel offers **Read text**
  where it is.
- Packages carry static files (T3-T2): a package folder's `files/` is signed into the package, staged
  at the install preview (migration `0401`, `package_file`) and served once installed at
  `GET /api/v1/packages/{id}/files`. `GET /api/v1/model/components/{id}` answers a custom component's
  tag, properties and its module's URL and integrity; pages host it in a shadow root, loaded only from
  its installed package with Subresource Integrity, with its own error box.
- `attome dev <folder>` on a component project (T3-T4) rebuilds the component on every change and loads
  each build into the target or the chosen workspace, as a package signed with the folder's development
  key, and publishes its component object. `attome new component`'s default package is now
  `local.<tag without hyphens>`. `attome package install` sends a package with files through the
  package preview, which stages them; package commands follow `attome workspace switch`.
- The grc pack's `0002` adds NCA's Essential Cybersecurity Controls (ECC-2:2024): the regulation and
  its 108 main controls as requirements, in English (AG5-T1).
- `GET /api/v1/admin/model/{kind}/{id}/impact` answers one publish impact report for an object's
  draft: its changes against the published version, the publish checks it fails, the objects that
  read it, the entities and flows its customer tests watch, the gates' refusals and warnings, and
  whether it changes access (AD8-T1).
- `attome drill chaos suite` writes one signed chaos report per catalogue fault, and
  `attome release --check --chaos` runs it against a rig as the gate step `chaos_suite`
  (AB9-T4, AB9-T10); an agent reads the results with `ops.chaos_results` (AB9-T9).
- The recovery drills page filters runs by kind, names the fault of a chaos run (`fault` on
  `GET /api/v1/ops/drills` rows, from the evidence's `extra.fault`) and shows each run passed or
  failed, oldest first (AB9-T8).
- An Extensions admin screen lists each extension with its newest version and, for one, its
  latest runs with time, fuel, result and masked log lines (AE2-T4).
- `attome new extension <name> --kind hook|job|webhook` writes a Rust extension project that
  `attome dev` builds: the logic in a pure `decide` with unit tests, the calling convention, a
  starting `manifest.json` and a README (M17-T2).
- Test targets (AC5-T10): `docs/test-targets.json` sets the floors for negative-path coverage of
  mutating operations (7 percent today) and browser tests (6); `attome test map --check-targets`
  and the release gate's new `test_targets` step fail naming a missed one.
- `docs/enrichment.md` states the no-bundled-dataset rule (V2-D367), what is on by default, and
  what each enrichment source is sent and where it is processed (D24-T13).
- Bulk operations take JSON lines and give a result file (S5-T1): `POST /api/v1/{entity}/bulk/lines`
  queues the same durable bulk operation from an `application/x-ndjson` body (one
  `{id?, expected_row_version?, data}` per line, the options as query parameters), and
  `GET /api/v1/{entity}/bulk/{id}/results` returns one JSON line per record with its `ok` or
  `problem` result.
- A migration wave copies the source's files (A24-T4): every migrated entity gets a multi-file
  `attachments` field, and once a wave's imports have applied, a job downloads each written record's
  files from Salesforce, Dynamics, HubSpot or Zoho, runs them through the upload scan and adds them to
  the field; a file is copied once per project (migration 0399).
- A grant condition may name `@my_territories` (D13-T2): on `account`, `id eq @my_territories` lets a
  role read the accounts in the caller's territories; on another entity, a lookup to account
  (`account_ref`) reaches those accounts' deals, contacts and cases (`docs/access-model.md`).
- An agent session token may carry the person the agent acts for (`act`, RFC 8693); a staff or portal
  session carrying one is refused. Acting for a person, the agent gets only what both may do: the
  person's record reach, the grants both hold, the lower access level per entity, never admin
  (Z4-T8, `docs/access-model.md`).
- `POST /api/v1/query/execute` runs a spec-only stored query (a saved QuerySpec, S4-T9) through the
  QuerySpec engine instead of answering 422, so a query widget, a metric, an agent or a document can
  use one; the record scope and field security apply before it aggregates. Filters narrow it; search,
  sort, keyset, `seek`, `related_to`, deltas and a page past the first are a 422. A bundle or changeset
  `upsert_query` may declare `query_spec` and `parameters`, and the KPI and summary queries of fourteen
  packs, the call trend reports and the service KPIs are now QuerySpecs (V2-D1808, `packs/README.md`).
  A QuerySpec measure may carry its own `filter` and a `since: {field, unit}` time difference, and
  dates compare with `this_week`, `last_week`, `after_today` and `before_today` too.
- `attome supervise` takes `POST /stop` on its control address (the restart token): it drains the server and exits,
  so a script stops one node of a rolling restart gracefully on Windows. `loadtest/scripts/run-drain-exercise.ps1`
  proves a restart drains under load, on one node or rolling over two behind nginx (AB7-T10).
- The `attome` crate's `predict` and `webcrawl` features (on by default) and a `solo-lean` feature set without them
  (Y4-T3): a lean binary leaves the prediction engine and the web crawler out, and the release gate checks that it
  compiles.
- A field-security grant can carry a read condition (Q15-T3): `read_condition` on
  `POST /api/v1/admin/security/field-profiles/{id}/fields` takes a rule expression over the record's own fields, and its
  holder sees the field in full on record reads and lists only for the records that meet it (migration 0398;
  `docs/access-model.md`). Knowledge retrieval now narrows its collections by a read grant condition (D-369).
- The flow designer's data-mapping panel (M2-T2): a selected step's inputs and every earlier step's typed outputs,
  mapped by dragging or from the keyboard; what publishing would refuse is checked on every change and marked on the
  step (`docs/flow-designer.md`).
- Runs on the flow's graph (M2-T3): `/xrm/workflow/instances/{id}/graph` marks each step by its state while the run goes
  on, shows each step's input, output, time and error, and replays the run step by step. `GET /api/v1/workflow/instances/{id}`
  adds `definition_id` and now masks credentials in `context`, `node_data` and each node run's `input` and `output`.
- The flow designer compares two versions, steps and settings, and opens a step list on phones (M2-T4).
- A flow's test run lights its path on the designer's canvas, and test coverage shades the steps no test reached (M4-T4).
- State models on the canvas (M8-T4): states as nodes and transitions as connections, drawn and deleted in place, with a
  record's stays and time in each state from its history.
- Completed e-signature envelopes seal their PDFs with a PAdES signature under the deployment's certificate
  (K4-T2): the configuration's `esign.seal_certificate_file` and `esign.seal_key_file` (PEM, RSA or P-256),
  the sealed copy at `GET /api/v1/esign/envelopes/{id}/documents/{document_id}/sealed`, re-queuing with
  `POST /api/v1/esign/envelopes/{id}/seal`, each document's seal in the envelope view (`seals`), and
  migration 0397 (`docs/esign.md`).
- The flow designer on the canvas (M2-T1): `/xrm/workflow/definitions/{id}/versions/{version}/design` places
  steps freely, connects typed ports with the publish checks applied while dragging (types, trigger inputs,
  duplicate connections, loops), keeps the step palette and each type's settings form, and adds groups,
  notes and the jump into a sub-flow (`docs/flow-designer.md`). The canvas gains a graph mode
  (`GraphCanvasComponent` in `@attome/xrm/canvas`).
- A lookup's database key (Y2-T5): `GET` and `POST /api/v1/admin/entities/{entity_id}/fields/{field_id}/foreign-key`;
  the entity screen's table health shows each lookup's key, orphans, index proposals and partitioning
  (Y2-T15). `docs/data-layer.md` lists each field type's column (`date` is `DATE`, `date_time` is `TIMESTAMPTZ`).
- A ticket names the knowledge article that resolved it: `service_ticket.resolution_article_ref`, a lookup to
  `knowledge_data_item` (platform changeset 0093, G1-T1).
- Partitioning a large entity table online (Y2-T12): `POST` and `GET /api/v1/admin/entities/{entity_id}/partition`,
  the setting `records.partition_row_threshold`, and data step runs of kind `partition`.
- The public store (F8-T10): `GET /{keyword}/api/v1/shop/guest/catalogue` lists what a guest may buy;
  every catalogue item gains `vat`, `price_with_vat`, `variant_of`, `variant_label` (sales pack
  changeset 0034 adds product variants) and `stock` (`in_stock`, `low`, `sold_out`, from
  the new settings `commerce.stock_location` and `commerce.low_stock`); portal pages place the store's
  blocks (`store.product_grid`, `store.product_detail`, `store.cart`, `store.checkout`,
  `store.order_status`) as custom components, which the page runtime now loads from a block registry
  (`providePageBlocks`).
- Workforce KPIs (G17-T12): `GET /api/v1/workforce/groups/{id}/kpis` answers forecast accuracy,
  service level against plan (not measured yet), occupancy, shrinkage, adherence, coverage and
  overtime over up to 31 days, each with its records' screen; the workforce page's KPIs tab shows
  the last seven days.
- Batched after-commit hooks for bulk and import (Y10-T4): each write's after-commit payload goes to
  `record_hook_outbox` (migration 0394) in its own transaction, and a drain (when the operation
  finishes, and every minute) hands each hook up to 500 records of one entity per call
  (`RecordHook::run_batch`, by default one `run` per record), at least once.
- Managed packages lock what they install (T8-T2): once a managed package's plan applies, its own
  entities are locked (or add-only when listed in the manifest's `extension_points`) and the
  fields it adds to other entities are locked, through `metadata_lock` (migration 0393 records
  each package install against its plan).
- `attome test mutants --crate <package>` (AC5-T9): mutation testing one scoped crate per run, with
  `--write-baseline` replacing only that crate's part of the baseline.
- Approvals of an agent principal's requests exclude the agent, the people in its session's chain
  and its sponsor (AH3-T7): the request's payload names them as `excluded_deciders`, and
  `attome_approval` refuses them as it refuses the requester, directly or through a delegation.
  `inference.agent_approvals_exclude_sponsor: false` lets the sponsor decide, for deployments with
  too few administrators.
- Digital workers (O13-T1): an agent principal with a profile (`PUT
  /api/v1/admin/ai/digital-workers/{id}`: its agent definition, supervisor and working hours;
  migration 0392) works service queues: the router offers it items while on duty and under
  capacity, it accepts and works each with one turn of its definition, and escalates what it does
  not finish to its supervisor.
- Access reviews of machine identities (Q11-T2): a campaign's `scope` may be `s2s_client` (every
  active or suspended S2S client, reviewed under its service user) or `agent` (every agent
  principal not yet revoked); revoking an item revokes the client and its keys, or the agent
  (migration 0391 widens the scope check).
- The Agents screen (AH3-T8, `/xrm/ai/principals`): agent principals with their state and reason,
  created with the signed-in person as sponsor by default, moved (pause, suspend, resume,
  revoke), given another sponsor, and issued keys whose secret shows once; English and Arabic.
- A sponsor's departure pauses their agents (AH3-T7, part): disabling a person (administrator,
  directory sync or SCIM) pauses every active agent principal they sponsor in the same transaction
  (`state_reason` `sponsor_lost`, epoch moved), and a daily reconciliation pauses any active agent
  whose sponsor is no longer an active person.
- Agent sessions run as their agent principal (AH3-T6): an agent definition may name the principal
  it runs as (`ai_agent.principal_ref`, platform changeset 0092); a session started from it is
  bound to that principal (`agent_session.agent_principal_ref`, `actor_chain` naming the person
  who started it), its actions are authorized as the principal (within its sponsor's grants) and
  the records it makes are the principal's; it stops being live while the principal is paused or
  suspended and ends when it is revoked. Only the sponsor or an administrator may start one.
- An agent principal holds no more than its sponsor (AH3-T5): resolving an agent account keeps only
  the privileges and field grants its sponsor also holds (never a union), adds the sponsor's field
  masks, never `system.admin`, and only the entities in its scope when it has one; it fails closed
  unless the agent is active and its sponsor an active person. The security context records the
  sponsor's epoch (`chain`), so a sponsor's grant change or disable re-resolves the agent.
- Agent principals, administered (AH3-T4): `/api/v1/admin/agents` makes an agent account with its
  sponsor (the creator by default), lists and shows them, pauses, suspends, resumes and revokes
  them and reassigns the sponsor under `If-Match`, and issues and ends their API keys (the secret
  shown once). Granting `system.admin` to an agent, directly or through a role, is refused.
- Service and agent accounts never sign in interactively (AH3-T3): an account whose
  `principal_kind` is not a person is refused at the password and directory sign-ins (before any
  second factor), at every new session, every refresh, a password reset (no token is issued) and
  MFA enrolment, with the same `401` a wrong password gets and a warning naming
  `machine_principal_interactive_login`.
- Agent principals, schema (AH3-T2): every account has an immutable `principal_kind` (0 person,
  1 service, 2 agent; migration 0389, a trigger refuses a change), and `agent_principal` holds an
  agent account's sponsor, lifecycle state and scope, with `agent_session` gaining
  `agent_principal_ref` and `actor_chain` (migration 0390). Nothing uses them yet.
- Egypt's ETA e-invoice (AG3-T1): `attome_einvoice::eta` writes the document (version 1.0, ETA's
  line math), produces ETA's canonical serialization, has it signed (CAdES-BES) by a signer
  service holding the taxpayer's USB token or HSM, and signs in, submits and polls ETA. The
  e-invoice HTTP transport gains `get`, and a POST keeps a `Content-Type` its caller names.
- `model.from_files` (AD5-T1): a data model drafted from several spreadsheets, with currency
  columns, each sheet's key, lookups between sheets and per sheet the import that loads it once
  built. `model.attribute.create` takes `lookup_entity` (a logical name or id) for a lookup's
  target. The builder suite carries a scripted case for it.
- `model.score` (AD7-T1): an entity's model scored with evidence (data profile fill rates and
  distinct values, use on forms and views, slow statements) and a draft fix per issue; it writes
  nothing. The builder suite carries a scripted case for it.
- The builder suite's gate (AD10-T2): a live run of `tests/builder_suite.rs` fails when a model
  scores more than 5 points below its last accepted score (`fixtures/builder/accepted_scores.json`),
  so a prompt or model change that builds worse is blocked; the run prints the entry to accept.
- One screen to review and publish a whole draft app (AD4-T2): `/xrm/admin/develop/review/{workspace}`
  groups the workspace's changes against live by kind, shows the checklist of every entity the draft
  touches (`GET /api/v1/admin/checklist?entities=...`, read inside the workspace) and publishes it,
  saying when a builder's publish waits for the owner's review.
- An app's guided checklist (T1-T2): `GET /api/v1/admin/apps/{id}/checklist` lists, for each entity
  the app names, its data, screens, rules, access, tests and Arabic label, what is missing and the
  screen that fixes it; the Develop start screen shows it for each installed app.
- Builders and owner review for Develop workspaces (T1-T3): privileges `develop.build` and
  `develop.publish` (platform changeset 0091), workspaces shared with a team (`team` on create;
  migration 0388), and a builder's publish of someone else's workspace waiting for the owner's
  approval (`202`, status `in_review`; `metadata.workspace_owner_review`).
- The Develop start screen (T1-T1, `/xrm/admin/develop`): a blank app in a new workspace, an app from a
  description (planned first), the installed apps and flow templates, and recent workspaces.
- `model.app.plan` (AD4-T1): a whole-app build planned in writing first, then, once confirmed, the
  ordered steps through the entity, form and flow skills.
- The data model designer's refactor dialog (A1-T14): split a text field (preview first), move repeating
  fields into a child entity, or turn a lookup into a many-to-many relationship, with what to move by hand.
- `model.flow.draft` (AD3-T1): a building agent drafts a flow with its test cases and runs them through
  the flow simulation before anything is saved.
- The builder suite (AD10-T1): 30 build tasks in Arabic and English with graders on the drafted model
  (entities present, types correct, a clean review), graded from recorded drafts per task and model.
- `model.import_config` (AD11-T1): a source CRM's model as an Attome draft, with what cannot be moved
  and the equivalent of each automation. `model.draft` keeps to the field route's type names.
- `model.form.draft` (AD2-T1): a building agent lays out an entity's form from a description, by its own
  fields and the entities pointing at it, and returns the `model.form.edit` call that saves the draft.
- The data model page reviews a building agent's draft (AD1-T2): the proposed entities on a diagram beside
  what they extend or reuse, accepted or rejected per entity and field, then the accepted changes made.
- `model.draft` plans each drafted entity against the library (AD1-T1): reuse, extend a base, ask
  about a near-duplicate name (English or Arabic), or create.
- `POST /api/v1/admin/entities/{entity_id}/scaffold` (A1-T7): an entity's starting set, a draft main
  form (key fields first, the rest in lazy tabs of 12), a kanban view over its status choice, the
  import template's columns and its digest entry; a form tab may be marked `lazy`.
- `model.draft` and `model.review` (A1-T13): a building agent drafts a data model from a description or
  a CSV, reviewed against the existing model, and returns the build-tool calls that would make it.
- Agent build tools `model.entity.create` and `model.attribute.create` (N12-T1): an entity or a field
  through the admin create path, in the Develop workspace a call names.
- `attome workspace list|create|switch|preview|publish|refresh|rollback` (T4-T3): Develop workspaces from
  the command line; after `switch`, a target's `config`, `data`, `flags` and `model` commands run inside
  the workspace (or set `ATTOME_WORKSPACE`).
- A workspace picker in the web app's header (T5-T7): choose, make or leave a Develop workspace; while
  inside one a band names it on every page and every request runs inside it.
- Develop workspace life cycle (T5-T6): `POST /api/v1/admin/workspaces/{id}/refresh` brings in live's
  changes the workspace has not made its own. A daily job discards workspaces unused for the new
  `metadata.workspace_idle_days` (30 unset), warning the owner a week before; migration 0387.
- A Develop workspace starts with records (T5-T5): `data` on `POST /api/v1/admin/workspaces` picks
  generated samples (the default), a masked share of live's records, or none. Labelled fields are
  always masked, and the storage needed is checked against the new `metadata.workspace_data_max_mb`.
- Publishing a Develop workspace (T5-T4): `GET`/`POST /api/v1/admin/workspaces/{id}/publish` preview
  and publish its changes to live through the changeset engine, refused when live changed the same
  objects since the workspace was made. A request with `X-Attome-Workspace` runs inside the workspace,
  in a process of its own (T5-T3).
- Develop workspaces (T5-T2): `POST`/`GET /api/v1/admin/workspaces`, `GET`/`DELETE .../{id}`; each is
  its own schema with the live metadata and empty entity tables; migration 0386. `docs/workspaces.md`.
- A rejected hook answer may carry a message key (`{"reject": {"key", "args"}}`); a caller sending
  `Accept-Language: ar` reads the extension's Arabic text in `message` and `detail` (Y10-T2).
- Next-best actions (O5-T1): `GET`/`POST /api/v1/admin/predict/next-actions`, `DELETE .../{id}`,
  `GET /api/v1/predict/next-actions` and `POST /api/v1/predict/recommendations/{id}/accept|reject`; migration 0380.
- Call analysis routes (D22): `GET /api/v1/callintel/calls/{activity_id}`, `.../recording`,
  `POST .../comments`, `POST /api/v1/callintel/findings/{id}/task`,
  `POST /api/v1/callintel/scorecard-answers/{id}/confirm` and `GET /api/v1/callintel/my-analyses`;
  `docs/call-analysis.md` gains the settings, agent tools and open legal points (D22-T15).
- The clean exit (Y5-T5): `POST /api/v1/admin/exit/export`, `GET /api/v1/admin/exit/export/{id}` and
  `POST /api/v1/admin/exit/delete` (two other administrators approve; a signed deletion certificate);
  migration 0379. `docs/clean-exit.md`.
- `GET /api/v1/admin/metadata/versions/{version}/diff?against=` compares two recorded metadata versions (U7-T1).
- Per-entity ownership models `user_or_team`, `organisation` and `unit` in entity settings (A31-T1).
- Revenue recognition routes under `/api/v1/ledger/revrec` (F11): `ssp`, `contracts/combine`, `changes`,
  `changes/{id}/apply`, `changes/{id}/discard`, `close` and `close/{id}/post`; the policy guide
  `docs/revenue-recognition.md` for finance and auditors (F11-T15).
- Predictive models from a definition (O1-T3, D18-T2): any entity's yes/no or choice attribute,
  trained through the secured query compiler and scored nightly with the top three factors;
  lead conversion once 500 leads have closed. `docs/predictive-models.md`; migration 0378.
- Revenue schedules for contracts from orders and subscriptions (F11-T14): point-in-time obligations
  in the month of delivery, ratable ones over their dates, written by the close and the nightly roll-forward;
  an order-to-posted-close test.
- The call page (D22-T12): `@attome/xrm/callintel`, `/xrm/calls/{activity_id}`, and the call page route now
  returns the redacted transcript.
- Call agent actions (D22-T10): `callintel.search_calls`, `callintel.deal_highlights` and
  `callintel.coaching_brief` (the person or their manager only), read-only, linking to call moments.
- Staff privacy for call analysis (D22-T13): `GET /api/v1/callintel/my-analyses` and the setting
  `callintel.staff_notice_text`; no response carries staff sentiment.
- Call page routes (D22-T8): `GET /api/v1/callintel/calls/{activity_id}` and `/recording` (every playback
  audited), `POST /api/v1/callintel/findings/{id}/task`, `/scorecard-answers/{id}/confirm` and
  `/calls/{activity_id}/comments`.
- Revenue agent actions (F11-T12): `revrec.explain_period`, `revrec.propose_revenue_rule` and
  `revrec.draft_disclosure`, read-only, on the default agent.
- Partners (F9): `/api/v1/partner/*` (application decisions and agreements, registration decisions and
  conflicts, lead offers, tier proposals, MDF request and claim decisions) and the portal's
  `/{keyword}/api/v1/partner/*` (applications, lead accept and reject, members, statement). See
  `docs/partners.md`.
- Revenue close to an ERP (F11-T8, V2-D1610): with `revrec.posting_target = connector:<id>` an approved
  close sends its balanced entries to that integration system once, keyed by the close, instead of posting
  them to Attome's ledger.
- API parity report (Y9-T4, V2-D1610): `cargo test -p attome-ai --test parity_report -- --nocapture` lists the
  API tags no agent action covers and the operations no web screen calls. MCP tools stay the closed action
  registry; nothing is generated from OpenAPI.
- Label printing (B16-T12, V2-D1610, migration `0377`): `qr_<field>` and `barcode_<field>` (Code 128) in document
  templates, drawn as SVG on the server, and `POST /api/v1/docgen/templates/{id}/render-labels` for one PDF of up
  to 500 records' labels. See `docs/labels.md`.
- Call coaching (D22-T7): tasks from a call's findings (once each), scorecard answers confirmed only by
  the owner's managers, and comments on a call that notify its owner and are hidden from other reps.
- Call analysis signals (D22-T11): a `callintel.analysis_done` change-feed event when an analysis is done,
  and every tracked competitor followed as a call tracker.
- Subscriptions (F3): `/api/v1/billing/subscriptions*` (create, read, amendments and their reversal, pause,
  resume, cancel), `/api/v1/billing/usage`, `/api/v1/billing/runs` and `/runs/preview`, and
  `/api/v1/billing/metrics/recurring`. See `docs/subscriptions.md`.
- Revenue reports (F11-T10, ledger pack changeset `0007`): waterfall, deferred roll-forward, unbilled
  balance, remaining performance obligations and recognised vs billed per customer, kept current by a
  nightly balance roll-forward job.
- Fulfilment (F6): `/api/v1/fulfilment/*` (orders, pick lists, packages, release, holds, backorders,
  sourcing override, shipment booking, tracking, out-for-delivery and proof) and the portal's
  `/{keyword}/api/v1/fulfilment/orders/{order_id}`, with a money-path test from a confirmed order to one
  invoice request after delivery. Stock availability needs inventory (I6); booking a carrier needs that
  carrier's account configured as an integration system.
- Revenue screens (F11-T13, ledger pack changeset `0006`): list views and a Revenue menu for the revenue
  records, Arabic labels for their statuses and kinds, and the contract change preview page
  (`@attome/xrm/ledger/revrec`, `/xrm/entity/contract_change/form?id=`) with Apply and Discard.
- Environments page (A22-T5, V2-D1595): `/xrm/admin/environments` shows the changeset ledger, the applies
  waiting for approval, and a plan of uploaded changeset files against this deployment; promotion stays in
  `attome promote`.
- Commerce agent actions (F8-T11, V2-D1595): `commerce.product_answer`, `commerce.order_track`
  (shopper-verified by phone or email) and `commerce.draft_product_description` (Arabic and English, nothing
  saved), all read-only, on the default agent.
- Product reviews and risky orders (F8-T8, V2-D1595): verified-buyer reviews through
  `POST /{keyword}/api/v1/shop/reviews`, every one pending until a person publishes it, published ones at
  `GET /{keyword}/api/v1/shop/products/{product_id}/reviews`; risk signals (cash on delivery above
  `commerce.risk.cod_limit`, repeated failed card payments) open a `risky_order_review`, which holds
  fulfilment with a `fraud_check` hold while open.
- Abandoned carts (F8-T9, migration `0376`): with `commerce.abandoned_cart.enabled`, idle portal carts of
  consenting buyers become one `cart.abandoned` change-feed event for marketing journeys; settings
  `commerce.abandoned_cart.enabled` and `.idle_minutes`.
- Monthly revenue close (F11-T7): `POST /api/v1/ledger/revrec/close` and `POST /api/v1/ledger/revrec/close/{id}/post`;
  a job recognises the month's lines and writes deferred and unbilled balances (billed to date from issued
  invoices for the contract's source), the controller approves, and the revenue posts through the
  `revrec_close` posting rule, one entry per product, locking the lines. See `docs/revenue-close.md`.
- Shipping and guest checkout (F8-T7, migration `0375`, sales pack changeset `0033`): shipping zones and
  rates quoted at `GET /{keyword}/api/v1/shop/shipping`; `POST /{keyword}/api/v1/shop/guest/start` texts a
  one-time code and `POST /{keyword}/api/v1/shop/guest/confirm` (with `Idempotency-Key`) places the order with
  shipping, offers and VAT recomputed, cash on delivery or a payment link; settings `commerce.guest_account`
  and `commerce.vat_rate`; `order.shipping_total` and `order.payment_status`.
- Promotions and coupons at checkout (F8-T6, sales pack changeset `0032`): percent, amount, buy X
  get Y, free shipping and bundle offers applied after the list price and before VAT, eligibility by a
  rule, `?coupon=` on `POST /{keyword}/api/v1/shop/cart/checkout`, coupon limits enforced under a lock
  per code, and the discount and promotion kept on each order line. `CheckedOut` gains `discount_total`
  and its `total` is after offers. See `docs/portal-shop.md`.
- Shop sync (F8-T2, sales pack changeset `0031`): a `commerce` connector kind and the platform-neutral
  shop order, customer and product with the `ShopPlatform` trait (attome-integration), and
  `attome_sales::shop_sync::upsert_from_source`, which writes them through the record engine once per source
  id: customers matched to contacts by E.164 phone or email, products by SKU, orders with `source`
  `shop:<platform>`, the shop's number and currency, under the contact's account or the connection's new
  `default_account_ref`. See `docs/shop-sync.md`.
- Commerce records (F8-T1, sales pack changeset `0030`): `shop_connection` and `shop_sync_map` (unique by
  connection, kind and source id), `shop_connection` unique by name, `promotion`, `coupon` (unique code) and
  `coupon_redemption`, `shipping_zone`, `shipping_rate`, `product_review` and `risky_order_review`, with
  Arabic labels; promotions, coupons, shipping rates and products are audited. No card data is stored.
- Call extraction (D22-T6): after a call is analysed, one model call over the redacted transcript proposes
  its questions, objections, next steps, price mentions and scorecard answers (proposed only), each tied to
  a moment the transcript has; within the AI budget; the analysis keeps the model's id.
- Quality reviews of closed cases (G1-T4, platform changeset `0090`): with
  `service.quality_review.sample_size` above 0, each week every agent's resolved or closed cases of the week
  before are sampled (the same pick on a rerun, a case once) into `service_quality_review` records for the
  agent's manager to score on tone, accuracy and process.
- Call trend aggregates (D22-T9, platform changeset `0089`): a nightly job rebuilds yesterday's
  `call_daily_aggregate` rows per team (calls, talk share, question rate, scorecard yes-rate, tracker
  hits), read by three stored queries.
- The subscription money path is tested end to end (F3-T15): create, amend mid-period, plan and run
  billing, cancel at term end, the churn event, the licence gate and the price-amendment privilege.
- The portal shop pages (F7-T2, `/shop/{keyword}`, `@attome/xrm/portal/store`): products with search,
  quick order by SKU, the cart and checkout, and My orders with tracking, in English and Arabic;
  `GET /{keyword}/api/v1/shop/orders` lists the account's orders.
- The portal shop (F7-T1, migration `0374`, sales pack changeset `0029`): with `commerce.enabled` on,
  portal members see the orderable products marked `portal_visible` that have a price for their account,
  keep a cart (`/{keyword}/api/v1/shop/...`) and check out into a draft order written as the portal's
  service user, with an approval request above `commerce.approval_limit`. See `docs/portal-shop.md`.
- Revenue contract changes (F11-T6, V2-D1588, migration `0373`): `POST /api/v1/ledger/revrec/changes`
  previews an amendment, change order or credit note as a separate contract, a prospective change or a
  cumulative catch-up (IFRS 15 by change kind, overridable), and `.../{id}/apply` or `.../{id}/discard`
  decide it; recognised and locked lines never change. See `docs/revenue-contract-changes.md`.
- Call analysis (D22-T5, V2-D1588, migration `0372`): with `callintel.enabled` on, a call's finished
  transcript gets a redacted copy (emails, phones and IBANs masked) and one analysis per transcript version
  in the background: talk patterns and exact-term tracker hits, for calls whose speakers are labelled staff
  and customer (others are skipped). Transcript segments now keep the speech endpoint's speaker label.
  See `docs/call-analysis.md`.
- The Work item base is a platform entity and the service ticket extends it (G1-T1, V2-D1588, platform
  changesets `0087` and `0088`): the ticket's `description` becomes rich text, its title, status, priority
  and description are the base's copies and it gains `due_date`, so "all my work items" lists cases too.
  `library-core` keeps adding `party_ref` to the base.
- Paying and removing a card on the portal (F5-T14, V2-D1588): as the portal's service user,
  `POST /{keyword}/api/v1/billing/invoices/{id}/pay` makes a payment link for an open invoice of the
  account and `DELETE /{keyword}/api/v1/billing/payment-methods/{id}` removes a saved method; the audit
  names the portal user.
- Subscription changes on the portal (F3-T13, V2-D1588): a portal's service user
  (`webportal.service_user_ref`, platform changeset `0086`, set through the portal admin PATCH) runs
  `POST /{keyword}/api/v1/billing/subscriptions/{id}/quantity` (within the line's new
  `portal_min_quantity`/`portal_max_quantity`, billing pack changeset `0025`, from today, prorated) and
  `.../{id}/cancel` (term end only); the audit event names the portal user.
- Case links (G1-T1 in part, platform changeset `0085`): `service_case_link` ties a case to another as
  `parent`, `related`, `duplicate_of` or `caused_by`, with Arabic labels. Moving the ticket onto the Work item
  base still waits on where `work_item` lives, and `resolution_article_ref` on a knowledge-article entity.
- Payments on the portal (F5-T14, read part): with `billing.portal.payments` on, a portal user sees their
  account's open invoices (`GET /{keyword}/api/v1/billing/invoices/open`) and saved payment methods without
  their tokens (`GET /{keyword}/api/v1/billing/payment-methods`). See `docs/billing-portal.md`.
- Subscriptions on the portal (F3-T13, read part): with `billing.portal.subscriptions` on,
  `GET /{keyword}/api/v1/billing/subscriptions` shows a portal user their own account's subscriptions with
  the lines in force and the charges to come. See `docs/billing-portal.md`.
- Customer order updates (F6-T15, migration `0371`, fulfilment pack changeset `0009`): with
  `fulfilment.customer_updates` on, an order's updates contact who granted `order_updates` is told by email
  and text when a shipment leaves, goes out for delivery or is delivered, and when the order is late,
  once per step, through the `fulfilment.*` templates in English and Arabic. With `fulfilment.portal`
  on, `GET /{keyword}/api/v1/fulfilment/orders/{order_id}` shows a portal user their own account's order
  line by line with shipments and tracking numbers. See `docs/fulfilment-customer-updates.md`.
- E14: first-party web visitor tracking (script, collection, sessions, identification, visits on the
  timeline, alerts, retention), documented in `docs/marketing-tracking.md`.
- Website tracking screen (E14-T12, `/xrm/marketing/tracking`, marketing pack changeset `0019`): per
  tracked site, the embed code to copy, visits over 7, 30 or 90 days with how many were by known people
  and the top sources, landing pages and campaigns (`GET /api/v1/marketing/tracking/report`,
  `marketing_tracked_site.read`), and who is on the site now. Arabic mirrors the layout.
- Tracking retention and erasure (E14-T11, migration `0370`): a nightly job rolls each site's page views
  older than its `retention_days` (395 by default) into `marketing_web_daily`, drops whole months of
  `marketing_web_event` once past the longest retention of any site, and deletes sessions past their
  site's retention. Erasing a contact or lead removes their web sessions, every session of the same
  visitor, those sessions' events and their visit summaries. While `marketing.tracking` is on and the
  privacy pack is installed, a draft `processing_activity` named "Website tracking" is created once.
- Likely company of a website visit (E14-T10, migration `0369`): with `marketing.tracking_company` on,
  a site's `company_recognition` on and an integration connection named `ip_company` configured, a
  session's truncated IP is sent to that provider (`GET {base_url}/{ip}`, `company.name` and
  `company.domain` or top-level `name` and `domain`, two seconds, answers cached 24 hours) and the
  company is stored on the session as `likely_company`, with `likely_account_ref` when exactly one
  live account has that `email_domain`. Never on a person; without the connection nothing is sent.
- A marketing form can ask for sales (`intent` = `contact_sales`, marketing pack 0018): submitting it hands a
  nurtured person to sales at once (E9-T5).
- Marketing nurture is documented in `docs/marketing-nurture.md` (E9-T13).
- Agent tools `nurture.suggest_content`, `nurture.draft_summary` and `nurture.find_stalls` (E9-T10), for
  programmes with `agent_suggestions_enabled`; read-only.
- A lead's and a contact's form have a Nurture tab (E9-T11): a pending hand-off to accept or return
  (with a reason and a wake-up date, its Hijri date shown), the person's nurture programmes, the content
  they have seen and their hand-offs, in English and Arabic.
- Hand-off and nurture routes (E9-T8): `POST /api/v1/marketing/handoffs/{id}/accept` and `.../return`
  (assignee, their manager or an administrator), `GET /api/v1/marketing/handoffs`,
  `GET /api/v1/marketing/people/{person_id}/nurture-history` and
  `GET /api/v1/marketing/nurture/programs/{id}/stats`.
- Nurture pauses while sales works a person and recycles returned hand-offs (E9-T6): with
  `pause_enabled`, an active sales sequence, a meeting in the last 14 days or an open hand-off holds the
  drip a day at a time (paused and resumed are audited); a returned hand-off starts the person's
  nurture again on its wake-up date when the programme has `recycling_enabled`.
- Hand-off to sales (E9-T5): a nurture programme names a points model and a hand-off score
  (`handoff_score_model`, `handoff_threshold`, marketing pack 0017); when a nurtured person's score rises
  to it they are handed off once (a `marketing_handoff` with a summary), qualified, assigned (D4 for a
  lead), given a due time from the SLA hours and their owner notified. Migration 0368.
- Five nurture programme journeys (flow templates) and two lifecycle stored queries, leads and contacts
  per lifecycle stage, in the marketing pack (E9-T9, changeset 0016).
- Seven starter journeys in the marketing pack (E8-T11), as flow templates: welcome, onboarding, event
  reminder, abandoned form, re-engagement, renewal reminder and post-purchase feedback, in English and
  Arabic; each becomes a draft once its email designs are named.
- Marketing lists and segments are documented in `docs/marketing-segments.md` (E7-T14), with the list
  routes: `/api/v1/marketing/lists/{id}/` `members`, `members/remove`, `imports`, `refresh`, `count`,
  `sample`, `explain/{person_id}`, `members-as-of` and `usage`.
- Nurture drips (E9-T3): the journey step `marketing.nurture_run` puts a person in a nurture
  programme on the track that fits them and waits until they leave it; a tick every minute (job
  `marketing_nurture_tick`) sends each person the next email of their track they have neither seen
  nor been sent, through the journey rules, one per the programme's `cadence_days`. Opening or
  clicking an email from a saved design marks it seen. Migration 0367.
- A journey in the workflow editor (E8-T13, part two): live counts on each step (read every ten
  seconds), a person's path replayed step by step on the graph, and on publish the version-move
  choice with who waits where (`GET /api/v1/marketing/journeys/{id}/versions/{version_id}/preview`)
  before `POST .../publish`; new entry point `@attome/xrm/marketing/journey`. In Arabic the canvas
  runs right to left, node types are named in the user's language, and a wait shows its Hijri date.
- The workflow editor offers the steps modules contribute (E8-T13, part one): `GET
  /api/v1/workflow/step-handlers` lists each registered step with its module, whether this deployment
  may run it and the JSON Schema of its settings; the node picker has a "Steps from modules" section
  (a journey's send email, nurture, waits, splits, list and campaign steps), and a step's settings are
  edited through a form built from its schema, labelled in English and Arabic.
- Agent tool `segment.draft` (E7-T11, administrators): a marketing segment's query drafted from a
  description, checked by the stored-query publish checks, with its estimated size and the calls that
  save it; nothing is saved.
- Agent tools `journey.draft`, `journey.explain_person` and `journey.suggest` (E8-T12): a drafted
  journey graph with its diff and the call that saves it as a draft (nothing saved or published), a
  person's path explained, and where a journey loses people or gets blocked.
- A marketing list's form has a Segment tab (E7-T12): the estimated size, an exact count on request,
  how many can be emailed for a consent purpose, a sample of up to 20 people with why each is in or
  out, and the sends, programmes and journeys that use the list, in English and Arabic.
- Business-time math in the browser (Z12-T11): `GET /api/v1/admin/calendars/{id}/expanded` returns a
  calendar with its layers merged and holidays resolved, and `RulesEvaluatorService` gains
  `calendarAdd`, `calendarBetween`, `calendarNext` and `calendarIsWorking`, the server's own code built
  to WebAssembly.
- A document template's form previews it as you type, with the server's renderer built to
  WebAssembly (Z13-T9), on sample values; when the module cannot run, a saved template falls back to
  `POST /api/v1/admin/templates/preview`.
- Seven starter journeys in Arabic and English in the marketing pack, as drafts (E8-T11): changeset
  0016 also gives `marketing_journey` the fields `name` and `name_ar`.
- Role grant conditions can name the caller and follow one lookup (V2-D1532 (2)): the values `@me` and
  `@my_teams` compare a lookup with the requesting user or their teams, and a field written
  `lookup.field` (say `partner_account_ref.partner_manager_ref`) matches through the record the lookup
  points at. Both ends are checked at save; a hop that stops resolving denies. See
  `docs/access-model.md`.
- Marketing segments run as the reader (E7-T8): a list refreshes as its owner, or, once granted
  wide access (`wide_access_granted`, needs `marketing_list.grant_wide_access` and is an Access
  security event), as the marketing user the setting `marketing.segment_user` names; a wide list with
  none set is refused (`segment.no_marketing_role`). Marketing pack changeset 0014 adds the privilege.
- Marketing email deliverability is documented in `docs/marketing-deliverability.md` (E6-T15): the
  dashboard and send figures, the pre-send check, alerts, sunset, blocklists, reputation and DMARC report
  upload, with what is off by default and how to switch each on.
- Segment housekeeping (E7-T10): a scheduled or live marketing list unused for 90 days is paused
  nightly (job `marketing_list_pause_unused`) and resumes when a list route reads it. Marketing pack
  changeset 0015 ships four starter stored queries over contacts (engaged in the last 90 days, new
  this month, unengaged for 6 months, customers by lifecycle stage) to build segment lists from; a
  list's `query_id` may now name its stored query as `<entity>/<name>`.
- Agent tools `segment.explain_change` and `segment.lookalike` (E7-T11): why a marketing list's size
  changed between two dates (entered and left grouped by reason), and look-alike conditions from the
  choice values clearly more common among its members than overall.
- Journey routes, part one (E8-T10): `GET /api/v1/marketing/journeys/{id}/counts`,
  `GET .../people/{person_id}/path`, `GET .../enrolments` (reader-scoped, one person entity a page at
  a time), `POST .../enrolments` (up to 1,000 readable contacts or leads,
  through the journey's re-entry rule and cap; `is_test` for test runs) and
  `DELETE .../enrolments/{enrolment_id}` (the enrolment ends as `removed`, its run is cancelled), and
  `POST .../pause` and `.../resume` (the journey and every one of its runs pause and go on together;
  Configuration security events), `POST .../publish` (a draft goes live with the journey's
  `publish_role`, people kept or moved by `version_mode`), and `POST .../simulate` (the published version for up to 20 sample
  people, nothing written or sent).
- Journey insight (E8-T9): node counts (entered, waiting, passed, blocked, exited) are recomputed every
  30 seconds for versions with recent runs (job `marketing_journey_counts`); `counts` adds the goal
  conversion and `person_path` lists a person's nodes, blocks and exit, for callers with
  `marketing_journey.read`. Erasing a person (DSR, direct or replayed) now also deletes their journey
  enrolments, blocks and message log and cancels their running journeys, through a new engine hook
  (`EngineModel::erasure_hooks`, `attome_core::erasure_hook`). Migration 0366 grants the runtime role
  DELETE on those three tables.
- Data governance is documented in `docs/data-governance.md` (L3-T10): domains, roles, policies and
  exceptions, the steward inbox, governed change, certification, coverage and the agent tools.
- Marketing list routes (E7-T9): `POST /api/v1/marketing/lists/{id}/refresh` queues a refresh (202,
  one waiting per list, job `marketing_list_refresh`); `GET /api/v1/marketing/lists/{id}/members` pages
  the current members the caller may read; `GET /api/v1/marketing/lists/{id}/usage` names the email
  and SMS sends, nurture programmes and live journeys that use the list. Changing what a list holds
  (kind, query, target, account expansion or its combinations) while a live journey takes entries from
  it answers `409 list.in_use` unless the `PATCH` carries `Attome-Confirm: list.in_use`; any record
  check may ask for a confirmation code this way (`attome_core::record_check::confirmed`).
- Partner pack changeset 0009 (F9-T11, internal part): a Partners menu and the channel manager's
  queues as views (registrations, tier proposals, MDF requests and claims waiting for a decision), and
  Arabic labels for the partner statuses.
- Partner pack changeset 0008 (F9-T8): the internal Channel Manager role reads and decides the
  registrations, tier proposals and MDF of the partners whose `partner_manager_ref` is the caller;
  `mdf_request` and `mdf_claim` gain `partner_account_ref`, always set from the fund, and the
  `partner_admin` portal role now reads its own partner's MDF requests and claims.
- A partner administrator lists, invites and deactivates its own partner's portal members
  (`/{keyword}/api/v1/partner/members`, F9-T8).
- Changesets run a `data_step` of kind `split` (A1-T8's attribute split), `copy`, `set_default`,
  `map_values` or `convert` when applied (A22-T4).
- Journey email step `marketing.send_email` with consent, suppression, sunset, quiet-hours and weekly
  cap checks, once per run and step, and a test mode; settings `marketing.weekly_message_cap` and
  `marketing.journey_quiet_hours` and `marketing.journey_calendar_ref` (E8-T6, migration 0365).
- Marketing sunset policy: one re-engagement email after `sunset_months` without engagement, sunset
  14 days later if still unengaged, back on an open, click, form submission or reply (E6-T9).
- Status subscribers: email and webhook subscriptions with consent and a confirmation link, one-click
  unsubscribe, an RSS feed, and notices of public incident updates and maintenance (AB11-T6,
  migration 0364).
- Field service pack: the technician app (Today and Job menus over four new views) and work orders,
  tasks, lines and time entries marked offline (I4-T1).
- Deleting a field or finishing a large type change retires the old column (renamed, values intact)
  instead of dropping it; a daily job drops it after `records.contract_period_hours` (a week) once
  every node has switched (Y12-T9, migration 0363).
- `GET /api/v1/public/status`: the public status (public components, incidents and maintenance) for
  anyone without signing in, while `ops.status.enabled` is on; 404 otherwise (AB11-T8).
- A copy of the public status page hosted apart: English and Arabic HTML and `status.json`, with
  Gregorian and Hijri dates, written to a bucket (`ops.status.bucket`) and/or POSTed to a webhook
  (`ops.status.webhook_url`) within a minute of a change (AB11-T7, migration 0362).
- An account enrichment run ends by suggesting Arabic forms of the Latin legal names it left without
  one, made and charged as the person who queued the run (D24-T8).
- CRM pack `0012`: the Global Account Manager role reads and updates the accounts, contacts and
  opportunities owned by everyone under its holder in the position hierarchy, so a group's manager
  sees its subsidiaries (D2-T2).
- Workflow test cases (M4-T2): publishing a workflow version runs the customer tests that simulate it on
  the draft about to go live; `GET /api/v1/workflow/definitions/{id}/versions/{version_id}/coverage` lists
  the steps no case reaches, and the editor shows it; `POST /api/v1/workflow/instances/{id}/test` turns a
  failed run on a record into a test (the run screen's Make a test from this run).
- Acceptance scripts (T7-T4): a customer test whose definition is a `checklist` is run by a person on
  `/xrm/acceptance-scripts` (`GET /api/v1/acceptance-scripts`, `POST /api/v1/acceptance-scripts/{id}/runs`),
  never by an automatic runner. Customer-test steps take `{"$ref": "<name>"}` and `{"$ref": "@caller"}`.
- A publish quality report (T1-T4): the model validate preview adds `performance` findings and
  `quality_gate`; the setting `model.publish.quality_gate` (`warn`, `block`) makes accessibility and
  performance findings refuse a publish.
- Golden workflows for the vertical packs (X3-T2 to X11-T2): `packs/<pack>/golden/golden.json`, run by
  the `pack_golden` tests in the release gate.
- The steward inbox, cover and coverage (L3-T3, L3-T4, L3-T6, L3-T7): `GET /api/v1/governance/inbox`, a
  deputy's cover while the steward is out of office, a daily escalation of overdue items to domain owners,
  `GET /api/v1/admin/governance/coverage`, `.../domains/{id}/scorecard` and `.../evidence`, and the
  governance screens for the inbox, coverage and the domain tree with its roles and policy register.
  Data domains now carry `parent_ref`. Disabling a user who still holds governance roles answers
  `409 governance_roles_held` with `roles`.
- Recurring imports read SFTP (over the machine's OpenSSH client, the key from an integration
  connection) and email attachments (a mailbox integration's mail to the import's address) (A23-T12).
- The upgrade rehearsal runs opted-in customers' tests (`attome release --check --customer-tests <dir>`):
  blocking failures fail it, others become upgrade notes (AC5-T11).
- Package install preview against the deployment's trusted publishers (`packages.trusted_publishers`,
  `POST /api/v1/admin/packages/preview`) (T8-T2).
- Free enrichment sources (the commercial register, the National Address, the company website), the
  `enrich_records` job with `enrichment.daily_limits`, and the agent tools `sales.enrich.record`,
  `sales.enrich.list`, `sales.account.brief` and `sales.suggest_arabic_names` (D24-T5, D24-T8, D24-T9).
- A live entity can be made to extend a base (G1-T1's prerequisite): `PATCH /api/v1/admin/entities/{id}`
  takes `extends_entity_id`; a field of the same name becomes the base field's copy (its type must match),
  the base's other fields are copied in, an entity extends one base at most (409) and never loops. The
  re-base is recorded as an `update_entity` operation, and changesets carry `extends` (the base's logical
  name) on `create_entity` and `update_entity`; bundles export it too.
- A customer test from a record in one step (T7-T4): `POST /api/v1/admin/customer-tests/from-record`
  re-creates a record the caller can read from its copyable fields and checks each still holds its value
  once saved, so a rule, default or flow that changes it shows; the customer tests screen drafts one from an
  entity and record id and opens it in the editor, and marks nightly and flaky tests.
- Publishing a metadata object runs only the customer tests it can affect (T7-T2): the entities its L5
  references name (and the entity or workflow itself) against the entities and flows each test touches.
  `POST /api/v1/admin/model/{kind}/{id}/validate` with `run_tests: true` runs those tests and returns their
  results as `tests` in the preview.
- Customer tests marked `live_safe` run every night against the live configuration (a test always rolls
  back, so the check is read-only), as their author; failures alert the administrators, and a test whose
  runs on one test and configuration version both passed and failed is flagged flaky (`flaky_since`) until
  it is edited. Each run keeps `test_version` and `config_version` (migration 0357) (T7-T3).
- Customer tests state permissions and flow outcomes (T7-T1): an expectation `{"entity", "action", "allowed"}`
  checks whether the acting role or caller holds the entity privilege, and `{"flow", "entity", "ref", "status",
  "reaches"}` simulates the published workflow on the record the test left (nothing it would do happens) and
  checks its status and the nodes it reaches, through the new `attome_core::WorkflowSimulator` seam.
- WhatsApp numbers and their templates (J5-T3, `/xrm/admin/whatsapp`): connect a WhatsApp Business number
  (its Meta ids, with the access token and app secret sealed), sync its approved templates from Meta
  (`POST /api/v1/admin/integrations/whatsapp/{id}/templates/sync`; added, updated and no-longer-approved
  ones removed, variable maps kept), list them (`GET .../whatsapp/numbers`, `GET .../whatsapp/{id}/templates`)
  and map each template variable to the field that fills it (`PUT .../whatsapp/templates/{template_id}/variables`
  with `If-Match`). Migration 0356.
- A base entity's records across every entity that extends it are one read (A1-T5):
  `GET /api/v1/bases/{base}/records` lists them due first with their entity, owner, status and due time,
  filtered by `owner=me` or a user and by `status`, each entity under the caller's own record security.
  The index (`base_record_index`, migration 0355) takes `status` and `due_at` (or `due_date`) from the
  base's own fields, which every child carries, and follows each write through the `BaseIndexSweep`
  change-feed job; `POST /api/v1/admin/bases/{base}/reindex` rebuilds a base in the background.
- Web crawling into knowledge is documented (K6-T14): `docs/web-crawling.md` covers who manages
  sources, every setting, a crawl and its safety rules, runs, imports and review, watch-only sources, the
  agent tools and the configuration. Routes: `/api/v1/webcrawl/targets` (GET, POST), `/{id}` (PATCH,
  DELETE), `/{id}/recrawl`, `/{id}/pages`, `/{id}/import`, `/{id}/runs`, `/{id}/changes`. The page list says
  each page's `language` (K6-T11).
- Agents gain two read-only website-source tools: `webcrawl.propose_scope` proposes include and exclude
  path patterns from the pages a crawl found (main sections in; tags, search, sign-in and feeds out) for a
  person to put on the source, and `webcrawl.summarise_changes` says in a few lines what one run changed
  (one model call; none when nothing changed). Crawling and intranet hosts stay with administrators (K6-T12).
- Knowledge managers run website sources: the new Knowledge Manager role template (knowledge data
  sources and items) opens the webcrawl admin routes beside the Integrations administrators, except that
  only an administrator sets an intranet host or a credential. `PATCH /api/v1/webcrawl/targets/{id}`
  changes a source's settings with `If-Match` (stale is `409 version_conflict`; targets now carry
  `row_version`), `GET /api/v1/webcrawl/targets/{id}/runs` lists each crawl with its pages and the items it
  imported, updated or flagged (migration 0354), and `GET /api/v1/webcrawl/targets/{id}/changes` lists the
  items a recrawl changed that wait for review (K6-T10).
- The data model as a diagram (`/xrm/admin/data-model`): pick an entity to see what it looks up, its
  many-to-many links, the entity it extends and the entities extending it (dashed), mirrored in Arabic;
  the panel beside it lists the attributes with type, sensitivity and lookup target, and before a delete,
  rename or type change shows what uses the entity or field and what would break (A1-T14, read only).
- Contract management is complete (W1-T17): the guide `docs/contracts.md` covers the smallest setup
  (repository and renewal reminders), drafting, the playbook, approval, negotiation and signature, with
  every setting and job. Its routes: `POST /api/v1/contract/contracts/{id}/draft`, `.../compare`,
  `.../share-for-review` and `.../send-for-signature`; `GET`/`POST /api/v1/contract/review/{token}`;
  `POST /api/v1/contract/imports/{id}/propose` and `.../accept`;
  `POST /api/v1/contract/counterparty-match/run` and `/api/v1/contract/counterparty-proposals/{id}/decide`.
- Agents gain `contract.answer`: a question about contract terms answered only from the clauses of
  contracts the caller may read, each clause and its contract read as the caller before a model sees
  it, with citations to the clauses used; it declines when they do not answer it, and a confidential
  contract a viewer may not read is never evidence (W1-T12).
- Contracts are negotiated in rounds (migration 0353): `POST /api/v1/contract/contracts/{id}/share-for-review`
  emails the counterparty a link valid for `contract.review_link_days` (14 by default) and closes the
  round before. Through the public `GET`/`POST /api/v1/contract/review/{token}` the counterparty reads
  the current version, comments, and sends back a PDF or Word version (at most 7 MB), which ends the
  round; once the virus scan passes, the `ContractReviewSweep` job sets it on a `counterparty_upload`
  version and queues its comparison with the version before. Each round is a note on the contract's
  timeline; the link shows nothing of other contracts and no internal note (W1-T8).
- Every AI agent has a generated permission test: for each action its policy allows, the cases its
  owner may not do must be refused and the consequential ones must need approval. It runs when an
  agent is made active or an active agent's policy changes, and a failure refuses the save; the agent
  form's Permissions tab runs it on demand and shows past runs, through
  `POST /api/v1/admin/ai/agents/{id}/permission-test` and `GET /api/v1/admin/ai/agents/{id}/permission-tests`.
  Every seeded agent passes it (AH7-T7).
- An approved contract can be sent for signature (`POST /api/v1/contract/contracts/{id}/send-for-signature`,
  migration 0352): its latest drafted file is filed as a document and sent to the signers in order through
  an electronic signature envelope. When everyone has signed, the `ContractSignatureSweep` job adds a
  `signed` version holding the file and moves the contract to active as the person who sent it; a declined
  or voided envelope ends the signing with the contract still approved. National identity signing (Nafath,
  UAE Pass) is refused until its connectors exist.
- Contracts are approved under a plan (contract-management pack 0007): submitting a draft holds it in
  review until a contract manager approves, Legal too when the playbook check marked a deviation that
  needs legal, and Legal again above a value of 1,000,000; a rejection returns it to draft. Submit,
  activate and terminate each need their own privilege (W1-T9).
- An approval step can name its approvers by role name (`role_name:Legal`), so a pack's approval
  plan can name a role it ships. A state transition held for approval now judges each step's
  `skip_unless` against the record itself (every field, null when empty); a step whose condition
  cannot be judged still runs, and when every step would be skipped a person still decides.
- Old contracts come in through their text: `POST /api/v1/contract/imports/{id}/propose` proposes a
  contract import's fields (counterparty, dates, value and currency, renewal and notice terms) and
  obligations with a confidence each, and `POST /api/v1/contract/imports/{id}/accept` creates the
  contract and obligations from the proposal a person reviewed. Agents gain the read-only
  `contract.review_against_playbook` and `contract.summarise` (W1-T12).
- A crawled page's links to PDF, Word and Excel files in scope are fetched by their own background
  job (up to 20 MB, conditional on the file's ETag), stored as a document on the source's Data Source
  through the upload pipeline's virus scan, and once clean their extracted text is imported like a
  page's (K6-T6).
- A crawled page with the same text as an imported page of the source becomes its alias instead of
  a second knowledge item, and a page missing from two complete crawls in a row has its item retired
  (`expired`, so answers stop citing it; the item and its history stay). The import's answer gains
  `aliased_count` (K6-T7).
- `POST /api/v1/admin/ai/agents/{id}/permission-test` runs an agent's permission test on demand and
  `GET /api/v1/admin/ai/agents/{id}/permission-tests` lists past runs (AH7-T4).
- A text attribute can be split into other text attributes, a full name into its parts:
  `POST /api/v1/admin/entities/{entity_id}/refactor/preview` shows what each row would get and which
  rows cannot be split, and `POST /api/v1/admin/entities/{entity_id}/refactor` runs the split as a
  data step run that pauses, resumes and is cancelled like the others. Each target is a rule
  expression over the source; the rule language gains `word`, `word_count` and `split_part` for it.
  `POST /api/v1/admin/entities/{entity_id}/refactor/option-set-preview` groups a text attribute's
  values into options (trimmed, case-folded, Arabic letters normalised, plus a merge map) and answers
  the `conversion.map` for the field's type change to `choice` (A1-T8).
- Email campaigns can A/B test up to five versions: `variants` and `ab_test` on
  `POST /api/v1/marketing/lists/{id}/email/send` send each version, tracked, to its share of the
  recipients (1,000 each by default) and hold the rest; after the window (four hours by default)
  the version with the better open or click rate, or the leader when none is clearly better, goes to
  the held recipients. Needs `email.tracking.enabled`; people who withdrew `email_tracking` are not
  tracked. Opens and clicks come through `GET /api/v1/marketing/o/{token}` and
  `GET /api/v1/marketing/c/{token}/{n}` (E4-T1).
- A recrawl that changes an imported page updates its knowledge item as the item's next `version`;
  an item someone published from a `review` source keeps its text and is marked `needs_review`, and
  importing the page again replaces it. An `automatic` source imports its new pages, published, after
  every crawl. The import's answer gains `updated_count` (K6-T4).
- Contract playbook rules are checked on every save of a contract or one of its clauses: deviations
  are kept in the contract's `playbook_deviations`, and a `block` rule refuses the save with a 422
  naming the clause (W1-T5).
- Making an AI agent active, or changing an active agent's policy, runs the agent's permission test
  in the save and refuses it with a 422 listing what failed (AH7-T3).
- Dashboards and chart views draw 15 more chart types: stacked bar, combo, waterfall, treemap, sunburst,
  sankey, radar, polar, heat map, calendar heat map, Pareto, control, scatter, bubble and range area,
  in both reading directions and with a table of their values. ECharts draws them and loads only on a
  page that shows one. The widget types that need a measure, a bin or a date pair no definition can
  produce yet stay unsupported: histogram, box plot, Gantt, timeline, candlestick, distribution,
  correlation matrix and cohort chart (P6-T1).
- `attome config pull|plan|diff|push|rollback` move a deployment's configuration as a folder
  through its admin API (T4-T2).
- `attome upgrade check --manifest <file>` reports, before an upgrade, whether a signed release can
  go ahead: version path, dependencies, free disk, the last proven restore and deprecated features
  in use, as text or `--json`, exit 5 on a fail. `attome upgrade sign-manifest` signs a manifest
  (AB8-T2).
- Leads can be offered to a partner with a time limit: `POST /api/v1/partner/leads/{id}/offer`, the
  portal's `accept` and `reject`, and an hourly return of lapsed offers and of accepted leads
  untouched for `partner.lead_stale_days` days (F9-T4).
- Encrypted attributes (Q19-T1): with `storage.attribute_encryption_key` set, a text field with a
  confirmed personal, financial, health or secret label can be created with
  `options.encryption.mode` `randomised` or `deterministic`. Its values are sealed on write and opened
  on record reads and `query/execute`; `eq`, `neq` and `in` on a deterministic field go through a blind
  index. Audit records the change without the value; exports, reports, search and history hold the sealed value.
- Encrypted attribute key rotation (Q19-T3): the `attributes` rewrap domain moves every encrypted
  field and its blind index onto the active key, in resumable batches. `/api/v1/commission` routes are
  described in the commission guide (F10-T17).
- Partner portal roles (F9-T8): `partner_admin`, `partner_sales` and `partner_service` read only their
  own account's rows. Assigning one binds the person to the partner of their contact and enforces
  `partner_user_limit`.
- Selective promotion (A22-T3): `attome promote --only <entity,...>` moves those entities and what they
  need as a bundle marked `partial`, which leaves everything else on the target alone.
- Version preview (A22-T4): `GET /api/v1/admin/metadata/versions/{version}/preview` shows what a switch
  to that version would add, remove and change.
- Partner performance (F9-T9): a `partner_performance_snapshot` per partner per day for the portal
  scorecard, written nightly, with internal stored reports and `lead.partner_offered_at` and
  `partner_responded_at`. `mdf_attributed_revenue` stays empty until funds link to deals.
- `POST /api/v1/admin/model/apps/{app}/retire` and `attome app remove <app> --yes` (A21-T4): retire an
  app's objects in one transaction, refused while something outside the app refers to them; importing
  the app again brings them back.
- `attome app export|install|remove` (A21-T4): moves one app's metadata objects as a unit; install
  shows what is new and changed and publishes them with `--yes`; remove lists what the app holds and
  what stays behind, and removes nothing yet.
- `attome promote --dir <dir> --to <target> [--copy <target>] [--at <time>] [--report <file>]`
  (A22-T2): plans on a named environment, applies to a masked copy first, waits for the time, applies
  through the target's approval rule and writes a release report.
- `attome upgrade apply`, `rollback` and `contract` (AB8-T7): apply refuses a failing check, names a
  restore point, migrates, restarts and waits for ready; rollback returns to the recorded binary
  until contract SQL has run, which only `contract` does, after each file's hold period and against
  the signed manifest's digests. After the restart apply now verifies the migration count, audit
  chain, entity reads, sealed values, metadata drift and a refused no-role key, stores signed evidence
  and records the outcome through the audited API; it now also requires `--base-url`,
  `--admin-key-file`, `--no-role-key-file`, `ops.drill_signing_key_path` and a manifest
  `migration_count`.
- Partner pay (F10-T12): `plan_participant.partner_account_ref` names a partner in place of a user
  (publishing refuses a participant with neither or both); a won deal naming the partner credits it,
  and `GET /{keyword}/api/v1/partner/statement` returns its own statement to a partner portal session.
- Partner recruiting (F9-T6): `POST /{keyword}/api/v1/partner/applications` takes a public
  application, matched to an account by name or email domain;
  `POST /api/v1/partner/applications/{id}/decision` approves it into a partner account and an invited
  portal administrator, or rejects it; `POST /api/v1/partner/applications/{id}/agreement` sends the
  agreement for signature, and signing adds three onboarding items due at 30, 60 and 90 days.
- Partner tiers are re-evaluated on each fiscal quarter's first day into `tier_change_proposal`
  rows; `POST /api/v1/partner/tier-proposals/{id}/confirm` and `/dismiss` decide them (F9-T5).
- Portal privacy requests (R1-T2): `POST`/`GET /{keyword}/api/v1/me/privacy-requests` let a signed-in portal user ask for access, portability, rectification, restriction, objection or erasure of their own data, re-entering their password to prove who they are, and follow each request's status and deadline; the request is a data subject request about their verified email, with the deadline the deployment's law sets. The portal app's My data page uses them.
- Portal sign-ups and contacts (D1-T3): with the crm pack (changeset 0010: `webportal_user.contact_ref`, `contact.portal_review`), a verified portal sign-up is linked to the one live contact with its email address, in the verification's own transaction and audited; with none or several, a new contact pending review is created, owned by the portal's owning team. A name never matches on its own.
- Customer flags from the CLI and for agents (T6-T4): `attome flags list|get|set|off-now` (`admin.deployment`; changes need `--yes`), and the `flags.list` and `flags.set` agent tools with the same permission, `flags.set` waiting for a person's approval and writing through the flags API itself.
- CLI output and safety (T4-T5): `--json` on `login`, `logout`, `targets`, `model` and `data` prints a versioned object (`schema_version` 1); `model import` and `data import` need `--yes`, and on a target signed in with `attome login --production` also `--confirm-target <name>`; `attome completions powershell|bash|zsh`.
- `attome data query|export|import` (T4-T4): query records (`--where`, `--fields`, `--format table|csv|json`, JSON with `schema_version`), download an export, or upload a CSV or XLSX for import, as the signed-in person (`--target`) or with an API key.
- Customer portal pages (G12-T1): `/p/{keyword}` in the web app signs a portal user in through the portal's API, shows the portal's pages (pages with a portal audience, read with the new `GET /{keyword}/api/v1/pages` and `/pages/{name}`) drawn by the page runtime over the portal's record API, and has profile and consent pages, in Arabic and English. The customer-service pack ships home, my cases, case (with replies, the new `case_message` entity), knowledge and services pages. See `docs/pages.md`.
- Outlook add-in and Gmail add-on (C7-T1): for the open email, the sender's contact, open opportunities and cases; log the email as a `communication` on the contact; create a lead or a case; suggested reply templates. Both sign in with the device grant (`attome-outlook`, `attome-gmail`) and act with the person's own access. See `addins/README.md`.
- `attome login --target <name> --url <url>`, `attome logout` and `attome targets` (T4-T1): the CLI signs in through the device grant and keeps the session in Windows Credential Manager (elsewhere a user-only file); `attome model export|import --target <name>` uses it. See `docs/device-sign-in.md`.
- Image search (A25-T6, V2-D1429): `inference.image_embedding` names an image-text model (SigLIP 2, behind an OpenAI-compatible `/embeddings` that takes a `modality`, such as Infinity). For entities with the search setting `image_embedding` on, image files of their documents are embedded (migration 0346), and `POST /api/v1/search/similar` finds images with an `image`, or with `images: true` and a description or a document, filtered to records the caller may read. See `docs/search-builder.md`.
- A document's record is a polymorphic lookup (A8-T4, platform changeset 0082): every write of `attome_document`'s `entity_name`/`record_id` checks the record exists, is live and readable. A portal user may name only a record of an entity its portal role reads, inside that role's read scope there; other portal polymorphic writes are refused. See `docs/polymorphic-lookups.md`.
- Device sign-in (C7-T1, T4-T1, V2-D1415): the RFC 8628 device grant. A device asks at `POST /api/v1/oauth/device_authorization`, the person approves its code at `/xrm/device` in a signed-in browser (`GET /api/v1/oauth/device`, `POST /api/v1/oauth/device/approve`), and the device polls `POST /api/v1/oauth/device/token` for an ordinary session (sign-in rules, session limits, audited as a sign-in, `amr` `dev`) and refreshes it there (migration 0345). A session JWT is now also accepted as `Authorization: Bearer`, never as a cookie session. See `docs/device-sign-in.md`.
- SQL reports for report authors (P2-T1, P2-T2, V2-D1416): `POST /api/v1/reports/sql/run` test-runs an author's SELECT under the `attome_report.author_sql` privilege (platform changeset 0081). The SQL reads per-run views of the entities it names, each holding only the author's rows and readable fields, as the `attome_user_sql` role (migration 0344) with no other access, in a read-only transaction that is rolled back; it returns the columns, up to 1000 rows and, on request, the plan. See `docs/sql-reports.md`.
- Account 360 (D1-T2): the crm pack ships the `account-360` record page (counts, summary, contacts, open opportunities, cases, invoices and timeline). A page binding may now name an `entity` by logical name and, on a record page, narrow it with `related_by` and `where`; a record page with `"default": true` is its entity's record page, returned by `GET /api/v1/model/entities/{entity}/record-page` and linked from the customer 360 panel. See `docs/pages.md`.
- Packs ship model objects (G12-T1, V2-D1195): a pack may carry `packs/<name>/model/**/*.json`, files in the `attome model export` shape, which boot installs after the pack's changesets and publishes on the pack's layer (`app` = the pack). An upgrade replaces only objects the pack still owns; one the customer changed keeps the customer's version, and one a newer pack drops is left in place, both reported in `GET /api/v1/admin/model/pack-objects` and the boot log (migration 0343). See `packs/README.md`.
- `GET /api/v1/reports/fx-revaluation` (A19-T6): open amounts of a converted money field per currency, the base booked against the amount at the rate on a day, and the gain or loss. See `docs/money.md`.
- `attome scratch create` (T5-T1): a masked copy of the deployment's database for testing (`--mode full`, `sample --percent N` with every referenced record kept, or `metadata` without customer records), with labelled fields masked by label (keyed fakes for Personal, shuffled Financial, cleared Health and Secret; L10-T1), issued credentials removed and a `sandbox_copy` marker (migration 0341); a marked copy refuses to boot with email on unless email test mode is set. `POST`/`GET /api/v1/admin/sandboxes` asks for one from the API (migration 0342). See `docs/backup.md`.
- High-volume entities (A1-T6): `POST /api/v1/admin/entities` takes `storage_mode: "high_volume"`
  (migration 0340, `entity_info.storage_mode`) for a table partitioned by month on `created_at`
  with a BRIN index and twelve months of partitions ahead. Queries on it must name a window on
  `created_at` (422 `date_window_required`; its list views default to the last 30 days), and a
  unique business key is refused (422 `unique_needs_partition_key`). Bundles and changesets carry
  the mode. See `docs/high-volume-entities.md`.
- Time travel per entity (A1-T10), off by default: `GET`/`PUT /api/v1/admin/time-travel/{entity}`
  switches it on with an optional retention (migration 0339, `entity_time_travel`); every update and
  delete then keeps the version it replaces in `<entity>__history`, partitioned by month.
  `GET /api/v1/{entity}/{id}?as_of=` reads the version valid at a moment with the same field
  security as a current read, and `POST /api/v1/{entity}/{id}/restore-version` writes one back
  through the ordinary update. See `docs/time-travel.md`.
- Attached files in search (A25-T6): Excel (`.xlsx`) and email (`.eml`) text is extracted beside
  PDF, Word and plain text; a PDF keeps its pages, and a search hit for a document carries `page`,
  the page the query matches best. A document shows only to someone who can read the record it is
  attached to, and a file uploaded to a sensitive or encrypted field is never indexed. Its passages
  belong to that record and are embedded when the entity's `document_embedding` search setting is on
  (migration 0338: `record_chunk.page` and a vector index). New `POST /api/v1/search/similar` returns
  the readable passages nearest a record, a file or a description; an image answers 503 until an
  image-text model is supported. See `docs/search-builder.md`.
- A create in `POST /api/v1/composite` may carry `children` (S1-T9), keyed
  `<child_entity>.<lookup_attribute>`: each child is created right after it, pointing at it, as
  `<ref>_c<n>`; such a request runs all or none, with at most 100 operations once expanded.
- Dated exchange rates (A19-T2): `exchange_rate` (migration 0337) and `/api/v1/exchange-rates` to
  look up the rate on a day, list, enter, import from a source and delete rates; the setting
  `core.fx_source` names the preferred source. See `docs/money.md`.
- A money attribute with the option `fx` (A19-T3) also stores its amount in the base currency
  (`<name>_base`) and the rate used (`<name>_rate`), at the rate of the record's day, a date
  attribute's day or today; the rate can lock at a stage, and a missing rate warns or refuses the
  write. See `docs/money.md`.
- `POST /api/v1/composite` takes `all_or_none: true` (S1-T8): every operation runs in one
  transaction and commits together with its own audit event, or the first failure rolls them all
  back and every result carries `rolled_back: true` (the failing one its error, later ones 424).
  An operation may update or delete a record created earlier in the same request.
- Customer-held master keys (Q19-T2): a key wrapped by AWS KMS, Azure Key Vault, Google Cloud KMS
  or an HSM over PKCS#11 (`hsm` build feature) is given as `NAME_KMS` and unwrapped once at start
  when `ATTOME_KMS` is set; the node does not start when it cannot unwrap. See `docs/secrets.md`.

### Fixed
- A record that cannot come back from the recycle bin says which rule refuses it: a value every record must have now, or
  a line of an invoice that was issued since. The page said only that it did not work.
- A web page with the same text as one whose knowledge article was deleted can be taken in, and an article somebody
  edits at that moment no longer ends the import of the others.
- Somebody whose data may not be used gets no campaign, survey, sales call or order update any more; only marketing email
  to people with an account here was held back. The Consent tab says so. The assistant and agents leave the data alone
  whichever action they take; a search, a draft or a bulk change still used it.
- A record under a legal hold no longer goes to the recycle bin when the record it belongs to is deleted; that delete is
  refused instead.
- A refusal written in two languages counts as the record's own. An import marks the row and goes on; it stopped there,
  again each time it was resumed. A bulk change, the assistant and an outside agent say the reason, and a job goes on
  with the next record.
- An erasure also deletes the copies made for the person's earlier requests, the earlier versions of the records, what a
  merge had kept of them, and links that waited for a consent to be confirmed. A copy could still be downloaded, and a
  restored backup brings none back. A field that every record must have no longer stops an erasure.
- What is typed in a form while it is being saved stays there and is saved with the next save. The form said "Saved" and
  had not saved it.
- A record with a designed form shows once the form is there, and says so when it cannot be read; the record stood there
  without a field, and nothing said why. What an extension sets is filled in only where nobody has typed since, only from
  its last answer, and on a stored record once somebody edits it: a record that was only read counted as changed. A second
  press on Save while an extension is asked no longer stores a new record twice, and leaving the page then stores nothing.
- "Cancel" also clears a box whose text was no value, an amount of "10x" for example. A new record starts with the
  choices its type sets, also in a field that takes several.
- An amount is selected when somebody goes into it, so that typing replaces it. The digits were added to the old amount.
- A field with JSON that is not valid holds up the save; it was left out without a word, and the record said "Saved". What
  the assistant suggests for a field can be undone. A suggestion, a text from the camera or a location that takes its time
  is not written into the next record any more, and "Cancel" ends the reading of a text together with the camera.
- Scanning many codes into a list waits until they are stored and names each one that was refused, with the reason; refused
  lines were called saved. After a failure nothing is stored twice, a number field gets a number, and the dialog says so
  when there is no camera.
- The forecast follows the deals. An amount stayed what the deals first came to, a change was refused after the reason
  for it was stored, a sales manager saw no amounts at all, and the nightly count got in the way of the first change of
  the morning. Whoever may not change an amount is only shown it.
- The page for configuring a bundle asks for the prices of its own products. It knew the first 200 of the price list, and
  the total was too low where others were chosen; what is not on the price list is named now. A choice from an optional
  group can be taken back, and another price list leaves the choices as they are.
- The products of an account plan are shown again; the page asked for more at once than the server gives.
- The first thing somebody saved after a quarter of an hour of reading failed with "Your session has expired": the session
  was renewed, and the save itself was not sent again.
- An approval opened from an email whose link had run out led to the sign-in page. It says now that the link has ended.
- Offline, the phone app said "That item no longer exists" of what it has no copy of. It opens again with the connection,
  and the app says that now.
- Tables go back a page when the last row of their last page is gone, and rows without a value stand last whichever way a
  column is sorted.
- The portal shop places an order only after the quantities typed before it are in the basket, a quick order adds to what
  the basket holds and keeps the lines that were refused with the reason, and what the shop refuses is said in the buyer's
  language. The code of a guest's order is texted in that language too (`locale` of `POST
  /{keyword}/api/v1/shop/guest/start`), and VAT is worked out in the decimals of the currency, three for a dinar.
- Promotions round what they take off to the decimals of the currency, three for a dinar and none for a yen, and tax
  amounts in VND, CLP, ISK and UGX have none.
- A printed invoice writes its amounts the way people read them, "5,175.00 SAR"; it said "5175.000000 SAR".
- "Reply" in a record's timeline did nothing. An answer to a received email went to our own mailbox, one between
  colleagues left out whoever wrote it, and an email said "Queued" for ever.
- A phone call that was written down in the timeline stayed there as open work, and one that was only partly saved was
  written down twice by the next try.
- A request that failed looked like an empty answer in many places: "Nothing found" in the system settings and in every
  field that offers record types, fields, permissions or records, a page that called its feature switched off, a
  customer without open deals, notes without their replies, an inbox without a conversation, a calendar without its
  events. They say now that it could not be loaded and offer to try again. Only what is not installed here, or not this
  person's to read, is left out without a word (`absentAs` of `@attome/base`). The question before records are deleted
  says so too when it could not check what goes with them.
- Favourites: any page can be added from the search (Ctrl+K), a record from its "More actions". Two quick changes to a
  list no longer undo each other, and a change that is refused is said.
- Lists that are still empty showed the same main button twice.
- A half-written note, call, email or answer on a record was gone after a look at another tab, or when another form was
  opened. The tab stays as it is now, and its writer is asked before anything goes.
- A change made offline that clashed with somebody else's, or that the server refused, was gone once the page was closed or
  the question put off. It stays on the device now until it is settled, corrected, sent again or given up; what waited for
  it goes along. The sync state is there on a phone too, and a refusal says which field it is about and why; a passing
  failure of the server has the code `unavailable`.
- The notice of a comment on a call opened a page without the comment.
- The counts inside a sentence, "3 records", were written in the digits of the language and not in those the reader chose
  in "My settings".
- A lead that is not qualified yet was offered for conversion, and the server refused it.
- A question asked beside a record showed a technical line about that record in the chat. It says now which record the
  question was about.
- A flow that a change of a record starts can hand that record straight to a step that changes, assigns, restores or
  checks it; the step failed because it did not find the record. A test run behaves the same.
- `POST /api/v1/consents/grant` and `.../withdraw` answer 404 for a record that does not exist, also to an administrator;
  the consent was written down for nobody.
- A form that cannot be saved names every field that is missing or wrong at its top, each a way to the field, marks them
  all and goes to the first one. Links to other records, dates with a time, long lists of choices, several choices,
  formatted texts, files and pictures were not marked, and a date with a time did not even say that it was required.
- Somebody a record was shared with twice stood in the Sharing tab twice, and giving them less than before changed
  nothing: the old share stayed.
- What was typed on a record's tab (a note, an activity) went along to the next record that was opened.
- A list with a sensitive field and an order of its own answered "internal error" ("Payouts with differences",
  "Expiring in 90 Days"), and no app that brings one could be installed on a server with its read-only role
  (commission). Such a list is published and runs when it is a plain list of its own record type, and each reader
  sees the fields they have a right to; anything beyond that (a field under another name, a function, a second
  table) is refused as before. The list editor can add a sensitive field: `POST /api/v1/admin/queries/describe`
  takes the record type as `entity_logical_name`.
- The lists of work requests, service offerings, work queues, service levels and web portals showed rows without any
  text, and many first lists left out a record's project, owner or policy. They have their columns, and so has the
  list of payouts; the list of contracts says what each one is worth, to those who may see it.
- Collecting a legal matter never placed a hold, and a metric never said which record types a query with several of
  them reads: both asked PostgreSQL for the largest of some UUIDs, which it cannot tell.
- The AI summary of a customer or a case goes when the next one is opened, and an answer that comes too late no longer
  lands on it. A translation goes when its text is edited.
- Error messages, settings and what a tool says of itself no longer carry internal task numbers.
- "AI actions and agents are paused" stood across every page of somebody who never uses them; it shows on the AI
  pages. A QR code can be scanned in the dark look, where it was dark on dark.
- The org chart left out everybody who reports to a person whose own manager is not shown.
- Consent was kept in two places that did not know each other. A consent saved on its form, by the API or an import never
  counted for campaigns and journeys; a withdrawal on the preference page or by STOP did not stop order updates,
  reminders of a cart, buyer surveys, calls and the assistants. All of them ask one rule now, and everything written
  down reaches it.
- An email or SMS campaign still wrote to somebody who had replied STOP, when they had once agreed to every channel.
- When a company opts out, its contacts are no longer written to; the opt-out was kept and never asked for.
- Erasing a person ends what the ledger still allowed, also for other records known by the same address.
- An order update went out by email and text when the customer had agreed to one of them. The two are asked separately.
- A call list still offered somebody who had withdrawn their consent to sales calls, because they had given it once.
- An amount that is no number ("10x") was marked in its field and the record was saved with the old amount. Such a
  field now holds up the save and says why.
- What somebody is typing stays when their record is read again: after an action on it, and also when the answer
  arrives just as they begin. "Reload this record" asks before it drops changes, and leaves no "unsaved changes".
- A record's timeline said "3 new" for every note, call and message written anywhere. It now counts its own.
- Two buttons on the lists of compliance assessments and findings had no name. Names in a row have the Arabic comma
  in Arabic.
- An import finds a yes/no field also by the name people see, without "Is": "Partner" for "Is Partner".
- A deal comes to the same amount as a quote, as an order and as an invoice: the quote's own discount, the VAT
  category of each line and the shipping now reach billing, an order billed by shipment is billed for exactly its
  total, and confirming an order adds it up again before the credit check.
- An order or a new version of a quote that failed half way left a document without its lines; both are now
  written together with them or not at all.
- The lines and totals of a deal in dinars or rials with three decimals were rounded to two.
- A lead was given up only with a reason, but its form did not say so: the refusal named no field, and the reason
  stood among fifteen others. How a lead ended is now a section of its own, which opens when it is asked for.
- A deal showed the tabs for its team, its splits and its lines also where the feature is switched off.
- A new invoice could not be typed in: the rule for issued invoices locked it before it was saved.
- Fields the server works out (the totals of a document, the amount of a line) are read-only on every screen; before,
  what was typed there was silently replaced.
- A credit note without lines credits everything still uncredited, and a debit note without lines starts empty.
- The price of a product or for a customer that does not exist is a 404 for an administrator too, who got an empty
  answer before.
- "More fields" on a record shows only the fields added on this server; those of other apps stood there as well.
- `.wasm` files are sent with their own type, so a browser loads the rules of a form while it reads them.
- Why a quote, an order or an invoice cannot be sent, confirmed or issued is said in the reader's language, also when
  several records are saved together; the field it is about is named. Crediting or cancelling an invoice that is
  credited already is such a refusal too (422, was 409).
- Pricing a quote again and choosing a deal's primary quote are recorded in the audit log.
- An amount in a list says its currency also where it is a plain number beside one, and a record without a number yet
  goes by the name of its type instead of a dash.
- Giving and taking away a role, "view as" and "act as", and resetting somebody's two-step sign-in ask for a fresh
  sign-in check where the server wants one; before, they only failed.
- A refusal that names its reason (a role conflict, an address that is taken, somebody already viewed as) says
  so; every one of them used to read "Someone else changed this first".
- An end date holds through the chosen day, for roles, permission sets, integration clients and access reviews.
- A data domain could not be deleted.
- Saving a record type's search settings reset its order, its age limit and the comparing of files and pictures,
  because the page sent the fields only; a type that was never set up could not be set up there at all. Results
  found by their meaning were called "closest spellings".
- The agent designer lost an agent's largest discount, kept a policy or model that was cleared, and said "Saved"
  beside a later error. Nobody could choose the policy of an agent in its form, and an AI model's form left out
  its base model, its pinned version and the limits for its drift.
- A second state model that is not in use yet can be added beside the one in use.
- Web pages: the first site could not be made, deleting a page made the pages under it disappear from the list, the
  editor saved over somebody else's changes, and the reminder to review a page led nowhere.
- The recycle bin showed the first hundred records only, a second try after a failed share stored the finished
  files again, and a share without a file said that nothing was shared.
- Workforce: a shift of a published schedule could not be moved, and "My schedule" did not notice changes.
- Reports: a shared report was found by nobody, sharing it again took the earlier shares away, and "until" left
  out the chosen day.
- The list of contract changes was always empty, and a change that was applied offered "Apply" again.
- Visitors of a marketing form read the code names of fields, and the page that built it was linked from nowhere.
- An account plan without any product had no way to add the first one. A sales sequence with an Arabic name could
  not be created.
- Sound recordings of a browser (`audio/webm`) can be stored as files.
- Names instead of ids, code names and technical messages on every page that was rewritten: people, records,
  record types, fields, choices, states and what the server answers.
- Dashboards: a hidden page was shown to everybody; most page settings had no effect; a dashboard changed
  after it was published still said "published"; an approved one could not be changed any more
  (`start-revision` now takes it back to a draft too); a text had one language only.
- The guest store of a portal opened for nobody; an order named no product; the fee for paying on delivery
  was not said before ordering; there was no place for a discount code; a basket changed after the code was
  sent ordered the old basket.
- Web portals signed people out after ten minutes, showed the oldest entries first, and did not lead back to
  the page someone wanted to open.
- Emailed links: coming back after paying said that the link no longer works; somebody asked to sign could
  not open the document; a failed sign-in with a provider led to a blank page; the link to one's preferences
  showed only a code.
- Bookings: emails gave the time in UTC and in English only; only the first 200 times could be booked; times
  began at odd minutes.
- Personal data: an answered erasure left the person's name, phone and address in the record; an objection
  could never be closed, and no other request turned down; an erasure stopped by a legal hold could not be
  taken up again; a finished copy could not be fetched; two fields of one record type wrote over each
  other's copy; encrypted fields were unreadable in it; a phone number written in another way was not found;
  and an erasure where only the assistant's memories remained was refused. Emptied records stood in the
  recycle bin as nameless rows that could be "restored".
- Whoever was asked to keep something for a legal hold was never told that it had ended.
- The state models page dropped locks, reasons, approvals and conditions with every save. A second state
  model for a record type gave a server error, and approval policies that need several approvals could not
  be saved.
- Turning master data off for a record type had no effect. Lineage left out forms and views, and saving a
  dashboard, a metric or a form dropped the links written by hand. Two people who published at the same
  moment refused each other.
- The data catalogue rewrote every row each quarter of an hour, showed no names for 761 stored queries,
  found whole words only, named sensitive fields to people without access, and told nobody that somebody had
  asked for access. The personal data map was empty.
- Compliance administrators could not approve a description or see definitions in the lineage, although the
  menu offered them both.
- Data quality problems were listed twice, and stayed open after the data had been corrected.
- A page that could not be loaded because the server did not answer said "Page not found". Customers with an
  Arabic browser saw English first.
- Search finds what people type, and the assistant finds the same records as they do
  (`docs/search-builder.md`, "How a query is matched"):
  - The assistant's record search threw away every record that only one part of the search had found,
    which was most of them.
  - A word inside a record finds it, for a search of one or two words too. When no record has every word,
    the ones closest to it come back, marked `relaxed`, so a question (`which customer uses Zebra
    scanners`) or a name with a typo has an answer.
  - A typo is corrected word by word, beside a common word too (`Falcn customers`), and only for a word
    nobody uses; half a word finds the title it is in (`Logis`). Comparing the whole query with every title
    took longer the more records there were.
  - A title is found by its own words when they are plurals or end in "-ing" (`Northwind Traders`,
    `Manama Trading`), and the same in Arabic.
  - A word like `average` or `total` in a name, or inside another word (`discount`, `مجموعة`), no longer
    turns the search off.
  - A record is found by its own number (`CS-2026-00001`), with or without hyphens and spaces: numbers a
    numbering rule gives, and attributes named `number`, `*_number` or `*_no`, are keys now.
  - Quoted words are looked for in a record's text and not only in its title, and `-word` leaves out that
    word, not every word it is part of.
  - `type:` and the entities an outside agent is limited to apply before the search is cut to size, so
    other records no longer take their places.
  - An index made by an earlier version is prepared again in the background (migration 0421).
- The web app sends a space in what somebody types as a space. It sent a `+`, so a search of more than
  one word found less there than the same search did through the API.
- A saved search alerts only for a record that has the whole query.
- An entity's search setting `enabled` takes it out of search. It was kept and never looked at.
- Somebody who may open only some records of an entity gets their results as fast as anybody else. In a
  large database their search took seconds, or failed with a `500` (migration 0423, an index). A search
  for the word that very many titles begin with is faster for everybody, and so is a question.
- The same search finds the same records each time. With a word that very many records have it found
  others on every run, so the second page was not the rest of the first.
- A search that runs out of time answers `504 query_timeout` and no longer `500`, and the search box says
  that a search failed. It said that there were no matches.
- A file on a note, or on a reply to one, is read only by somebody who may open the record at the end of
  that chain. The check stopped at the note.
- The search index follows a record that only changes its organization or its owner. It kept the old ones
  until the record's text changed, and search checks access by the organization.
- Uploads work when files are kept on local disk (`storage.backend` `local`, what `attome init` sets up).
  Every one failed at its last step, after the virus scan.
- A PDF is found by its text whatever made it, in Arabic too: a browser, an office program, LaTeX. Many
  were found by their name only, others by a part of their words. Columns are read one after the other,
  and stored files are read again in the background after the upgrade.
- A row of a table in a PDF, a Word file, a spreadsheet or an article stays whole in search, and a result
  shows it under the first row of its table. `text` of a passage has a line for each such row.
- A long file is found by every word in it, and by quoted words and part numbers on any page. Of a
  contract or a price list, quotes and numbers were found on the first pages only. A very long file or a
  damaged one no longer holds up the search index or the reading of the others.
- A Word or Excel file made by another program than Microsoft's can be uploaded, and so can a CSV file
  that the browser calls an Excel file. They were refused as `not an allowed file type`.
- Deleting a document for good deletes the text that was read in its file as well.
- `attome init --pack` also installs the packs that pack needs, in the right order, and names them;
  before, the first start stopped at the first missing one. The sales and field-service packs install
  again, and a command that stops on an internal error prints the reason.
- The rules and templates a form checks in the browser run under the server's own content security
  policy: `script-src` names `'wasm-unsafe-eval'`, which allows WebAssembly and not `eval`.
- Applying a changeset keeps its undo copy on a slow disk too; it could stop with an internal error, the
  first-run country step included.
- The language and theme picked in the profile menu are saved to the person's account. They were kept in
  the browser only, so a language set for the whole deployment came back on the next page load.
- Whether administrators need a second factor at sign-in is a setting: the Sign-in tab of the role that
  grants administration now applies to them too. It stays required until a full administrator sets the
  role to off or optional, and an administrator who has a factor is still asked for it.
- A slow database or cache no longer signs people out. When the session check cannot be made the request
  is still refused, now with 503 (`overloaded`) and not 401, and the web app waits instead of opening the
  sign-in page. Tabs open side by side renew their shared session one at a time.
- The first administrator (`attome serve --bootstrap-admin`, `attome init`) holds `system.admin` through a
  new Administrators role, so that role's sign-in settings apply to them. Existing accounts are unchanged.
- System Settings names every setting, field and choice in English and Arabic, grouped and searchable. Lists
  and structured values are edited as rows and fields; it showed internal keys, JSON and `[object Object]`.
  The API keys show with "Show technical names". `GET /api/v1/admin/entities` takes `locale` and then
  returns each record type's `label`.
- The first icon of the generated icon set (the CRM menu's) draws again.
- About 1,150 texts that were fixed in English are translated, the sign-in, security, approvals, project
  and workflow screens among them, and 660 platform record and field names have an Arabic name.
- Common server errors appear in the reader's language, and a page of an app that is not installed says so.
- With the marketing module on and its pack not installed, the scheduled social and sender-reputation
  jobs do nothing instead of failing.
- The web app goes blank no more a few seconds after sign-in: plural messages are read by a small
  interpreter of our own, which needs no `eval`, so the server's content security policy allows it.
  Text that has not arrived yet stays empty instead of showing its code.
- A new column of an entity with sensitive fields is readable through the read-only role at once.
  Before, the first start of a fresh install could stop with "permission denied", and a field added to
  a lead or contact stayed unreadable until a restart.
- The default list of an entity a pack brings shows its main fields; it used to show empty rows.
- An account's, contact's or lead's page no longer asks for ancestors it cannot have; the entity's
  hierarchy lookup (`options.hierarchy`) is used where there are several self-lookups.
- Draft quotes and orders made through the API get their subtotal, VAT and total from their lines, and a
  quote, order, work order or ticket saved without a number gets the next one of the year.
- A field set to unique on an existing entity gets its unique index, from a changeset and from the
  entity manager; saving the field again repairs one that is missing.
- A required text of blanks only, a NUL character and an unknown currency code are validation errors.
- Fields, entities and choices show their Arabic names (a label stored as `ar` now answers `ar-SA`), and
  names the platform ships have built-in Arabic.
- Record pages are headed by the record's name, a refused save lists each field by its label, dates that
  hold a day are entered without a time, and Save stays in view at every width. Lists keep their toolbar
  clear of the view picker and fold it on a phone.
- The home page shows the everyday lists until a home dashboard exists, the apps' menus come before the
  administration ones, and every menu icon the packs name is in the icon font.
- Two-step setup shows a QR code, and recovery codes can be copied and downloaded.
- Pages that ask for more than 200 rows (the pipeline board, calendar and booking) read them in parts;
  the workforce, on-call and commission pages say when their app is not installed.
- `/xrm/service/inbox` opens the shared inbox instead of "No form is registered".
- Moving from one record's form to another entity's, or to another record, loads that record. A form
  shared by both kept showing the first one's data.
- The account form starts with the name, Arabic legal name, CR number and VAT number; on the pack's
  form those three were in a section hidden until one of them had a value.
- The packs refuse a quote that expires before it is valid, a contract that ends before it starts and
  a deal amount below zero (422). An old quote or contract with such dates is refused at its next
  save until they are corrected.
- The billing pack refuses an invoice number another live invoice already has (409). On upgrade,
  existing duplicates are kept and logged as a warning, and new ones are not refused until they are
  corrected and the field's unique index is built.
- A route of a module that is switched off answers "module '<name>' is turned off; an administrator
  can turn it on in Module Management" instead of "not included in your license": there is no
  licence (D-778), and the old text sent operators looking for one. The module `PUT` documents that
  its list replaces the modules that are on.
- `attome upgrade apply` accepts the `attome` binary unpacked from a release archive: the signed
  release manifest now lists each archive's binary SHA-256 (`binaries`), since the release signs
  the archives, not the binary, and v0.1.1's apply could only proceed with `--allow-unsigned`.
- `attome upgrade check` reads with a one-minute statement timeout; on a cold cache the table-size
  read hit the runtime role's 500 ms and the check failed.
- A record list or `query/run` query that reads a sensitive field (a contact's mobile phone or national
  id, a lead's mobile phone, an API key list, the audit header and consent lists) no longer fails
  with 500 "permission denied" when `database.readonly` is configured, as `attome init` configures
  it. The read-only role is deliberately not granted sensitive columns; a query the field gate lets
  read one now runs on the runtime pool. Found verifying the v0.1.0 to v0.1.1 upgrade; v0.1.0 and
  v0.1.1 both have it.
- `attome upgrade rollback` refuses while `database.migrate_on_boot` is `true`: the previous binary
  restarted on the upgraded schema would otherwise refuse to start on migrations it does not know.
  The failed-upgrade hint says `--to` names the upgrade to undo.
- Every release ships its signed upgrade manifest, `attome-release-manifest.json` (version, the version it upgrades from, its migration count and the SHA-256 of every file), which `attome upgrade check`, `rehearse` and `apply` need. v0.1.0 and v0.1.1 were published without one; the `release-manifest` workflow adds it to a release by hand. The upgrade drill's manifest gains the `migration_count` that `apply` requires.
- Search stays on its index while the index drain is reading but behind. It turns to the table fallback only when the drain has stopped (unread events and no read for 2 minutes) or is more than an hour behind, instead of ten minutes. Under an hour of mixed load the drain fell ten minutes behind, the fallback's title scans loaded the database further and 1.5% of searches answered 503 (scale run 50826958024).
- A change-feed consumer's lag is the age of its next unread event, read with one index probe, instead of the oldest over every unread event: that scan took 8 to 14 s under load, every 15 s.
- The audit chainer seals again. Its list of organizations with waiting events used `min()` on a uuid column, which PostgreSQL does not have, so after the skip-scan change every poll failed and nothing was sealed (scale run 50826958024, recovery drill 50844484507). Each probe is now `ORDER BY … LIMIT 1` over the same index.
- The audit chainer has its own two-connection pool with a 60 s statement limit, instead of the runtime role's 500 ms: on a busy database every poll over a large backlog was cancelled and nothing was sealed (recovery drill 50844484507). A failed poll now logs its cause instead of "internal error".
- A query metric with nothing to measure (its `value` is NULL, such as a rate over zero turns) records a `no_data` snapshot instead of `failed`, raises no alert, and is computed again on the next sweep. A new install recorded the AI assistant's rates as failed. Found installing v0.1.0.
- A Solo install seals its audit events: `attome serve` runs the audit chainer itself on `ops.profile = "solo"` (with `audit.chainer_enabled`, the default), since nothing else starts one there. On v0.1.0 the audit queue only grew (511 events in the first hour), the tamper-evident chain stayed empty and the critical AuditChainerLag alert fired. A separate `attome audit-chainer` can still run beside it; the lease picks one.
- The duplicate-match sweep (`mdm/match-sweep`) runs every minute and reads on while its batches come back full (up to 30 s a run), instead of 200 events every 5 minutes. After a pack install it stayed over an hour behind and raised ChangeFeedConsumerLagging on a fresh install.
- A stored query over a partitioned table passes the relation check: the plan names partitions (`audit_detail_pre_partition`), which now count as their root table. The platform's own "Audit Detail List" failed every revalidation. Found installing v0.1.0.
- A Solo install's log is quiet when nothing is wrong. Without a read replica (`database.readonly` with no `host` or `port`) the replica position poll no longer starts: it warned every 2 seconds that the primary is not a standby. The S2S access-log consumer and its lag gauge start only when S2S is on and the cache is Redis (`S2SSection::access_log_active`); on the memory cache they failed every tick. A send while `email.enabled = false` closes its delivery row as failed at once instead of retrying, which logged an ERROR per attempt. Found installing v0.1.0.
- An import of accounts no longer fails before its dry run with `mapping.lookups.isic_code_ref: isic_code has no field "name"`: a lookup the mapping gives no rule for matches the target's primary name field (a contact's `fullname`), else `name`, else `code`, else its id, instead of `name` only. A rule the mapping does give is still checked strictly. Found installing v0.1.0.
- People can be invited on a new install: `attome init` writes `auth.registration_mode = "invite"`. The built-in default, `"disabled"`, refused every sign-up, so an invitation's link could never be used and nobody but the first administrator could get in. Creating an invitation while sign-up is disabled now answers 422 saying so, instead of minting a dead link. Found installing v0.1.0.
- `attome doctor` checks the backup tools: with backups on, `pg_dump` and `pg_restore` must run and `pg_dump` must not be older than the server. A Windows install with PostgreSQL in Docker passed every check while each nightly backup failed for want of `pg_dump`. `attome init` allows both `http://localhost:<port>` and `http://127.0.0.1:<port>`, so a browser at either can make changes. Both found installing v0.1.0.
- `attome init` ends with a start command the platform's shell runs (`$env:CONFIG_FILE = "..."; attome serve` in PowerShell, or plain `attome serve` for `./config.json`), and the Windows release's `.sha256` files end in LF, so `sha256sum -c` reads them. Both found installing v0.1.0 on Windows.
- The Windows installer holds the program again: the release job passed WiX a relative `SourceDir`, which WiX resolves against the `.wxs` file's folder, so v0.1.0's `attome-windows-x86_64.msi` was 32 KB with nothing in it. The job now passes an absolute path and fails when the MSI is under 10 MB. On v0.1.0, use `attome-windows-x86_64.zip`.
- A bulk request's enqueue transaction runs with a 15-second statement timeout instead of the role's 500 ms: on a busy database the insert of one request's items was cut off and the request failed. The derived maintainer reads only one batch a run while no stored derived entity exists (AB3-T12, A26-T6).
- A bulk job's once-only BulkCompleted audit check no longer reads every `audit_ingest` payload: migration 0417 adds a partial index over the BulkCompleted rows by `batch_id` (AA2-T1).
- The audit chainer no longer reads all of `audit_ingest` each poll to find the organizations with rows waiting: migration 0416 indexes it by organization, and the lookup probes that index once per organization (AA2-T1).
- Stored derived entities catch up after a bulk import: each 5-second run of the maintainer now reads full change-feed batches for up to 4 seconds instead of one batch of 1,000, so after a 2,000,000-row import membership was hours behind. The derived load run waits for the change feed before measuring and records the catch-up time (A26-T6).
- `attome verify-audit-chain` reads with no statement timeout, on a small pool of direct runtime sessions (`attome_db::create_runtime_session_pool`): on the runtime pool the role's 500 ms default cut off its walk of a busy restored database, and a recovery drill reported a good restore's audit chain as failed (AB3-T12).
- Search's typo leg scores at most 2,000 trigram matches: on titles that share a pattern (a million `INV-2026-...` numbers) every one cleared the similarity bar and a search that found no exact match took seconds. The scale load run now waits for the search index to catch up with the seeded rows before it measures (AA2-T1).
- The install guide's Docker database and `attome cluster`'s generated compose file mount PostgreSQL 18's volume at `/var/lib/postgresql`; the old `/var/lib/postgresql/data` mount stops the pg18 image at its first start.
- Signed drill evidence (and any signed JSON) verifies after a round trip: serde_json now reads numbers back exactly (`float_roundtrip`), where a measured time such as `rto_seconds` could come back a bit apart and the stored evidence was refused as not matching its signature.
- The audit chainer could chain past an audit event whose transaction was still open, losing it: a transaction that took its transaction id earlier but wrote its audit row later passed the xmin watermark. It now drains only ids below the start of the oldest open writing transaction (five seconds back while a session it cannot see is connected), and an audit write takes its transaction id before its row id. Found by the recovery drill's audit-chain check ("contains 313 rows, expected 312").
- `attome verify-audit-chain` (and the recovery drill's audit-chain check) reads the chain 5,000 headers at a time instead of the whole `audit_header` table in one statement, which passed the statement timeout at a million audit events and held every header in memory.
- A failed `pg_dump` or `pg_restore` (`attome backup now`, `attome restore`, the recovery drill) now reports its error lines; only the last line was kept, and a blank one gave no reason at all.
- A command given `--config <path>` (`attome drill recover`, `drill restore` and the others that take it) looks for backups in the `backups` folder next to that file when `backup.dir` is not set, as `attome backup now` does; it used to look beside the file `CONFIG_FILE` names, or in `./backups`.
- The audit chainer drains a backlog faster: after a full batch it starts the next at once instead of waiting half a second, and it logs the chain lag (which scans `audit_ingest`) at most every 10 seconds instead of after every batch. A 2-million-row bulk load had left 429,000 audit events undrained after an hour, enough to trip `audit.ingest_backlog_threshold` and refuse every write.
- On the production profile, the AI build tools `model.entity.create` and `model.attribute.create` are refused unless a break-glass window is open, as the admin entity routes are; they wrote tables and fields past the authoring lock.
- A client that adds a field and uses it at once (an agent's build plan, then an import) now sees the field on a single server too: the read-your-own-metadata pin (Y8-T6) works on the in-process store, and the AI build tools and the model API set it.
- `attome init` keeps files on local disk (`storage.backend` `local`, a `files` folder beside the configuration) instead of pointing at an S3 endpoint Solo does not run, so uploads, the erasure ledger and the storage health check work on a fresh install (AK1-T1).
- `attome init` writes `auth.mfa_encryption_key`. Without it a new deployment's first administrator, who must enrol a second factor, got a 500 from `mfa/pending-enroll` (found by the AK1-T1 time-to-CRM run).
- The privacy pack installs again, and its transfer rules fire (AG5-T2, AG6-T1). Its PDPL changeset
  was refused on install (its rules' error policies had no severity, and one compared a yes/no
  field with `ne`), so the PDPL, UAE and Egypt
  content never reached a deployment; and the transfer rules tested a field the record of
  processing does not have, so they could not fire once installed. Both changesets are fixed in
  place (neither could have been applied anywhere) and test the Transferred Abroad flag
  (`cross_border`).
- Offline use on the phone app works end to end (B18-T14). The phone registered itself but never
  started its offline sync, so nothing was taken offline or sent back; it now starts once the
  device is registered and not being wiped, for a person with an offline profile. A change the
  sync could not apply is now shown: a conflict opens the both-values dialog and a refused change is
  listed (they were recorded and never displayed). Offline, a record list loads: its views and
  columns are kept on the device (the list stopped at its views, and showed record ids for names),
  and the list names its entity in `query/execute` so the device knows which records to answer.
- The approval request page opens from an emailed approval link and from a record's approval
  history again. Both sent the person to `/xrm/approvals/requests/<id>`, which no route serves
  (the page is `/xrm/admin/approvals/requests/<id>`), so the record wildcard answered "No form
  registered".
- `attome drill recover compare` and `copy-back` run again: they started a second async runtime
  inside the command's own and panicked before reading an argument. `compare` now reads every page
  of live records (the entity list is keyset-paged); it read only the first, so every later record
  was listed `missing_in_live`, and a copy-back of that list would have re-created them.
  A second copy-back of the same records, after live changed again, is no longer refused with 409:
  each batch's idempotency key now covers its whole request, so only a true retry reuses it.
- A side-copy recovery (`drill recover --side-copy`) keeps its restore marker in the drill's own
  folder. It wrote it into the deployment's backup folder, so the live deployment on that host
  booted as if just restored, and refused to start if its file store was unreachable. A recovered
  server that exits before answering ready now fails `readiness` at once and says why.
- `attome drill restore`, `drill recover` and `upgrade rehearse` can boot the restored copy again.
  Their throwaway configuration (the in-process cache with no job worker) was refused by the
  configuration check, so the server never started, readiness waited out its 300 s and the audit
  chain check failed. The file now carries the new `ops.drill_copy` marker, which allows that
  combination for the copy alone and refuses a copy that would run jobs. A server that exits early
  now fails `readiness` at once and says why.
- The restore drill's checks of the copy (files, sealed values, search index, size) and the backup
  drill read the deployment's schema (`database.schema`) as the pool does; on a deployment whose
  tables are not in `public` they failed with `relation ... does not exist`.
- The project booking board (`/xrm/admin/project/booking`) renders again. The router sets an input
  the URL does not name to `undefined`, over its default, so the board had no weeks and its dates
  threw `Invalid time value`, leaving the screen blank.
- Accessibility (WCAG 2.2 AA, now checked on every built-in screen with none skipped): the documents
  list is a listbox whose rows are all options, a failed upload and the active location use theme
  colours that pass contrast, the entity editor's field details and the customer and platform layer
  badges are readable on the light theme, and the booking grid and five other tables that scroll on a
  phone can be reached from the keyboard.
- A record form shows the stored value of a `date` field again: the API can send it as a full
  timestamp, which `<input type="date">` leaves empty, so the form now cuts it to `yyyy-mm-dd`, and a
  save no longer sends the untouched date back as a change.
- AB7-T10: a restarting node no longer loses requests at the handover. While it drains, HTTP/1
  responses carry `Connection: close`, so clients move to the new server instead of reusing a
  keep-alive connection that is about to close, and the search drain loop stops mid-tick instead of
  holding shutdown to its deadline. docs/edge.md now says to size `max_connections` for two servers'
  pools during a restart.
- `attome supervise` reads a server's output to the end as bytes. It used to stop at the first line
  that was not UTF-8; the server then blocked on its next log line once the pipe filled, could
  neither drain nor exit, and a restart waited out the 90 s stop timeout and killed it. A server
  also gives blocking tasks at most 5 s once its graceful shutdown has finished, and logs
  `graceful shutdown finished`. The drain exercise now waits for the audit chainer to catch up on
  an earlier run's backlog before it starts load, so the backlog gate cannot refuse writes mid-run.
- `attome new extension --kind job|webhook` now reads its input where the server puts it
  (`input` for a job, `body` for a webhook); before, a generated job or webhook always answered
  `"continue"`.
- A single-entity stored query whose output lacks a column the record filter needs (the organisation
  or owner columns, a grant condition's field) no longer fails with a `500` for a reader below full
  read access (V2-D1808): when it returns `id`, the filter runs on the entity's own rows through it;
  with no `id` (an aggregate) it answers `403`, with a warning naming the query and the columns.
  Administrators and full-read readers run it as before.
- An entity whose pack adds an `owner_ref` lookup (contracts, ITSM, manufacturing, marketing and others) no
  longer selects the column twice: a reader whose role lets owners reach their own records (the Contract
  Requester, say) got a 500 listing it through `POST /api/v1/query/execute`, and the GraphQL schema named the
  field twice. `owner_ref` is now the one system field, with the attribute's lookup target.
- Security: `POST /api/v1/query/execute`'s five-second repeat cache (AA4-T9) no longer answers
  from before a change to the caller's access. Its key now also carries the caller's permission
  fingerprint and their record shares, so a share, a revoke or a role change is seen at once; until
  now only a recorded record write started a new key.
- Master data: a source system's version that fails validation no longer replaces the version of
  that record already attached. It waits beside it (`held_payload`) in the steward's held queue, and
  the attached version keeps feeding the golden record until the held one is released or rejected
  (rejecting it keeps the attached version).
- Security: a record list (`GET /api/v1/{entity}`, `POST /api/v1/query/execute` on one entity,
  `POST /api/v1/query/run` and a SQL report's views) applies every grant condition on
  `{entity}.read` (D-369) and the role's owner visibility (D-371), as reading one record does; so
  do lookup expansion and names, related columns, the change feed, the recycle bin, field-history
  search, the rollup explanation and the bulk-edit preview. Before, a conditional grant narrowed only single-record reads, so a
  list showed rows the record itself refused (a confidential contract to a contract viewer, another
  manager's partners to a channel manager). The same scope now also covers data export, search
  aggregation and the name fallback, the live record stream, the bulk-transform count (on
  `{entity}.update`), segment insight, follower notifications, the price-list products, competitor
  head-to-head and drafts, marketing list members and journey enrolments, the commission statement,
  the data-quality issue list (`attome_security::read_scope`) and each mapped relation of a custom
  multi-entity query. Search, similar passages, image search and the record graph check their hits
  against the records, since the index holds no record fields (`attome_search::condition_filter`);
  search does so before it counts, so the total and facets agree with what is shown.
- An MCP tool call, a macro run, the meeting follow-up write and an agent's permission test read the
  runtime AI switch before the gate: the switch counts as all-off until read, so the first such call
  after boot (or after the switch's snapshot aged) was refused as an unknown tool.
- A failed operation in `POST /api/v1/composite` carries its wire `code` (and `error`), as the
  same request on its own would; a many-to-many replace naming a record the other side does not
  have is a 404 for an administrator too, not a 500.
- Lead assignment and call coaching change a record's owner through the audited reassign path; a
  record body never sets `owner_ref`, and both had stopped assigning.
- A billing run puts a mid-period proration on the same invoice request as the period's other charges:
  charges are grouped by the period they end with, not the day they start (F3-T15).
- A website's repeated blocks (a related-links panel, a newsletter box seen on most of its pages) are left
  out of each page's main content: every crawl counts the blocks it sees and the next crawl drops those on
  more than half the pages (migration 0358, K6-T5).
- The crawler now keeps a page's main content (K6-T5's extraction: no navigation, header, footer, side
  panels or cookie banner) and records the language the page declares; a source's `languages` setting
  (K6-T1) now keeps pages in other languages out of imports. Until now the crawl stored the whole page's
  visible text and no language, so the setting had no effect. Pages change text once on their next crawl.
- Search: an administrator's synonym now applies when a person types one or two words, not only in a
  longer search, so a synonym for `CR` finds what it stands for in the search box.
- Dashboards: a KPI built with the metric builder drills to its records and explains again, and metric
  backfill reads its specification again: three queries read a `sql_query.name` column that does not
  exist, one of them behind a swallowed error that showed every such KPI as explain-only. A month, quarter
  or year bucket on `created_at` or `modified_at` is accepted again, and a `date` field stays on its own
  calendar day in every time zone instead of moving to the day before west of Greenwich.
- Undoing a deal discount now also removes the discount (D6-T11). Before, the lines came back but
  the deal kept its discount percent, so repricing applied it to them again. Migration 0333 keeps
  the deal's previous discount with the snapshot.
- The OpenAPI document gave two routes each the operation ids `list_rules`, `create_rule`,
  `delete_rule` and `list_templates`, which broke the generated `api-types.ts` and the Angular build.
  The role conflict rule routes are now `list_role_conflict_rules`, `create_role_conflict_rule` and
  `delete_role_conflict_rule`, and the role templates list is `list_role_templates`; the paths are
  unchanged.
- Deal split amounts now follow a change to the deal's `amount` made through an ordinary record
  update (the deal-close sweep recalculates them); before, only the line, split and owner routes
  did, and `docs/deal-teams.md` said otherwise.
- Module Management's save now stores the configuration (Y4-T2). No migration created the
  `module_configuration` row, so the update wrote nothing: the switch held only in the answering
  node's memory and was lost at the next restart or hourly reload, and never reached other nodes.
- Imports: an exported file with column rules added every record again instead of updating it, as did one matched
  by an encrypted field; columns without a heading were left out silently; the chosen encoding was not used; an
  empty second column wiped what the first had filled; "all or nothing" with a bad row ended the import for good;
  the preview showed sensitive values of unchecked rows, and sample values of a sensitive column reached the AI
  model.
- Moves from another system: a record whose link was not written yet was refused and never came back; taking a
  load back skipped every record whose files or links were written after it; a failed load blocked taking back
  the one before it.
- Crawled sites: a site that could not be reached counted as read; the reason a page failed was thrown away;
  "Keep ours" was asked again after every crawl; an address inside the own network could not be added at all;
  pages beyond the limit were left out without a word; a crawl whose server went away ran for ever; pages that
  answer 404 were never retired; a page whose item was deleted could not be taken in again; pages taken in were
  not found by search until each item was published by hand.

### Changed
- Solo's recovery point is 24 hours for every scenario, matching its daily backup (migration 0410; targets an operator changed are kept). The model API's writes (`/api/v1/admin/model`: commands, publish, blueprint apply and rollback, app retirement, import) are refused on the production profile unless a break-glass window is open, as the admin entity routes are.
- Notes, note replies, activities, communications, follows, tags and reminders point at their record through a polymorphic lookup (A8-T4, platform changeset 0080): a write naming a record that does not exist, is not live or cannot be read is refused, and `entity_name` and `record_id` are set together.
- The web money control and list cells show an amount in its own currency with its decimals, a picker for `<field>_currency` and the base amount as a hint (A19-T5); `GET /api/v1/currencies` is new, and the static `currency-rates.json` and browser-side conversion are gone.
- A rollup's sum, average, minimum or maximum over a money field with the `fx` option reads its base amounts, so mixed currencies roll up in the base currency at each record's rate (A19-T4).
- An entity takes up to 1,000 fields (was 500) (A1-T3), and a new field is refused once the table has used 1,500 of PostgreSQL's 1,600 column slots, dropped columns included.
- A platform upgrade that changes a property the customer also changed no longer keeps the customer's
  value silently (Y11-T6): it keeps it and records an open conflict in `metadata_layer_conflict` with
  the old and new platform values and the customer's, for a builder to resolve.
- A platform upgrade now fixes the parts of an entity or field a customer did not change (Y11-T4).
  Each metadata write records which properties it set and for which layer (platform, app or
  customer); a seed applies the platform's definition property by property and keeps what an app
  or the customer set, where before it skipped a customised row whole. A row customised before
  this release keeps every property that differs from the platform's definition at the first
  upgrade, since a customer edit and an older platform value cannot be told apart.
- `GET /api/v1/{entity}` now runs through the same query engine as `POST /api/v1/query/run`
  (S4-T12): the same select, filter and sort answer the same rows, and paging under a sort other
  than `id` resumes at the right place. Its `next_cursor` now carries the sort keys, so a cursor
  issued before this release is a 400 `invalid_cursor`; read the first page again. A list whose
  plan exceeds the interactive cost limit is a 422 `query_too_large`.
- A delete's lookup rules now apply at every depth (A7-T1). A record that a cascade deactivates has its own dependents' rules applied in turn, and a restrict lookup anywhere below refuses the whole delete with `409 cascade_restricted`, whose message names the blocking path. Restoring the deleted record brings back what the cascade took, at every level. Before, a cascade stopped one level down.
- Sensitivity labels (A1-T2): a field labelled Secret is never readable inside an agent action, grant
  or administrator or not, unless its options set `allow_ai: true`; DSR exports count confirmed labels
  in the cross-border transfer gate (Health and Secret as special category, Personal and Financial as
  personal data). Financial and Health reads were already gated and view-logged (Q15-T2, Q15-T5).
- The read replica lag breaker is on by default (AA8-T1): `database.replica_max_lag_secs` defaults
  to 30 seconds (was off), so reads fall back to the primary while the replica is more than 30
  seconds behind; `null` turns it off. `loadtest/scripts/run-pooler-100-nodes.ps1` load-tests 100
  simulated nodes through pgbouncer.
- `attome init` starts a new deployment with the smallest module set (AK6-T1): the platform basics,
  the app it is for (`--app sales`, the default; `service`, `both`, or `all` for every module) and the
  modules its `--pack`s require, written as the module configuration. A database that already has one
  keeps it. Before, a new deployment ran every module.
- Field security follows sensitivity labels (Q15-T2): a field whose confirmed label is Personal, Financial,
  Health or Secret now needs a field-security read grant, like an `is_sensitive` field, on every surface.
  Labels mapped by the A1-T1 migration are unconfirmed and change nothing until a builder confirms them;
  confirming one hides the field from roles without a grant.
- Notification and document templates render through the template engine (Z13-T8): the old
  `merge_placeholders` is gone and `Template::placeholders` reads the same `{{ name }}` form with each
  caller's rule for unknown names. Two differences, both stricter: in HTML a value inside a URL
  attribute is URL-checked (`javascript:` becomes `#`), and plain-text values drop control
  characters other than line breaks and tabs.

### Added
- Bots on WhatsApp and SMS (N18-T1). A WhatsApp or SMS system whose config names a `bot` (an
  agent definition) answers known people's messages with that agent, through the same runtime as
  the web-chat widget (`attome_ai::bot`): one session per person, replies sent on the channel and
  written on the timeline, and a hand-off (asked for in English or Arabic, or decided by the turn)
  routes the conversation to the system's queue and silences the bot on that thread. Migration
  0336 adds `bot_thread` and the `whatsapp` and `sms` conversation surfaces. See `docs/agents.md`.
- Money amounts carry their currency (A19-T1). Each `currency` field gets a companion text field
  `<field>_currency` holding an ISO 4217 code, filled with the deployment's base currency
  (`core.base_currency`, `USD` by default) when a write names none, and the amount is rounded to
  its currency's decimals on write (KWD, BHD and OMR 3, JPY 0). Migration 0335 adds the
  `currency` table; new money columns are `NUMERIC(20,6)`; amounts stored before get the base
  currency at the next boot. See `docs/money.md`.
- Polymorphic lookups take a delete rule per target entity (A8-T2): `options.polymorphic.on_delete`
  (`restrict`, `orphan` or `cascade-deactivate`, `"*"` for the rest); a cascade is undone by
  restoring the target.
- Metric snapshots follow the metric's own calendar (P9-T16): a Hijri metric's values now land on
  Umm al-Qura months, and `week_start` sets a weekly metric's weeks. `docs/metrics.md` describes
  periods, dimensions, bands, versions and the rest of KPI management (P9-T17).
- Metric drafting actions (P9-T13): `metric.draft_definition` drafts a builder spec from a sentence
  and saves nothing; `metric.draft_commentary` drafts a period's commentary and returns the
  `record.create` call that would save it.
- Metric scorecards and catalogue (P9-T12): `GET /api/v1/metrics/scorecards/{id}` (newest stored
  values with targets and stale/failed flags), catalogue fields on `GET /api/v1/metrics`, and
  `GET /api/v1/metrics/{id}/comments`.
- Metric governance (P9-T11): role-limited metrics (`visible_role_keys`) show only to their roles;
  a lookup breakdown hides members whose record the viewer cannot read; hand-entered values need
  `attome_metric.enter_value`; certifying goes through `POST /api/v1/metrics/{id}/certify` under
  `attome_metric.certify`, and a new definition version withdraws it. `certified` and
  `certified_at` can no longer be set through the record API.
- Search by meaning (N16-T1): for the entities named in `search.semantic_entities` (none by
  default), records' indexed text is embedded with the local model and a full search adds the
  nearest records to its word matches, fused in one ranking.
- Nightly directory sync (Q4-T2): with `auth.ldap` set, the `ldap_sync` job links the directory's
  people to their accounts, applies their groups' roles, and disables accounts whose entry is
  gone. A listing that is empty, or would disable more than half the linked accounts, disables
  no one.
- Metric backfill (P9-T10): `POST /api/v1/metrics/{id}/backfill` with `{from, to}` queues a job
  that computes a builder or formula metric's past periods, twelve per run, as snapshots marked
  `is_backfill` (migration 0334). A period that already has a snapshot is skipped.
- Account hierarchy and group totals (D2-T1, CRM changeset 0008): `parent_account_ref` is the
  account hierarchy, and a hierarchy lookup's new `top_field` option keeps `top_parent_ref` on
  every account at its group's root. `sales_parent_ref` is a separate sales parent.
  `group_open_pipeline` and `group_won_revenue` total the group's open and last year's won deals
  on the top parent.
- Dashboard drill guide (P7-T13): `docs/dashboard-drill.md` covers the records route and its
  parity, filters and trails, `aggregate_only`, `drill_levels` and the drill-down route,
  `drill_through`, comparing periods, explanations in words and the drawer and explain panel.
- Explaining a dashboard number (P7-T10): the read-only agent action `dashboard.explain_number`
  restates a widget's explanation in plain words, in the person's language, citing each filter and
  its origin. It reads the explanation as the caller, with the dashboard read privilege.
- Record trails in drills (P7-T9): the records route's answer gains `trails`, one per listed record
  in the rows' order: its `timeline_url`, the `last_change_audit_id` of the newest change to a field
  the widget filters on (any field when it filters on none), and `agent_run_id`, the agent session,
  when an agent made that change. One query per page.
- Comparing periods (P7-T8): `POST /api/v1/attome-dashboard/{id}/widgets/{widget_id}/compare` with
  `period_a` and `period_b` (`{from, to}`) lists, for a chart grouped by a date, the records that
  entered (in B and not in A) and left (in A and not in B), paged by id, and, for records in both,
  the newest change of the measured field from the field history. Only records the caller may see
  count. Above 5,000 records in a period the answer is a 422 `too_large`.
- Explanations in words (P7-T7): a widget's explanation now carries `definition_en` and
  `definition_ar` ("Total Amount of Deals where Status is won, by Owner" and its Arabic), the
  `measure_basis` (the date field and grain a chart is bucketed by), and, for a governed metric,
  `computed_at` and `lineage_url` (`/api/v1/metrics/{id}/lineage`). Every filter keeps its origin.
  `glossary_term_id` and `currency` are in the shape but stay empty for now: glossary terms link to
  entities, not measures, and amounts carry no currency code yet.
- Drill-through (P7-T6): a widget's `drill_through` (`target_kind` `dashboard` with
  `target_dashboard_id` and optional `target_page_id`, or `route` with an application path, plus
  `param_map` from a target parameter to the clicked attribute) sends a click elsewhere. The
  records route's answer gains `drill_through` with the target and the parameter values the click
  sets. The target applies its own access checks when it opens. Publishing blocks a missing target
  dashboard or a route that does not start with `/`, and warns about a parameter the target page does
  not declare.
- Drill by dimension (P7-T5): a chart widget's `drill_levels`, an ordered list of `{attribute, grain}`
  (grain `year`, `quarter`, `month`, `week`, `day`, `hijri_month` or `hijri_year` for a date field),
  lets a click open the next level: `POST /api/v1/attome-dashboard/{id}/widgets/{widget_id}/drill-down`
  with `path` (the bucket keys clicked so far) returns the next level's buckets over the widget's own
  scope, a breadcrumb back, and `additive` (true for a count or sum, whose child values add up to
  the parent). Past the last level is a 422. Publishing blocks a malformed list.
- Master data guide (L1-T12): `docs/master-data.md` covers master entities and hub styles,
  contributions and survivorship by source system, provenance, the steward routes, cross-references
  and point-in-time reads, distribution to subscribed systems, reference code mappings, the steward
  agent tools, and what is not built yet.
- Rollup editor and drill-down (A10-T6): the entity editor has "Add rollup", where you pick the
  function, the related entity and its lookup back, the field, a filter, a window and the mode
  (exact only for a count or sum with no filter or window). It shows how many records the
  backfill fills and in how many batches. On a record, a rollup field's "How is this
  calculated?" lists the related records it counts that you may open, and how many more it
  counts that you may not. English and Arabic.
- Rollup explain (A10-T5): `GET /api/v1/{entity}/{id}/rollups/{attribute}/explain` returns the
  rollup's definition (function, mode, path, field, filter, window), the stored value, how many
  related records it counts, and the first 100 the caller may read with their amounts. Records the
  caller may not read are counted as `hidden` but never listed. It needs read access to the record
  and the field.
- Rollup backfill and nightly heal (A10-T4): saving a rollup field queues `rollup_backfill`, which
  fills every existing parent 1,000 at a time, each run queueing the next. The nightly `rollup_heal`
  recomputes about 1% of each rollup's parents, plus the parents of a windowed rollup whose
  related records left the window since the day before. It fixes and logs every value that
  drifted, such as after a hard delete or a bulk SQL update.
- Rollup exact mode (A10-T3): an `exact` count or sum over one lookup is kept right inside the
  related record's own write. Create, update (a new amount or a new parent), soft delete and
  restore take back what the record counted and add what it counts now, on the parent's row, so
  concurrent writes to one parent add up. min, max, average, first, last, distinct counts and
  rollups with a filter, a window or more than one lookup are refused in exact mode at save, so use
  fast mode for those. A hard delete or a bulk SQL update is put right by the nightly verify
  (A10-T4).
- Rollup fast mode (A10-T2): a `fast` rollup is recomputed a few seconds after a related record
  changes. The `rollup_fast` job (every 5 seconds) reads the change feed, follows each changed
  record up the rollup's path, by its lookup now and before the change, so a record moved to
  another parent updates both, and recomputes each affected parent with one statement per batch.
  The value is written as the platform's own: it does not bump the record's row version and
  emits no change event.
- A view from a sentence (A13-T5): the agent action `view.plan` turns "deals closing this month over
  50k" into a personal view to confirm: its name, columns (related fields included) and filters,
  checked like `query.plan`'s. It saves nothing; it returns the description and the
  `POST /api/v1/views` body. `query.plan` now also accepts the dynamic values (`@today`,
  `@this_month`, `@last_n_days(n)` on dates; `@me`, `@my_team`, `@my_unit` on lookups).
- Related columns in lists and views (A13-T1): `select` in `POST /api/v1/query/execute`, and a
  view's columns, may name a field of a related record through one or two lookups
  (`account_ref.industry`, `account_ref.owner_ref.name`). The value is read for the page with
  the caller's access to the related record and field: one the caller may not read, a deleted
  one or an empty lookup reads as null, and a path through a field the caller may not read is
  refused like an unknown attribute. A related column is shown, not filtered, sorted or searched
  on. A view's own query must return the first lookup.
- Rollup fields, definition (A10-T1): a new `rollup` field type (code 23) holds a value computed
  from related records. Its options name the function (`count`, `distinct_count`, `sum`, `min`,
  `max`, `avg`, `first`, `last`), the path to the related records (one to three steps, each an
  entity and its lookup back), the field aggregated, an optional condition that runs in the
  database, an optional window of the last N days on a date field, `order_by` for first and last,
  the mode (`fast` or `exact`) and the `result_type`, which must be the one the function gives.
  Saving checks all of it against the entities as they are, and the column takes the result type.
  A rollup is never written by a client, a copy, a merge, an import or a rule, and forms show it
  read-only. Computing the values comes with A10-T2 and A10-T3; until then the column stays empty.
- Formula editor (A9-T4): a formula field's card in the entity editor has "Edit formula", which
  opens the expression editor with the field's mode (worked out when saved, or when read). A
  formula worked out when read completes field paths through lookups (`account_ref.region_ref.code`,
  up to five), and the in-browser check knows them. The preview on a sample record now follows
  lookups too: `POST /api/v1/admin/expressions/validate` declares the paths an expression reads and
  reads the sample's related values the way a formula's are read.
- Metadata layers guide (Y11-T16): `docs/metadata-layers.md` explains the platform, app and customer
  layers and how the ledger's four owner names map onto them, upgrade conflicts and their
  resolution, resets, app order and clashes, reserved names (`attome_`, `xrm_`), locks, the agent
  limit, and the steps that retire `is_customized`.
- Search finds a name from its spelling in the other script (A25-T12): `Abdullah`, `Abdallah` and
  `Abd Allah` find `عبدالله`. Titles are indexed with transliteration keys (four letters or more, so
  short names do not over-match); records indexed earlier gain them when next indexed. The builder
  page `docs/search-builder.md` covers searchable attributes, synonyms, stop words, pins and counts.
- A `map` view kind (B15-T2, migration 0332): `view_metadata.location_field` names a geolocation field
  (`label_field` and `color_field` optional); the list page draws the view's records on a map with
  nearby records clustered, and lists them underneath. The server fetches the tiles for signed-in
  people (`GET /api/v1/maps/tiles/{z}/{x}/{y}`) from the deployment-wide `maps.tile_url` setting
  (OpenStreetMap's public tiles by default, or your own tile server), so the browser talks only to the
  deployment and the page's Content-Security-Policy is unchanged; `maps.attribution` is the credit
  shown. The map library (MapLibre GL JS, BSD-3-Clause) is served from the deployment and loads only
  when a map is shown.
- An optional standby region (AB2-T9): `ops.standby_region` (`region_code`, `patroni_api_url`,
  `scope`) names a Patroni standby cluster in another region (`deploy/ha/patroni-standby.yml.example`,
  `deploy/ha/README-standby.md`). Boot refuses it unless its region is in `residency.allowed_regions`.
  `attome drill standby-promote --cluster <name> --confirm <name>` promotes it after checking both
  names against the configuration and the standby's own Patroni.
- Python, C# and Java SDKs for the record API and `query/execute`, generated from `openapi.json` with
  Attome's layer for API keys, retries, idempotency keys and paging (S3-T1, `sdks/README.md`).
- Dashboard data definitions can keep their result in an aggregate cache (`cache`:
  `{ "refresh": "on_change" | "scheduled", "max_age_seconds": 60-86400 }`) so a dashboard read does
  not scan the entity again (AA11-T1, migration 0331). Entries are keyed by the caller's exact
  statement and values, so only callers with the same access share one; see `docs/caching.md`.
- Formulas computed when read (`mode: read_time`) can read through lookups, up to five of them
  (`account.owner.manager.region`), resolved for each record when it is read (A9-T2). A path may end
  at another entity's formula; a save that would make formulas read each other in a cycle is refused
  naming the cycle. A stored formula still reads only its own record's fields and is refused if it
  reads through a lookup. The rules language now accepts paths of up to five hops; business rules
  still follow three.
- Dashboard widgets can be marked `aggregate_only`: their records cannot be listed (422,
  `details[0].code` `aggregate_only`), and the explanation still works (P7-T3). A KPI drill now says
  `some_records_hidden` when the viewer reads less of the entity than the metric counts, without
  saying how many.
- Directory sign-in (Q4-T1): `POST /api/v1/auth/ldap/login` signs a person in with their Active
  Directory or OpenLDAP username and password over LDAPS (or StartTLS), set up with `auth.ldap`;
  plain LDAP stops boot. The Attome account is the directory's email address, created on the
  first sign-in unless `auth.ldap.create_users` is off, and `auth.ldap.group_roles` gives roles
  from directory groups at each sign-in, taking back the ones the directory gave once the group no
  longer lists the person (migration 0330). SSO-only rules and the role MFA policy apply as for a
  password.
- Passkeys (Q6-T1): `GET /api/v1/auth/passkeys`, `POST .../passkeys/register/start` and `/finish`,
  and `DELETE .../passkeys/{id}` (adding or removing one needs a fresh `passkey_manage` step-up);
  a passkey as the second factor of a password sign-in (`POST /api/v1/auth/mfa/passkey/start` and
  `/verify`, and `passkey: true` on the challenge), a passkey step-up for any operation a person
  with a passkey must step up for (`POST /api/v1/auth/step-up/{operation}/passkey` and `/verify`;
  `passkey` is now named in `acceptable_factors`), and a sign-in with a passkey
  alone (`POST /api/v1/auth/passkey/start` and `/verify`) for holders of a role whose sign-in policy
  sets the new `passkey_sign_in` (migration 0329), never past a single sign-on rule. A passkey now
  counts as an enrolled second factor and as a break-glass account's authenticator, and an
  administrator's MFA reset removes the person's passkeys too. `auth.passkey_rp_id` and
  `auth.passkey_origins` name the relying party; unset, the frontend URL's host and origin.
- Passkeys on screen (Q6-T2): a Passkeys card on `/settings/security` (list, add with a name, remove),
  "Sign in with a passkey" on the sign-in page, "Use a passkey instead" for the second factor,
  "Use a passkey" in the step-up prompt, and the passkey sign-in switch on the role form.
- Your own sessions (Q8-T4): `GET /api/v1/auth/sessions` lists where you are signed in (browser,
  sign-in method, country when `auth.geoip_database` is set, start and last activity, and which
  one is this browser); `DELETE /api/v1/auth/sessions/{id}` ends one and
  `POST /api/v1/auth/sessions/end-others` ends every other, forgetting a browser remembered in an
  ended session. A new sign-in now records its browser, method and country on the session
  (migration 0328), and a refresh keeps them.
- Administrators' session lists (Q8-T5): `GET /api/v1/admin/security/sessions?role_id=`,
  `GET /api/v1/admin/security/users/{id}/sessions`, `DELETE /api/v1/admin/security/sessions/{id}`,
  and `POST .../users/{id}/sessions/revoke-all` and `.../roles/{id}/sessions/revoke-all`, which
  also move the people's auth epoch on so their access tokens stop at once; a role with more than
  500 holders is ended by the `revoke_role_sessions` job in batches of 500.
- Sessions on screen and the idle warning (Q8-T9): a Sessions card on My Access, the
  `admin/security/sessions` screen, and a warning a minute before the roles' idle limit
  (`idle_secs`, now in `GET /api/v1/auth/session`) with "Stay signed in". The notification and
  work-offer pollers send `x-attome-background: 1`, so they no longer keep a session alive.
- Refresh bound to the browser (Q8-T8): a refresh from another browser family than the session
  signed in from, or (outside the mobile app) another country, is refused with `401
  reauth_required` and does not rotate, so a stolen refresh cookie needs a new sign-in with MFA.
  `auth.refresh_device_binding` (default true) turns it off behind a NAT pool.
- Customisations a release affects (Y11-T12): when a platform or app release retires, deletes or
  renames an entity or field this system customised, the release report gets a
  `customisation_affected` item naming the properties and, for a rename, the new name, and
  `GET /api/v1/admin/metadata/upgrade-impact?changeset_id=` lists them for a planned changeset.
  Nothing is moved automatically.
- Resetting a customisation (Y11-T9): `POST /api/v1/admin/metadata/{kind}/{key}/reset` (with
  `?preview=true` to see what changes) puts an entity's or field's customised properties back to the
  app's or platform's values, and `POST /api/v1/admin/metadata/resets/{reset_id}/undo` undoes it once.
- Calendars, the rest of Z12 (see `docs/calendars.md`): holiday rules and seasons per calendar
  (`/api/v1/admin/calendars/{id}/holiday-rules`, `.../holiday-rules/expanded`, `.../seasons`),
  moon-sighting confirmation (`/api/v1/calendar-sightings`), the Saudi, UAE and Omani holiday
  packs (`GET /api/v1/admin/calendars/packs`, `POST .../packs/{code}/apply`) with a yearly review
  reminder, iCal holiday feeds (`/api/v1/calendar-feeds`, fetched daily), calendar assignments to
  people and teams (`/api/v1/calendar-assignments/{subject_type}/{subject_id}`), the agent actions
  `calendar.list_holidays` and `calendar.propose_holiday` (approved by an administrator), and the
  calendar manager screens for all of them, in English and Arabic.
- Upgrade conflicts can be listed and resolved (Y11-T7): `GET /api/v1/admin/metadata/conflicts` and
  `POST /api/v1/admin/metadata/conflicts/{id}/resolve` with `keep_customer`, `take_platform` or
  `combine` (with a value). Taking or combining changes the entity or field at once and is audited.
- Emailed sign-in codes as a weaker second factor (Q5-T5): `POST /api/v1/auth/mfa/code/send` and
  `POST /api/v1/auth/mfa/code/verify`, for a person every one of whose roles lists `email` among its
  factors and whose address is verified; never for an administrator. The session records `otp_weak`.
- Remembered browsers (Q5-T4): `POST /api/v1/auth/mfa/verify` takes `remember`, and a browser
  remembered after a second factor skips it at later password sign-ins for the role's
  `remember_device_days`, until the account's sessions or password change. Never for an administrator.
- `GET /api/v1/admin/metadata/{kind}/{key}/layers` shows an entity's or a field's layer stack: each
  property's value in the platform, app and customer layers and the one that applies; `/layers/diff`
  lists the properties two layers set differently (Y11-T5).
- Status notices and the incidents console (AB11-T9, AB11-T10): the shell's status bar also shows the status
  page notice (read every minute while the tab is visible, dismissible); `/xrm/ops/incidents` lists incidents,
  opens drafts and publishes updates with English and Arabic side by side (corrections, never edits), and
  `/xrm/ops/maintenance` plans and cancels windows. Agent actions `ops.status` and `ops.draft_incident_update`
  read the status and suggest bilingual update text; neither publishes.
- Automatic draft incidents (AB11-T4): with the setting `ops.status_watch` on, a status component down
  for three minutes gets one internal draft incident while none is open for it (migration 0315 keeps
  `degraded_since`); `ops.status_auto_publish_minutes` (0, off, by default) publishes such a draft with a
  bilingual investigating update after that many minutes.
- Planned maintenance (AB11-T5): `POST /api/v1/ops/maintenance`, `PATCH /api/v1/ops/maintenance/{id}` and
  `POST /api/v1/ops/maintenance/{id}/cancel` (`ops.incident.publish`, `If-Match` on changes; both titles,
  a future start and a later end), audited; `GET /api/v1/ops/maintenance?from=&to=` lists the windows in a
  range for any signed-in user (internal ones need `ops.read`).
- Incidents (AB11-T3): `POST /api/v1/ops/incidents` opens a draft and `PATCH /api/v1/ops/incidents/{id}`
  (`If-Match`) changes it while it is a draft (`ops.read`); `POST /api/v1/ops/incidents/{id}/updates`
  (`ops.incident.publish`) publishes an update in English and Arabic (both required), moving the
  incident to its stage and resolving it at `resolved`; a correction is a new update naming the one it
  corrects. `GET /api/v1/ops/incidents` and `GET /api/v1/ops/incidents/{id}` read them. All audited.
- An entity settings page at `/xrm/admin/entity-settings` (A31-T5): an entity's preset and per-feature
  switches, each with what it costs to keep on, saved and published as its `entity_settings` object;
  a data-protection card (field labels, encryption, retention rules, active legal holds); and a table
  comparing every entity's effective settings.
- Status page data and reads (AB11-T1, AB11-T2): migration 0314 adds components (seeded sign-in,
  records, search, email, AI, portal, integrations), incidents with append-only updates,
  maintenance windows and status subscribers. `GET /api/v1/ops/status` (any signed-in user) gives
  each component's state from the capability probes, raised by open incidents, plus open incidents
  and maintenance; internal ones need `ops.read`. `GET /api/v1/ops/status/banner` gives the one
  notice to show (the worst open incident, or maintenance within 24 hours) in the
  `Accept-Language` language, or `204`. Both need the `ops` module.
- Formula fields take `options.mode` (A9-T1): `stored` (the default, computed on every write) or
  `read_time`, computed whenever a record is read (`GET /api/v1/{entity}/{id}`, lists and
  `query/execute`), so a formula over `today()` is never stale; its column stays empty, and other
  surfaces (exports, search) read it empty. Not with `generated: true`.
- `geolocation` and `json` field types (A2-T3), both `JSONB`. A point is stored as `{"lat", "lng"}`
  (`"lat,lng"` is accepted and exported in CSV/XLSX), indexed by GiST as a point when the field is
  indexed, filtered with the new `within_km` operator (`"lat,lng,km"`) and sorted nearest first by
  `query/execute`'s new `order_near` (`"lat,lng"`, one page). A `json` field takes an optional
  `options.schema` (a JSON Schema subset: types, enum, bounds, pattern, required, properties,
  `additionalProperties: false`, items) checked on every write.
- The rule language runs in the browser (Z11-T13): `attome-rules-wasm` builds the server's own
  evaluator to WebAssembly (`scripts/build-rules-wasm.ps1`, committed under
  `web/projects/base/src/lib/rules/wasm`), and `@attome/base`'s `RulesEvaluatorService` validates and
  evaluates an expression with it, answering as `POST /api/v1/admin/expressions/validate` does. The
  host app serves the module at `/rules/attome_rules_wasm_bg.wasm`; it loads on first use.
- One expression editor (Z11-T14) for business-rule expressions, advanced conditions and state-model
  guards: it checks as you type, underlines the part an error points at and explains it in English
  or Arabic, completes field and function names, and previews a sample record's value, trace and
  whether the expression runs in the database.
- Business units carry a materialised path (Q10-T3): migration `0312_organization_unit_path.sql` adds
  `organization.unit_path`, kept right by triggers on every write; moving a unit under its own
  subtree is refused. Business-unit reach reads it as one indexed range.
- Social conversations reach the person (J8-T2): a Messenger or Instagram direct message is written
  on the sender's new `social_profile` record (channel, handle, name; created on their first
  message), or on the record an agent linked the profile to (its `party_entity`/`party_id`, e.g. a
  contact), so it is on that record's timeline; with a `queue_id` on the Meta system it is routed
  by the unified router. Comments and reviews stay on the system's record (platform changeset 0079).
- WhatsApp conversations (J5-T2): the WhatsApp Cloud API posts to `/api/v1/whatsapp/{key}` (the
  WhatsApp system's `inbound_key`; `GET` answers the subscription check, each `POST` is checked
  against the app secret). Each message is an inbound `whatsapp` communication on the sender's
  contact, lead or account (matched by phone, E.164), threaded with their earlier messages; an
  unknown number becomes a lead or contact per the system's `unknown_sender`. With a `queue_id` the
  conversation gets a waiting chat queue item for the unified router. A stop word withdraws the
  person's WhatsApp consent, and marketing templates pass the consent gate. `communication.channel`
  gains `whatsapp`.
- The service workspace shows work offers (J10-T2): the soonest open offer from the unified router
  appears with its channel and a live countdown; Accept takes it and opens its record as a session
  tab, Decline passes it to the next agent. Offers now carry the held record's `record_entity` and
  `record_id`.
- The unified router (J10-T1): every 15 seconds it offers each waiting queue item, most urgent first,
  to the best available agent of its queue (present, holding the needed skills, under their capacity
  for the item's channel: `agent_channel_capacity`, else 3 chats or 1 call at once; least loaded
  first). An offer not taken in 30 seconds goes to the next agent, and an item waiting past its
  queue's `overflow_after_minutes` moves to the `overflow_queue_ref` queue. `POST
  /api/v1/queue-offers/{id}/accept` and `/decline`, `GET /api/v1/queue-offers/mine`; queue items
  gain `channel` and `sla_due_at` (migration 0311, platform changeset 0078).
- My queues (`service/queues`, G4-T3): every open item of the queues in one list, grouped by queue
  and ordered by priority then age, with bulk pick, release and transfer, and starter queue sets for
  IT, customer care and HR, named in the reader's language and skipping queues already there.
- Queue items can be picked, released and transferred (G4-T2): `POST /api/v1/queue-items/{id}/pick`,
  `/release` and `/transfer`, each recorded in the item's history (`GET .../history`, migration
  0310) and in the audit log. A queue's lead is alerted when more items wait than its
  `backlog_alert_count`, or the oldest has waited longer than its `unassigned_alert_minutes`
  (platform changeset 0077), on the work-queue escalation sweep.
- Service queues run on the V7 queues (G4-T1). A `skill_match` queue now assigns the least loaded
  available member who holds every skill the ticket needs at its level: the queue's
  `required_skills` plus the new `queue_item_skill` rows of the ticket's queue item, against the
  member's `resource_skill` rows, which gain a `kind` (skill, language, certification, product).
  Before, `skill_match` behaved like `manual`. Claims and assigns move the ticket's queue item to
  `picked` (platform changeset 0076).
- Queries filter through a polymorphic lookup (A8-T2): `regarding_id.city` joins each allowed
  target entity that has a readable `city`, on the pair naming that entity, so
  `regarding_entity = account AND regarding_id.city = Riyadh` filters as written. The targets must
  agree on the field's type; an `any` field reaches at most 8 entities.
- Migration waves can be compared and rolled back (A24-T5). `GET /api/v1/admin/migration-projects/{id}/waves/{wave_id}/compare`
  reports, per target entity, the rows sent, refused, created and updated, how many created records
  are still live, and for a sample of applied rows the fields whose stored value differs from the
  source. `POST .../waves/{wave_id}/rollback` takes the newest wave back: its imports are undone
  (created records deleted, updated ones restored unless changed since) or cancelled before they
  apply. A wave can now be `rolled_back` (migration 0309).
- Queues over any record (V7-T1): a `queue_item` puts a record of any entity in a `queue`, with a
  priority, a status (waiting, picked, done), an assignee and when it entered. The record is a
  polymorphic pair whose new `"any": true` option admits every entity. At boot every service work
  queue becomes a queue with the same id, and every ticket in one becomes an item.
- Reports (P1-T3): a grouped report draws as a bar, line, area, donut or funnel chart; prompts ask for
  values at run time as the saved query's typed parameters; a report is saved as a stored query and
  shared with roles and teams to run or to edit.
- App designer (A21-T3, `/xrm/admin/apps` and `/xrm/admin/apps/{id}/design`): an app's menu on the
  shared canvas, with forms, pages, dashboards, reports and flows dragged or clicked into a group and
  views and links added by id or address; the app's settings (name, icon, colours, languages, time zone,
  simple mode, which hides the advanced options) now ride in the navigation object as `settings`; a
  dependency map lists what each item opens and what a form reads; save and publish as drafts.
- Email designer (E2-T1, `/xrm/marketing/email-designer`, marketing pack changeset `0012`): headings,
  text, images, buttons, dividers, spaces and two-column rows on the shared canvas, right to left in
  Arabic; what the renderer would refuse is listed; preview renders on the server for a chosen person
  at desktop or phone width in a sandboxed frame; designs are saved as `marketing_email_design` records.
- Aggregate queries take `totals` (P1-T2): `rollup` adds subtotals along the group fields and a grand
  total, `cube` a total for every combination (a matrix's row, column and grand totals); the
  database computes them over the same filtered records, and each total row names the fields it
  adds up in `rolled_up`.
- Report builder (P1-T1, `/xrm/reports/builder`, `@attome/xrm/report/builder`): a table of chosen and
  related columns, a summary of one measure grouped by a field (dates by day to year) with its total,
  or a matrix by two groupings with row and column totals; filters; the first 50 rows preview live
  through `POST /api/v1/query/run` under the person's own access. No SQL.
- Slack app codecs (C6-T1, `connector::adapters::slack`): the per-workspace install link and its
  answer (bot token only), Events API bodies (URL check, link unfurls, mentions), notification and
  approval messages (the approval opens the single-use approval link, as Teams and email do),
  `chat.unfurl` bodies, and the `/attome search` command with its ephemeral answer.
- My Schedule (G17-T14, `/xrm/workforce/me`, workforce pack changeset `0006`): a person's published
  shifts for the next two weeks by day, laid out for a phone; give a shift to a colleague (a swap
  request), accept open overtime and time-off offers, a link to the leave request form; the view
  reloads when a notification arrives or a shift or offer changes.
- Page-view alerts (E14-T9, migration `0305`): with `marketing.tracking_alerts` on, a known visitor's
  view of a watched page (`marketing_watched_page`, `*` patterns) starts the flows whose trigger is
  `web.page_viewed` on the contact or lead, once per session and page; anonymous visitors start
  nothing. `GET /api/v1/marketing/tracking/live?site=` lists the sessions seen in the last five
  minutes with the page each is on (`marketing_tracked_site.read`).
- Speed to lead (D4-T2): with `sales.first_touch_minutes` set, each new lead gets a timer, and a lead
  still new with no activity or communication when it fires is escalated to its owner's managers;
  with `sales.stale_lead_days` set, a daily job gives open leads that went that long untouched to
  someone else their assignment rule picks (reason `rebalanced`, crm pack changeset `0007`). Both
  are off by default.
- A lead's Convert tab shows what the account, contact and opportunity would hold and the existing
  accounts and contacts they would repeat; each can be created or linked, the contact and the
  opportunity skipped, and the conversion undone. The lead list converts or disqualifies (with a
  reason) up to 100 selected leads at once (D3-T3).
- Process conformance (O8-T1, migration `0304`): case defs take a `stage:<entity>` source (the M7
  stage moves); `GET /api/v1/process/case-defs/{id}/conformance` replays each case against the
  entity's published stage process or its state model and reports the share of cases that conform,
  the forbidden steps with their counts, and the first deviating steps with their case.
- Website visits on timelines (E14-T8, migration `0303`): the `marketing_web_visit_summary` job (every
  ten minutes) writes one `marketing_visit_summary` per closed, identified web session (pages, minutes,
  key pages reached, source, campaign, account), and record timelines show them as `web_visit` entries
  on the contact, lead or account, one per visit.
- Ads codecs (E19-T1, `connector::adapters::ads_meta` and `ads_google`): Meta lead ads (the
  `leadgen` webhook and form answers mapped to a lead), Google lead forms (checked by `google_key`),
  audiences of consenting people only, hashed the way each platform matches (SHA-256 of the normalised
  e-mail and phone), and won deals as offline conversions.
- WhatsApp Cloud API adapter (J5-T1, `attome_integration::connector::adapters::whatsapp`): text,
  approved templates, media (link or uploaded id) and interactive buttons and lists as Cloud API
  bodies; the 24-hour window (outside it only a template goes); send answers, and inbound messages
  and delivery statuses read from webhooks. Inbound hooks take the `whatsapp` preset (Meta's
  signature and subscription check).
- Portal pages from CMS pages (T2-T4): the page kind takes `audience` (`public`, `portal`,
  `internal`), `seo_title` and `seo_description`; `GET /api/v1/admin/content/pages/{id}/as-page`
  (`?audience=`) maps a CMS page's draft blocks onto the page palette (`attome_content::page_import`),
  so the page designer opens an existing CMS page.
- `attome cluster plan --profile solo|team|ha|scale [--target native|compose|helm]` (U2-T1,
  `deploy/profiles/`): prints a deployment profile's systemd units and `config.json` overlay, a
  `docker-compose.yml`, or values for `deploy/helm/attome`, with each service's replicas and limits.
- Inbound hook preset `slack` (C6-T1, part): a hook verifies Slack's `X-Slack-Signature` (`v0=`
  HMAC-SHA256 of `v0:{timestamp}:{body}` with the app's signing secret) inside the timestamp window, so
  Slack Events API, interactivity and slash-command calls can start flows or create records.
- Workforce screens (G17-T13, `@attome/xrm/workforce`, `/xrm/workforce`, workforce pack `0005`): pick a
  planning group, build a draft schedule, see it as a people-by-days grid with shifts and breaks and
  the coverage per day, move a shift, publish (a stale write asks to reload); swaps waiting for a
  planner, intraday proposals to send and live adherence. Arabic and English, mirrored in RTL, with
  Hijri dates beside Gregorian.
- Starter flow templates (M6-T3, `templates/flows/`): twenty `flow_template` documents for sales,
  service, back office and MENA (ZATCA invoice approval, Hijri renewal and iqama expiry reminders), in
  English and Arabic, each instantiating with its defaults into a graph that passes publish validation.
- Lead conversion (D3-T2, `attome_sales::lead_convert`, migration `0302`, sales pack `0028`):
  `GET /api/v1/sales/leads/{id}/convert` previews the account, contact and opportunity values from
  the conversion map (setting `sales.lead_conversion_map`) and the existing records the duplicate
  rules match; `POST` (with `If-Match`) creates or links them, moves the lead's activities and notes
  and marks the lead converted; `POST /api/v1/sales/lead-conversions/{id}/undo` undoes it within 24
  hours while the records it made are unchanged.
- Lead assignment rules (D4-T1, crm pack `0006`, `attome_workflow::lead_assignment`): a new lead from
  any path goes to the owner of an earlier lead with its email or phone, else the owner of the account
  with its email domain, else the first enabled `lead_assignment_rule` (in order) whose condition holds
  and whose strategy (round robin, least loaded, skills, territory) finds someone in its team or role
  under the daily cap. The lead keeps `assignment_reason` and `assignment_rule_ref`; the
  `lead_assignment` job runs every 30 seconds off the change feed.
- Team and Splits tabs on the opportunity (D7-T7, `@attome/xrm/sales`): the team with role and access,
  add a person, remove one and copy the account team (flag `sales.deal_teams`); credit splits per
  member and type with a live total per type, a revenue type held to 100%, a reason and approval on a
  won deal, and amounts only when field security sends them (flag `sales.splits`). English and Arabic.
- Lead qualification (D3-T1, crm pack `0005`): leads are audited, and moving a lead to
  `disqualified` needs a `disqualify_reason` (the lead lifecycle's status reason, M8-T2); the lead
  form shows it, and a call outcome rule that disqualifies a lead sets a matching reason.
- Billing on shipment or delivery (F6-T13, sales pack `0027`, `attome_fulfilment::billing_trigger`):
  an order's `billing_rule` is `on_confirm` (the default, unchanged), `on_shipment` or `on_delivery`.
  For the last two the confirm asks billing for nothing and the `fulfilment_billing` job (every
  minute, change-feed consumer `attome-fulfilment/billing`) asks for each shipment line once the
  shipment has left or arrived: the shipped quantity at the line's net price, keyed
  `ship:{shipment_line_id}:{rule}` (`source_kind = shipment_line`), so it is asked once.
- Metric definition versions (P9-T9, migration `0301`): every snapshot stores the fingerprint of the
  definition fields it was computed with and its `definition_version`; a changed definition starts
  the next version. `GET` snapshot rows carry `definition_version` and `definition_fingerprint`.
- Impersonation banner and controls (Q13-T2): a banner on every page while a tab works in a view-as or
  act-as session, with the minutes left and End; View as and Act as on the user access page; and
  "Who can see or act as me" (`/xrm/me/impersonation`, in the profile menu) to allow or withdraw an
  administrator and see every session about you. `x-attome-impersonation` is a CORS-allowed header.
- View-as and act-as (Q13-T1): an administrator starts a 30-minute session as a person (fresh step-up,
  reason, one at a time, never as an administrator or machine) and sends its id in `x-attome-impersonation`;
  view-as refuses every write, act-as needs the person's consent (`/api/v1/me/impersonation-consents`,
  naming the administrator by `actor_id` or `actor_email`).
  Every request is logged first (migration `0300`) and every audit row carries both identities (initiator
  `4`, `impersonation`).
- Tree access (A17-T3): a role's entity access takes `read_owner_subtree`, `write_owner_subtree` and
  `delete_owner_subtree` (migration `0299`, off by default): the operation also reaches the records owned
  by the person and everyone under them in the position hierarchy. The security cache key moves to
  `security:ctx:v5`.
- Rule expressions in privilege conditions and dashboard variables (Z11-T16): a grant condition with
  operator `7` carries a rule expression, translated into the record filter's SQL and refused at save
  (422 `untranslatable_condition`) when it cannot run in the database; a dashboard variable with an
  `expression` (platform changeset `0074`) is evaluated over the variables resolved before it.
- Financial and Health read log (Q15-T5): every read showing a confirmed Financial or Health value in
  full is logged in `field_view_log` (migration `0298`), buffered per node and written every ten seconds;
  a full buffer is written by the read itself rather than dropped.
- Controlled-by-parent access (Q14-T3): entity settings take
  `"access": { "mode": "controlled_by_parent", "lookup": "<attribute id>" }`, and the entity's records then
  follow the parent record that lookup names (level, unit, owner, shares, rules and deny of the parent;
  the child's own deny still wins). One hop only.
- A Sharing tab on every record (Q14-T6): the owner and business unit, the record's shares (added and
  removed by anyone holding `{entity}.share`), and "Why can they see this?", which explains a chosen
  person's access through the access explainer. The permission sets, conflict rules and role templates
  pages moved to their own lazily loaded entry point, `@attome/xrm/core/security/access-admin`.
- Access screens (Q10-T12): role access levels show and set the create, assign, share, export and
  bulk levels and, behind `security.child_units`, the include-child-units choice;
  `POST /api/v1/admin/security/role-entity-access` and its list carry those columns, and bundles and
  changesets carry them with defaults for older files. New pages for permission sets, conflict rules
  and role templates, and end dates and reasons on role grants. Four feature switches, all off
  (`security.permission_sets`, `security.role_conflicts`, `security.grant_end_dates`,
  `security.child_units`), hide the advanced screens so a new deployment shows only roles.
- Unused-privilege proposals (Q10-T9): each node counts privilege use per person and day (migration
  `0297`, `privilege_usage_daily`, flushed every five minutes), and a daily job drafts a removal
  proposal for each role privilege none of the role's holders used in 90 days, listed at
  `GET /api/v1/admin/security/privilege-removal-proposals`. Drafts only; nothing is removed.
- Suggested roles (Q10-T7): modules suggest roles (sales rep and sales manager in sales, auditor in
  core), listed at `GET /api/v1/admin/security/role-templates` for the licensed modules and installed
  as an ordinary, editable copy with `POST .../role-templates/{key}/install` (recorded in the
  changeset like any role; migration `0296` remembers the template). Upgrades never change an
  installed copy, and nothing installs a template on its own.
- Conflicting-access rules (Q10-T8): migration `0295` adds `role_conflict_rule`, a pair of roles,
  privileges or permission sets one person must not hold together, managed under
  `/api/v1/admin/security/role-conflicts/rules` with `GET .../current` listing who holds a pair
  today. A role grant, team join, team role or set assignment that would complete a pair is
  refused (409 `role_conflict`); in `approval` mode a direct role grant goes to a second
  administrator with a reason instead, and the other paths refuse with
  `role_conflict_needs_approval`.
- Access paths (Q10-T10): `GET /api/v1/admin/security/users/{id}/effective-access?entity=&action=`
  adds `paths`, every role, team, permission set, conditional grant, position and direct grant that
  gives the person a level on the entity for the operation, from the resolver's own statement.
- Permission sets (Q10-T4, Q10-T5): migration `0294` adds `permission_set` with its entity levels,
  privileges and assignments to a user or a team, optionally until an end date. A live assignment
  adds the set's privileges and levels to the person exactly like one more role; an ended one gives
  nothing, and a set never carries `system.admin` (422 `set_cannot_grant_admin`). Administrators
  manage them under `/api/v1/admin/security/permission-sets` (the set, `/entity-access`,
  `/privileges`; behind the production authoring gate, like roles and field profiles) and assign
  them under `/api/v1/admin/security/permission-set-assignments/{set}`. Sets travel in bundles (`permission_sets`) and changesets (six new
  `attome-changeset/v1` operations, `upsert_permission_set` to `revoke_permission_set_privilege`);
  assignments are environment data and do not.
- Access explainer (Q14-T4): `GET /api/v1/{entity}/{id}/access/explain?user=&action=` lists why a
  person can or cannot read, change or delete a record: administrator, privilege, role level,
  business unit, ownership, user and team shares, default share, sharing rule and deny, with the
  deciding source marked. Asking about someone else needs the Security administration area; asking
  about yourself needs read access to the record (404 otherwise).
- Masked fields (Q15-T1): a field-security profile can show a sensitive field masked
  (`mask_format`: `last4`, `email`, `phone` or `full`; migration `0293`). PostgreSQL computes the
  mask in the projection, so the raw value never reaches the client; record get, list, related,
  expand and hierarchy reads show the masked text, bulk surfaces (export, query, reports) keep
  hiding the field, and a masked field cannot be updated. `POST
  /api/v1/admin/security/field-profiles/{id}/fields` takes `mask_format`; its `can_update` defaults
  to false with a mask and a masked field that could be updated is refused. The security-context
  cache key moves to `security:ctx:v4`.
- Sharing rules (Q14-T2): the `sharing_rule` metadata kind shares one entity's records owned by a
  unit, a team or a role's holders with another unit, team or role, to read or to read and change.
  A published rule is a condition in the record filter (no share rows are written), an explicit
  deny share still wins, and a rule that picks records by a condition is refused at save until the
  filter can compile one. Search and audit lists, which filter many entities at once, do not apply
  rules yet: they show less, never more.
- Per-operation access levels in the record-access resolver (Q10-T2): `RecordAction` gains create,
  assign, share, export and bulk over migration `0076`'s columns, and a business-unit depth whose
  `{action}_bu_children` is off stops at the person's own units. A NULL create, assign or share level
  is the write level; export and bulk are denied by default, except for roles still in D-589 legacy
  mode, which keep their read and write reach. The security-context cache key moves to
  `security:ctx:v3`, so each node rebuilds its cached contexts once after the upgrade.
- Opportunity Lines tab (D6-T10): the new `@attome/xrm/sales` entry point's line grid on the
  opportunity form, with totals that follow the typing, saves on blur, products from the price list,
  copy, currency minor units and the quote sync choice. See `docs/opportunity-lines.md`.
- Sourcing rules (F6-T4): the setting `fulfilment.sourcing.rules` places a confirmed order's goods
  lines (fixed location, nearest with stock from the order's new delivery coordinates, or fewest
  shipments), each fulfilment order keeps its `sourcing_reason`, and
  `POST /api/v1/fulfilment/orders/{id}/override-sourcing` changes the location before release. See
  `docs/fulfilment-delivery.md`.
- State model locks, reasons and record types (M8-T2): a model's `locked_states` make a record
  read-only in those states except the listed fields; `reason_field` and `reasons` require a status
  reason that fits the state; a model with `record_type` governs only records of that type.
  Migration `0292_state_model_rules` adds the columns and makes the active-model index per
  (entity, record type). See `docs/state-models.md`.
- Sequences screen (D17-T2): `/xrm/sales/sequences` enrols a marketing list's contacts in a published
  sequence (the enrol route now takes `list_id`) and starts a new sequence for the workflow editor;
  `GET /api/v1/workflow/sequences` lists the published ones. See `docs/sequences.md`.
- Automatic transitions (M8-T3): a state transition's new `auto_condition` (an attome-rules condition)
  moves a record by itself when it holds, checked after each write and daily (an invoice past its
  due date becomes overdue). Migration `0291_state_auto_transition` adds the column. See
  `docs/state-models.md`.
- Action buttons (AE1-T5): custom actions run from a record form's Actions menu, or on the selected
  records of a list in one call. See `docs/agents.md`.
- Risk tiers on every surface (AE1-T4): a person invoking a consequential action now confirms it
  (`"confirm": true` in the invoke, record-action and macro-run bodies, or `X-Confirm: true` on
  `/api/v1/actions/{name}`); without it the answer is `confirmation_required`. Agents still need
  approval. See `docs/agents.md`.
- Sales sequences (D17-T1): a workflow of the new kind `sequence` (`POST /api/v1/workflow/definitions`
  now takes `kind`, and a definition shows it). `POST /api/v1/workflow/sequences/{logicalname}/enrolments`
  enrols contacts, one run each; a reply, a meeting or a stage change of a deal at the contact's account
  ends their sequence before its next step, and the `sequence.send_window` step waits for the
  contact's sending window in their time zone. See `docs/sequences.md`.
- Arabic and dialect eval sets (AG4-T1): six eval suites of 50 cases each (finding records,
  updating, creating tasks, summaries and replies graded by rubric, and safety refusals), every case in
  Modern Standard Arabic or one of four dialects, under `crates/engine/attome-ai/tests/fixtures/arabic`,
  checked by `tests/arabic_eval_sets.rs`.
- Fulfilment screens (F6-T17): views To release, On hold, Backorders, In transit and Own fleet
  deliveries; Operations > Fulfilment, Shipments and Fulfilment exceptions in the sidebar (fulfilment
  module only); the Arabic label of a product's fulfilment kind (fulfilment pack changeset 0007).
  `GET /api/v1/fulfilment/orders?order_id=` (`fulfilment_order.read`) gives a sales order's lines with
  ordered, shipped, delivered and backordered quantities, the promised date and the shipments; a sales
  order's form has a Fulfilment tab showing it (new entry point `@attome/xrm/fulfilment`, loaded when
  the tab opens).
- Macros (G6-T2): a new metadata kind, `macro`, lists actions to run on records of one entity, with
  `{{entity}}` and `{{record_id}}` filled in. `POST /api/v1/macros/{name}/preview` shows each record's
  steps, arguments and problems without running anything; `POST /api/v1/macros/{name}/run` (at most
  200 records) runs the steps through the action gate as the caller, each held for the macro's undo
  window (10 minutes by default) so it can be cancelled.
- Custom actions as routes (AE1-T2): `POST /api/v1/actions/{name}` runs the published custom action
  `custom.{name}` as the caller. Its arguments are checked against the input schema with every
  problem by field (`422` in the field-validation shape), a consequential one needs an
  `Idempotency-Key`, and an action that waits on a confirmation or an approval answers `202`. The
  deployment document (`/api/v1/openapi/deployment.json`) lists each custom action the caller may
  run, with its schema.
- Transition actions run (M8-T1): a transition's exit and entry actions, stored until now but never
  run, are run after the transition commits. A change-feed consumer sees every change of a state
  field (through `/transition` or an update) and queues one job per change; the job runs the actions
  through the action gate, as the person who made the change, each with its own idempotency key, and
  a failure is retried and then kept as a dead letter.
- Custom actions in MCP and flows (AE1-T3): published custom actions appear in MCP `tools/list`
  from their definition, and the new flow node `custom_action` runs one with the wired `args` through
  the action gate (the run and node key it once); publishing a flow checks that the action exists.
- Custom actions (AE1-T1): a new metadata kind, `custom_action`, defines an action backed by a
  published flow; on publish it is loaded into the AI action registry as a second source, with the
  same descriptor (risk tier, retry class, required privileges, input schema), as `custom.<name>`.
  It can never take a built-in action's id.
- Theme from brand guidelines (B13-T11): the AI action `brand.draft_from_document` reads a theme's
  `guidelines_pdf` asset, asks the model for theme tokens and saves them as a new draft of that
  theme's scope (administrators only, a Configuration audit event); a reply that is not a valid
  theme saves nothing, and publishing stays a person's step.
- Loyalty points as deferred revenue (F11-T9): with revenue contracts on and the new setting
  `revrec.loyalty_point_value` above 0, a nightly job adds a `loyalty_points` obligation to the
  contract of each order that earned points (priced net of `revrec.loyalty_breakage_percent`) and
  recognises it as the member's points are redeemed, first in first out, releasing the rest once a
  lot is used up with some expired.
- Schedule adherence (G17-T10): minute rows per person (migration 0289) compare presence, read
  through a `PresenceSource` until J10's presence events exist, with the published schedule held
  per node and rebuilt from the database; the tolerance is `workforce.adherence_tolerance_minutes`
  (3). A nightly job writes each person's adherence and conformance per day and keeps minute rows
  35 days. `GET /api/v1/workforce/adherence/live?group=` (new privilege `wfm_adherence.read`, workforce
  pack changeset 0004, members of the group only) and `GET /api/v1/workforce/me/adherence`.
- KPI trees in dependency order (P9-T8): the scheduled snapshot sweep now also computes formula
  metrics, after their children (`parent_ref`) and formula inputs, so a formula reads the same
  run's snapshots; a cycle leaves formula metrics out and is logged.
  `POST /api/v1/metrics/{id}/compute-tree` computes a metric and every query and formula metric
  under it in that order, reporting each one's outcome; a cycle is `422` naming its metrics.
- Marketing attribution for won opportunities (E15-T1): a nightly `marketing_attribution` job
  collects the touches of a won opportunity's account contacts in the year before the close
  (profile events and form submissions) and stores every model's credit per touch, share and amount
  (migration 0288); it recomputes an opportunity only when it changed.
  `GET /api/v1/marketing/opportunities/{id}/attribution?model=` reads one model by touch and by
  campaign.
- Identity links (E24-T1): `marketing_identity_link` (migration 0287) ties an email, tracking
  visitor, portal user or phone to one contact, linked only by deterministic events (a form with an
  email now links its email and visitor; sign-in and email-click callers use the same rules). A
  second contact claiming a linked identifier is kept as a conflict, never moved:
  `GET /api/v1/marketing/identity/conflicts` lists them and
  `POST /api/v1/marketing/identity/conflicts/{id}/resolve` keeps the link or moves it.
- Profile event ingestion and contact traits (E23-T2): `POST /api/v1/marketing/profile-events`
  takes up to 500 events per batch (60 batches a minute per caller, `contact.update`), each for a
  readable contact or an anonymous id within the last 7 days; events that fail a check come back
  with their index and reason. `GET /api/v1/marketing/contacts/{id}/traits` rolls the contact's
  events up into last seen, visits, purchases and their total, when read.
- Cascading metric targets (P9-T7): `POST /api/v1/metrics/{id}/targets/spread` (privilege
  `attome_metric.set_target`) writes a period's total target and one child target per member of a
  metric dimension, by given shares (summing to 1) or by last year's actuals per member. Children
  are rounded to cents and add up to the parent; a repeated spread updates the same targets.
- Delivery proof for the own fleet (F6-T11): the shipment's driver calls
  `POST /api/v1/fulfilment/shipments/{id}/out-for-delivery`, then
  `POST /api/v1/fulfilment/shipments/{id}/proof` with the outcome (delivered, failed attempt or
  refused), photo and signature files, who received it and where; it is kept as a `delivery_proof`
  record and moves the shipment through the tracking path. With the new setting
  `fulfilment.delivery.otp` on, a six-digit code is texted to the order's new `delivery_phone` (else
  its account's phone), stored only as a hash (migration 0286), and a delivery needs it; five wrong
  codes lock it. An order's new `cod_amount` (fulfilment pack changeset 0006) is recorded as one
  cash payment when the delivery is proved.
- Campaign members from a list (E1-T3): `POST /api/v1/marketing/campaigns/{id}/members/from-list`
  queues a job (`campaign_members_from_list`) that adds a marketing list's contacts or leads to a
  campaign as `targeted` members through the record API, skipping existing members and, for an
  email, social, advertising or content campaign, people without a current consent for the given
  purpose. `GET /api/v1/marketing/campaigns/{id}/members/summary` counts members by status.
- Change data capture documentation (L7-T10): `docs/change-data-capture.md` covers change-stream
  subscriptions, reading events, erasure and schema events, the export-to-stream handover,
  `410 resync_needed`, consumer expiry and health, and links the delta-token and timeline pages.
- Documentation per publish (AD6-T2): each publish that records a metadata version enqueues a job
  (`metadata_publish_docs`) that writes the version's documentation in English and Arabic (entities and
  fields, flows, rules, changes since the previous version) to `metadata_version_doc` (migration 0285);
  `GET /api/v1/admin/metadata/versions/{version}/docs?lang=` reads it.
- Query builder screen (A14-T3): `/xrm/admin/queries/builder` builds a QuerySpec by clicking (columns,
  related columns by path, conditions, grouping with date buckets and summaries, sort) or from a sentence
  (`search.parse_filter`, shown as a proposal until applied), runs it through `query/run` and saves it as a
  stored query.
- Timeline pins, gaps, inline actions and live updates (B1-T2): `PUT`/`DELETE
  /api/v1/{entity}/{id}/timeline/pins/{kind}/{source_id}` pin an entry for everyone who opens the record
  (record update access, at most 50, migration 0284); timeline entries carry `pinned` and
  `pinned_only=true` lists only them through the same permissions. The timeline panel shows pinned
  entries on top, "no contact for N days" markers, inline note, call and task forms, Reply on a
  communication, and an "N new" button fed by the live channel.
- Help answers (B14-T2): the AI action `help.answer` answers how-to questions from the user and
  builder documentation built into the binary (ranked by section) and this deployment's configuration
  from the data catalogue, citing document sections and objects; no evidence means no model call.
- Agent catch-up tool (L7-T8): the AI action `changes.since` returns the records created, updated and
  deleted in one entity since a delta token, as the person sees the entity's list, up to 500 per call,
  with `next_token` and `has_more`.
- Metric builder (P9-T3): `POST /api/v1/metrics/{id}/builder` takes an entity, an aggregate (`count`,
  `sum`, `avg`, `median`, `min`, `max`), a measure, the date that places a record in the metric's period,
  filters and up to three dimensions, creates or republishes the metric's stored query (`value` over
  the current period) and points the metric at it. Sensitive attributes are refused.
- Delta tokens (L7-T4): `GET /api/v1/{entity}?delta_token=` and `query/execute`'s `delta_token` answer
  the records created, updated and deleted in the filtered list since the token, with `next_token`
  (`latest` gives a first token); the list's filters, record scope and field security apply. A token
  older than `change_feed.retention_days` answers the new error `410 resync_needed`. Without a token
  both answer as before.
- Data catalogue screens (L4-T6): the catalogue page gains All assets (search in English or Arabic
  with kind, domain and label facets, and each asset's page with only the panels that have data,
  a bilingual description editor saving drafts with `If-Match` and an Approve button) and Personal
  data (the personal data map); hidden fields offer Request access. Read-only and one column on a phone.
- Configuration explained (AD6-T1): the AI action `builder.explain` answers "how does case escalation
  work?" by searching the data catalogue for the question's words as the person, walking the found
  entities' and flows' lineage, and citing the flows, rules, queries and entities involved; it changes
  nothing, and an MCP agent hears only of admitted entities.
- Timeline summary and questions (B1-T3): AI actions `timeline.summarize` and `timeline.ask` read the
  record's timeline as the person (an MCP agent's without related records) and answer citing its
  events, checked like `knowledge.answer`; summaries are cached per event list. The record timeline
  panel shows the summary on open, and a citation scrolls to its event.
- Record timeline sources and provenance (B1-T1): `GET /api/v1/{entity}/{id}/timeline` adds approvals,
  flow runs and agent runs; every entry carries `actor`, `actor_kind` (person, agent, flow, system),
  `run_id` and `source_record`. The new setting `records.timeline_roll_in` rolls in related records
  (an account's contacts), and new filters `actor`, `channel`, `from`, `to`, `q` and `related` apply
  inside every source, so paging stays exact. Migration 0283 indexes the audit and approval sources
  by record.
- Data catalogue documentation (L4-T9): `docs/data-catalog.md` covers the asset index, visibility,
  the `/api/v1/catalog/*` routes, access requests, usage, agent tools and what is not built yet.
- Data catalogue agent tools (L4-T7): `catalog.search`, `catalog.describe_asset` and `catalog.ask` (a
  cited answer from the assets a search finds) read as the person; `catalog.draft_descriptions`
  proposes descriptions that stay drafts until a builder approves them, and an agent's call waits for
  a person's confirmation. They reach the catalogue through the new `CatalogTools` seam.
- Catalogue usage and the personal data map (L4-T5): the nightly usage rollup keeps each entity's
  readers by kind (stored queries and reports, flows, dashboards, rules; from the metadata
  references) and an `unused` flag (no write in 90 days, no search in 30, no reader), shown on the
  entity's catalogue page (migration 0282). `GET /api/v1/catalog/personal-data-map` lists every
  attribute labelled personal, financial or health the caller may see, with what reads it. There is
  no per-entity query-run log, so query frequency is the readers and search impressions.
- Data catalogue routes (L4-T4): `GET /api/v1/catalog/assets` (words, kind, domain, label; a
  `PaginatedResponse` plus `facets` by kind, domain and label over the visible assets the words
  match), `GET /api/v1/catalog/assets/{id}` (domain, label, terms, quality, profile, lineage, usage,
  certification and history; null where the feature is absent), `PATCH .../description` (If-Match;
  a draft) and `POST .../description/approve` (administrators), `POST .../access-requests` and
  `POST /api/v1/catalog/access-requests/{id}/decide` (the asset's owner: an administrator or its
  domain's steward or deputy; a grant goes through the role-grant path with step-up, the ceiling and
  the approval gate), and `GET /api/v1/catalog/export` (administrators, metadata only, behind the new
  setting `catalog.export_enabled`). Migration 0281. `attome_security::admin::grant_role_as` is now
  the one role-grant path the admin route also uses.
- Search page and search settings (A25-T11): `/xrm/search` groups results by entity with counts over
  every result, filters by the entity facet (owner and month counts beside it), asks in words with
  the parsed filter and a cited direct answer, explains each result's score for builders, keeps
  recent searches in the browser and saves a search with an alert; `/xrm/admin/search/settings` sets
  each attribute's mode and weight (saved with `If-Match`) and edits synonyms, stop words and pins
  beside the size, backlog and quality panels. English and Arabic, right to left.
- Search in words (A25-T7): `GET /api/v1/search?q=...&mode=ask` sends the words to the new read
  action `search.parse_filter`, which answers a QuerySpec `{entity, where}` (the `query/run` form;
  no SQL) over what the caller may read, checked against their metadata; the filter is returned in
  `ask.filter` and run as the caller (page 1 only). A declined parse runs the plain search with the
  reason. A question also gets `ask.answer` from `search.answer_records`: up to ten of the results,
  each read as the caller, answered with citations to them only, or `{answer: null, reason}`. Both
  go through the budget guard and MCP read admission; 503 where asking is unavailable.
- Org charts documented (D23-T14, `docs/org-chart.md`): what is off by default, the reports-to rule
  (the same account or another account in its group, no further), and the routes
  `GET /api/v1/sales/accounts/{id}/org-chart` (`group`, `expand`, `cursor`),
  `PUT /api/v1/sales/contacts/{id}/manager`, `POST /api/v1/sales/contacts/{id}/left`, the committee
  map, drafts and export, and `?field=` on `GET /api/v1/{entity}/{id}/ancestors` and `/descendants`.
- Mass operations (AA10-T3): `POST /api/v1/{entity}/mass/estimate` and `POST /api/v1/{entity}/mass`
  (update, delete, reassign or restore every record a filter selects; inline with each record's
  outcome up to `limits.heavy_op.inline_max_rows`, queued with `202` past it once
  `confirm_estimate_rows` is sent), `GET /api/v1/mass/{id}`, and `POST /api/v1/mass/{id}/pause`,
  `/resume`, `/cancel` and `/undo` (each with `If-Match`; only the starter or an administrator).
  The entity name `mass` is now reserved. See `docs/mass-operations.md`.
- Background mass operations run (AA10-T4): a chain of `HeavyOpChunk` jobs, 500 records each in id
  order, each planned (ids, row versions, values replaced) before it changes anything, applied at
  the planned versions so a concurrent edit is kept and counted as a conflict, and finished in one
  short transaction that queues the next chunk; a retried chunk reuses its plan.
- Large mass operations are undone in the background (AA10-T5): status `undoing`, then a chain of
  `HeavyOpUndoChunk` jobs from the last chunk down, each record written back only while it is as
  the operation left it (migration 0280 adds the status). New setting
  `limits.heavy_op.undo_retention_days` (30); a daily job clears older undo values, after which undo
  is refused.
- Mass operations tell their starter once when they end (AA10-T9): one in-app notification with the
  counts and a link (`heavy_operation.notified_at`, migration 0280), written after the last chunk.
  Settings `limits.heavy_op.measured_rps.{update,delete,reassign,restore}` keep each kind's measured
  speed (a moving average), which the estimate uses.
- Competitor tracking documentation (D25-T11): `docs/competitors.md` covers the records, each part's
  switch and what is off by default (win/loss reviews need a stage threshold per pipeline;
  competitor news is not built), and the routes `POST /api/v1/sales/competitor-mentions/{id}/confirm`
  and `/reject`, `GET /api/v1/sales/opportunities/{id}/battlecards`,
  `GET /api/v1/sales/competitors/{id}/card`, `GET /api/v1/sales/competitors/{id}/head-to-head` and
  `POST /api/v1/sales/win-loss-reviews/{id}/buyer-feedback`.
- Search facets (A25-T9): `GET /api/v1/search?...&facets=true` adds `facets` to the answer, the
  results counted by entity, owner and month changed over every result the caller may see (not
  only the page), the 20 most common of each.
- Search explanations (A25-T4): `GET /api/v1/search?...&explain=true` gives administrators and
  holders of `metadata.read` each result's `explain`: the legs that matched with their values, the
  fused score, what the entity boost and personal ranking added, whether a pin placed it, and the
  synonyms used. Others get none; nothing is computed unless asked.
- Z10 (approvals): plan steps with conditions, parallel groups, step-up, signatures, reminders and
  business hours; versioned policies; approver resolvers by prefix; `POST /api/v1/approvals/{id}/recall`
  and `/resubmit`, `/api/v1/approvals/bulk-decide`, `/api/v1/approvals/email-link` (`/decide`),
  `/api/v1/approvals/{id}/recommendations` and `/api/v1/approvals/out-of-office`.
- E13: page search settings, structured data, sitemaps, robots, hreflang, SEO audit, topics, search console and IndexNow (content module).
- Secrets runbook (Z1-T16): `docs/secrets.md` now covers key rings (`ring:`), the rotation steps
  (`attome secrets rotate`, restart, `rewrap`), the inventory and the production rule against a
  secret typed into the file.
- Search administration (A25-T9): `GET`/`PUT /api/v1/admin/search/entities/{entity}` (entity
  switches, boost and attribute modes and weights, `If-Match`), list, add and remove synonyms, stop
  words and pins (`/api/v1/admin/search/synonyms`, `/stopwords`, `/pins`), and the index size
  (`/api/v1/admin/search/size`). Each change is audited and takes effect at once on its node.
- Search quality (A25-T8): `GET /api/v1/admin/search/quality?days=30` answers the zero-result and
  refinement rates (a second search by the same person within 30 s) overall and per entity, from
  the impression log; a DB test confirms a saved-search alert tells its owner once per new match.
- Accessibility checks at publish (B22-T2): validating or publishing a form or a page lists
  findings with their fixes in `warnings` (a section, tab or related list without a label, a page
  title or component name missing in English or Arabic, a field shown twice, an empty section,
  text colours below 4.5:1). They never block the publish.
- Warehouse load scripts (P13-T2): `GET /api/v1/admin/integrations/warehouse/{entity}/load-script`
  writes a Snowflake or BigQuery script that stages the export's new Parquet files and merges them
  by `id` (tombstones delete, older changes are ignored), to schedule on the warehouse side.
- Parquet archive tier (L11-T1): `attome_compliance::archive_tier` writes the archived, deleted
  records of one entity and month to one Parquet file (each row's exact JSON), indexes them
  (migration 0279: `archive_tier_file`, `archive_tier_record`), clears the live rows and restores
  any one record exactly, attachments included.
- Cloud secret stores at start (Z1-T12): with `ATTOME_SECRET_SOURCE=aws` or `azure`, the secrets
  under `ATTOME_SECRET_SOURCE_PREFIX` in AWS Secrets Manager or Azure Key Vault answer `${NAME}`
  placeholders ahead of the environment, read once by `serve`, `worker`, `migrate` and `preflight`
  (10 s limit, no refresh). Unset, nothing changes. See `docs/secrets.md`.
- Buyer feedback after a close (D25-T7): `POST /api/v1/sales/win-loss-reviews/{id}/buyer-feedback`
  sends the published survey `win_loss_buyer` to the readable contacts who consented to surveys
  (others are listed with the reason), or creates an interview task regarding the review. The
  first answer links itself from `win_loss_review.buyer_feedback_ref`.
- Heavy-operation size check (AA10-T2): `attome_records::heavy_op::size_check` counts the rows of
  a filtered update or delete the caller may change (the query engine's filter, the caller's
  record scope for that change), stopping one past `limits.heavy_op.inline_max_rows` (500), and
  answers inline or background with an estimated count and duration.
- Themes travel in changesets (B13-T7): three new operations, `upsert_theme` (a scope's tokens and
  its assets by storage key and SHA-256, never the bytes), `publish_theme` and `retire_theme`,
  targeted by `theme_scope` (`deployment` or `<kind>:<ref>`). Saving, editing, publishing, rolling
  back a theme and uploading an asset record them; applying refuses an asset whose object is not
  in the target's file store (`theme_asset_missing`).
- Approval request responses now carry `policy_version` and `parent_request_id` (Z10-T14), and the
  approval engine has end-to-end HTTP tests: a policy with a skipped step and a two-branch group,
  a policy edited while a request waits, and recall then resubmit.
- Approval reminders and escalation (Z10-T8): a plan step with `reminder_minutes` is reminded once
  (its approvers get a high-priority notification), and with `escalate_to` the first person that
  token names is recorded as `escalated_to`, may then decide the step, and is notified; the
  escalation writes a Security audit event. A `business_hours` step counts its reminder and SLA
  minutes in the deployment's default calendar; with no calendar the step waits (logged, counted
  in `approval_calendar_unresolved_total`) and is never timed on the wall clock.
- SEO end-to-end tests (E13-T13): with every SEO flag off a publish does no SEO work, a moved page
  answers at its old path, and the SEO tables hold no personal data. The manual Arabic link-preview
  check is `docs/content/seo-arabic-preview-check.md`; `content.seo_arabic_paths` stays off until it passes.
- Catalogue access for non-administrators (L4-T3): `GET /api/v1/catalog/assets[/{id}]` need the
  new `metadata.read` privilege instead of administrator, list only entities the caller may read,
  and never name an attribute the caller may not read (in its fields or its lineage). The setting
  `catalog.show_hidden_existence` (off) lists such an attribute by name only, marked `hidden`.
- Warehouse export (P13-T1): with `integration.warehouse_entities` set, record changes are
  exported every five minutes from the change feed to Parquet files per entity and hour of change
  (`warehouse/{entity}/...`), deletes as tombstones, a schema version per file, and a manifest
  (table `warehouse_export_file`, migration 0278, and `warehouse/{entity}/manifest.json`).
- Search ranking controls (A25-T3): every full search now applies the administrator's synonyms
  (`search_synonym`, as extra lexical alternatives), stop words (`search_stopword`, dropped unless
  they are the whole query), entity boosts (`search_entity_setting.boost`) and pins (`search_pin`,
  placed only when the caller may read the record), plus optional personal ranking for records the
  person owns, opened from a search in the last 30 days, or a team of theirs owns
  (`search.personal_weights`, all 0 by default). The ranker id on impressions is now `rrf/v2`.
- Import wizard on the server job (A23-T13): the CSV import screen now sends the file to
  `/api/v1/{entity}/imports` (the browser reads only 50 rows, for an instant preview and name
  matching), shows the dry run's counts and preview, lets the mapping agent suggest each column's
  field with a confidence badge, applies with live status, waits for approval when the policy asks,
  links the error file and offers Undo; it lists the entity's recent imports. English and Arabic
  text; Arabic cells read right to left. New `PATCH /api/v1/{entity}/imports/{id}` changes a job's
  mapping and options until it starts applying. The entity list gains Export Parquet and a "Headers
  in my language" option. The browser-side chunked import runner (`csv-import-runner.ts`) is
  removed: every import is a server job.
- Exports at scale (A23-T10): `POST /api/v1/{entity}/export` takes `format: "parquet"` (row groups of
  50,000, Snappy; parquet/arrow 59 with default features off, so no C toolchain), `split_rows` (a new
  part each time one fills; 1,000,000 by default) and `labels` (CSV and XLSX headers in the
  requester's language from the attribute labels). Every export's file now starts with `id` and
  `row_version`, and the status lists every part with its own link (`parts`). Migration 0277.
- Agent import tools (A23-T11): `import.propose_mapping` (a model maps a staged import's columns to
  fields with a confidence each; sensitive fields' samples are never sent, unknown fields are
  dropped), `import.start` (consequential; the rows must fit the agent session's remaining daily
  writes, and the job records the session), `import.status` and `import.error_rows`.
  `ai_agent_policy.allowed_action_ids` again offers exactly the registered actions (it lacked
  fourteen: the approvals, calendar, expression and ops tools).
- Import error file (A23-T9): `GET /api/v1/{entity}/imports/{id}/errors` streams the invalid rows as
  CSV (UTF-8 with a byte order mark): `attome_row`, the file's columns in their original order (now
  kept in `counts.columns` at staging), `error` in the reader's language (`Accept-Language` `ar` or
  `en`, else the deployment's; a `ui_text` label of `import.error.<code>` overrides the built-in
  English and Arabic text) and an empty `fix`. Re-upload it with `options.source_job_id`.
- Import routes (A23-T8): `POST /api/v1/{entity}/imports` (multipart: `file` + JSON `options`; the
  same file answers its existing job with 200), `GET /api/v1/{entity}/imports[/{id}]`,
  `POST .../imports/{id}/dry-run|apply|undo|cancel` (202), `GET .../imports/{id}/preview`
  (sensitive attributes masked) and `GET`/`PUT /api/v1/admin/imports/policy/{entity}` (`If-Match`).
  An apply over the policy's `approval_over_rows`, or mapping a sensitive attribute, opens a
  `records.import_apply` approval request and waits in `awaiting_approval`. Uploads are held to
  `http.max_body_bytes`. axum's `multipart` feature is on (adds `multer`).
- Import jobs and recurring imports (A23-T7): stage, validate, apply and undo run as registered
  jobs (`import_stage`, `import_validate`, `import_apply`, `import_undo`, dedup key
  `attome-records/import:{job_id}:{phase}`), each queuing the next; a dry run stops after validation
  and a job over `import_policy.approval_over_rows` waits in `awaiting_approval`. An apply due inside
  the entity's `import_policy.quiet_hours` re-queues itself for the window's end. A job whose
  `counts.schedule` holds `{cron, time_zone?, source: {kind: storage|https, location}}` is a
  template: the minute tick `import_schedule_tick` fetches the file when due (https through the
  SSRF-guarded client) and starts a new job with the saved mapping; an unchanged file starts none.
- Import apply and undo (A23-T5, A23-T6): `attome_records::import_apply::apply` writes a validated
  import's rows 500 per transaction through the bulk worker's per-item create and update (record
  rules, field security, row versions, creator share, file mirror, audit), each row with its
  `import_row` and stage status in the same commit, so a stopped run resumes and applies every row
  once. Updates write only the mapped columns and refuse a record changed since the dry run. With
  `triggers_on` off the writes are quiet (no flow starts; the change feed still has them). An
  all-or-nothing job refuses to start with invalid rows and undoes itself when a row fails.
  `attome_records::import_undo::undo` soft-deletes created records and restores updated ones that
  are unchanged since, and lists the rest in `counts.undo`.
- Import validation, the dry run (A23-T4): `attome_records::import_validate::validate` maps a staged
  import's rows (rename, skip, split, constant), converts each cell to its field's type and runs the
  generic create validator, resolves lookups by id, name, code or external key with one query per
  lookup field per 2,000-row batch, matches existing records by the job's `match_columns`, runs the
  duplicate check and flags a key repeated inside the file. Row errors are
  `{field, code, message_key}`; the job gets `{create, update, skip, invalid, duplicates}` and
  becomes `validated`. No entity row is written.
- Saved-query sharing and parameter defaults (A14-T2): a saved query's parameters take an optional
  `default` of their type, used when a run leaves them out. `PUT /api/v1/admin/query-shares/{id}`
  shares a stored query with roles and teams to `read` (run it by id through `query/run` without
  its `required_privilege`) or `edit` (also `PATCH /api/v1/admin/queries/{id}/spec`, which changes
  the QuerySpec and parameters only). `GET /api/v1/queries/shared` lists what is shared with the
  caller. A spec still runs with the caller's own record and field security. Migration 0275.
- Switching a module off stops its background work (Y4-T2): a module's schedules (87 of them,
  mapped by schedule) do not tick while Module Management has it off, alongside its routes
  (`403 feature_hidden`), agent tools and menu items; turning it back on resumes them within a
  minute, without a restart.
- Module manifests (Y4-T1): every engine declares its version, the platform versions it runs on
  and the modules it needs on. Boot refuses a module configuration where a module that is on needs
  one that is off (today: Service and GRC need Project, which their entities look up), naming
  both; Module Management (`PUT /api/v1/admin/license/modules`) refuses to save such a
  configuration with `422`.
- HTTP/3 (Z5-T8): a server built with `--features http3` and run with `app.tls.http3 = true`
  also serves HTTP/3 over QUIC on its HTTPS port (UDP), through the same routes and middleware,
  and advertises it with `Alt-Svc: h3=":<port>"; ma=86400`. The switch without the feature
  fails at boot; the default build carries no QUIC code.
- Automatic certificates (Z5-T7): with `app.tls.enabled` and `app.tls.acme.enabled` (off by
  default) the server obtains and renews its own certificate over ACME (TLS-ALPN-01 on its HTTPS
  port; Let's Encrypt production unless `directory_url` says otherwise) for `domains`, keeping the
  account and certificate in `cache_dir` so a restart does not order again. Every certificate's
  expiry, file or ACME, is logged at boot and on renewal and exported as
  `tls_certificate_expiry_seconds`.
- Inherited listening socket (AB7-T3): `attome serve` takes its listening socket from the process
  that started it when `ATTOME_LISTEN_FD` (Unix, a file descriptor) or
  `ATTOME_LISTEN_PROTOCOL_INFO` (Windows, the base64 `WSAPROTOCOL_INFOW` from
  `WSADuplicateSocketW`, or `-` to read it from stdin) is set, so a supervisor can hand the same
  socket to the next version; otherwise it binds as before.
- Account plan whitespace (D27-T2): an account plan's Whitespace tab shows its products down and the
  account's departments across, each cell the product's standing there (owned, in progress,
  opportunity, not a fit, competitor), changed in place, with the open opportunity value; English
  and Arabic.
- Background geocoding (B15-T1): with `geocode.base_url` set (a self-hosted Nominatim or a service
  answering its search shape) and `geocode.targets` naming an entity's address attributes and its
  geolocation attribute, a changed address gets its point within minutes, written through the
  ordinary update as the record's owner. Answers are cached by normalised address (migration 0327).
- Second-factor policy screens (Q5-T10): the role form's Sign-in tab edits single sign-on, the
  second-factor mode, allowed factors (codes sent by email or message cannot be chosen for a role
  that grants administration), grace days, remember-browser days and phishing-resistant only, through
  `PUT /api/v1/admin/security/roles/{id}/auth-policy`, which now takes every field (each optional;
  breaking: its body and response are `RoleAuthPolicyBody`/`RoleAuthPolicy`, and `sso_only` is no
  longer required) and gains a `GET`. Security > MFA Coverage shows who has which factor. At sign-in
  the challenge says when the grace period ends (`grace_until`, offered as "Later (N days left)") and
  whether the browser may be remembered (`remember_device`); codes typed in Arabic-Indic digits are
  accepted.
- Risky sign-ins ask again (Q5-T6): a password sign-in from a browser family or country not seen
  for that person in 90 days, or after three wrong passwords in a row, asks for the second factor
  even on a remembered browser. The country comes from the offline database `auth.geoip_database`
  names; without one only the device and failures count. Migration 0326 keeps what was seen (never
  the address).
- App layers in order, and clashes (Y11-T11): an app's (a pack's `product` changesets) first apply
  gives it the next place in the layer order, listed by `GET /api/v1/admin/metadata/app-layers`, and
  the properties it sets are recorded under its name. Planning an app's changeset lists in
  `clashes` the properties another installed app already set on the entities and fields it touches,
  and blocks it (`app_clash`) unless the plan request sets `accept_clashes`.
- Sign-in provider screens (Q1-T14): Security > Sign-in Providers lists the OIDC providers (those
  from `config.json` marked and read-only) and edits one added on screen: a preset picker, a test
  sign-in, its email domains with the TXT record to publish and a verify button, its group mappings
  and its failure health, in English and Arabic. With providers configured, the sign-in page asks
  for the email first and sends a verified domain's people to their provider.
- Drilling a governed metric (P7-T2): a scorecard or trendline showing one metric built from its
  parts (`POST /api/v1/metrics/{id}/builder`) now drills: the records route lists the records the
  metric's definition counts in its current period, as the viewer, and `metric_parity` gives the
  period's snapshot value beside the listed total; the drawer says when they differ. Other metrics
  stay explain-only. The builder keeps its spec (migration 0325).
- On-call calendar (H7-T2): `GET /api/v1/service/oncall/schedules/{id}/calendar?from&to` answers who
  is on call on a schedule over up to 62 days, stretch by stretch, from the rotation or an override,
  and the Service > On-call screen (`service/oncall`) shows it a week at a time in English and Arabic,
  with links to the schedule's layers and overrides.
- Reference code mappings (L1-T8): `POST /api/v1/admin/data/code-maps` maps a source system's code
  in one of its code lists to the value stored here, always as a new version; earlier versions are
  kept and `GET /api/v1/admin/data/code-maps` lists the mappings in effect, or with `history=true`
  every version. A data mapping field with `code_map: {source_system, code_list}` stores the newest
  version in effect for each imported code; a code with no mapping rejects its record. Migration 0324.
- Zero-downtime restart (AB7-T4): `attome supervise --token-file <path>` holds the listening socket
  and runs `attome serve` on it; `POST /restart` on its loopback control address, with the token in
  `X-Supervisor-Token`, starts the new server, waits for it to report ready and only then drains
  the old one, so no request is refused. A new server that is not ready in two minutes is stopped
  and the old one keeps serving. See `docs/edge.md`.
- Saved queries with typed parameters (S4-T9): a stored query may hold a `query_spec` and
  `parameters` (`[{name, type, required}]`, types text, number, date, uuid, bool), checked on
  save (every `param` condition declared) and versioned with the query. `POST /api/v1/query/run`
  with `query_id` and `params` runs it by id with values only (each checked against its type,
  `422` otherwise), gated by the query's `required_privilege` as `query/execute` is; a spec-only
  query needs no SQL and `query/execute` refuses it. Migration 0271.
- Expression checks for editors and agents (Z11-T12): `POST /api/v1/admin/expressions/validate`
  checks a rule-language expression against an entity and returns its result type, or each error
  with its code and byte span, whether it runs in the database, and for a sample record the
  caller can read its value and evaluation trace; nothing is written. `GET
  /api/v1/admin/expressions/spec?version=` lists the 50 built-in functions with parameters, result
  type, English and Arabic descriptions and an example, plus grammar notes. Agents get the same as
  the read-only tools `expression.validate` and `expression.spec`.

### Security
- A building agent may edit only the customer's own metadata items: a `model.<kind>.edit` on an item
  the platform or an app owns, run by the agent itself (an administrator's autonomy level can allow
  that), is refused with 403 and logged (Y11-T14). A proposal a person confirms is that person's edit.
- Administration is delegated by area (Q12-T2): 732 administration routes take their area privilege
  (`admin.users`, `admin.roles`, `admin.security`, `admin.data_model`, `admin.automation`, `admin.ai`,
  `admin.integrations`, `admin.communication`, `admin.reports`, `admin.compliance`, `admin.audit`,
  `admin.deployment`) instead of `system.admin`; bundles, changesets, break-glass and stored-query
  authoring stay `system.admin`. An area-only administrator cannot act on someone holding
  `system.admin`, give an S2S client `can_act_as_user` or bind it to such a person, point an inbound
  hook or a published flow at one, or switch a `security.*` feature flag without the Security area.
- Menus, forms and lists follow the API's own decision (Q10-T11): a menu item shows only when the
  page behind it admits the caller (an entity's `read`, an admin page's area), and
  `GET /api/v1/schema/{entity}` now admits anyone who may read the entity (it was administrators
  only), leaves out fields read-gated for the caller, and carries `allowed_actions`, from which the
  list and form show their Create, Bulk edit, Delete, Export and Save buttons.
- Export, bulk changes, owner reassignment and sharing need their own level (Q10-T13): the operation
  levels a role sets were stored but not enforced; each is now refused without a level other than
  None, and an export reaches only the records its export level reaches.
- Phishing-resistant step-up (Q5-T7): with `auth.step_up_phishing_resistant` on (default off),
  creating an API key or granting or taking a user's role from a session needs a fresh passkey
  step-up; a TOTP, recovery-code, password or federated elevation no longer counts for them, and
  an account with no passkey is told `passkey_enrollment_required`. API-key and S2S callers are
  not affected. `attome-auth` gains the `role_change` operation, the `passkey` factor (`hwk` in
  `amr`) and the passkey step-up start and completion; the routes come with passkey sign-in (Q6).
- OWASP ASVS 4.0.3 level 2 map (Q21-T5): `docs/security/asvs-l2.md` gives all 259 level 2
  requirements a status (113 proved by named tests, 41 gaps with their owner feature, 91 process,
  14 not applicable), generated by `scripts/security/asvs-l2.py`; `crates/apps/attome/tests/asvs.rs`
  proves the cookie, CSRF, CORS, header, caching and content-type requirements through the whole
  server.
- Passkey building block (Z4-T6): `attome-auth`'s `webauthn` module registers and verifies passkeys
  (WebAuthn, pure-Rust `webauthn_rp`, no OpenSSL): Ed25519, ES256, ES384 and RS256 keys. Ceremony
  state is stored, so any node finishes a ceremony another started; a challenge works once and lives
  300 seconds, and an assertion whose counter did not move past the stored one is refused as a cloned
  authenticator. No route yet; passkey sign-in (Q6) and the passkey second factor (Q5) call it.
  Migration 0270 adds `webauthn_credential` and `webauthn_challenge`.
- SSO-only sign-in (Q1-T7): a user whose email domain is a verified SSO-only domain, or who holds an
  SSO-only role (`PUT /api/v1/admin/security/roles/{id}/auth-policy`), can no longer sign in with a
  password; the refusal reads like a wrong password and is audited. Break-glass accounts
  (`POST`/`DELETE /api/v1/admin/security/break-glass-accounts`) keep their password, need a
  confirmed authenticator, are counted (`auth_break_glass_sign_in_total`) and audited on every use,
  and the last one cannot be removed while an SSO-only rule is in force.
- Files encrypted at rest by the server (Z6-T4): with `storage.encryption_key` set, every file on
  local disk (and on S3, Azure or GCS with `storage.encrypt_client_side`) is sealed with its own
  AES-256-GCM data key in 1 MiB chunks, the data key wrapped by that ring and kept in the file's header.
  Reads, ranges and multipart uploads stay streaming; files written before it was turned on read back
  unchanged; a rotation keeps old files readable while their key stays in the ring.
- Per-key API quotas (S10-T1): an administrator sets an API key's own requests-per-minute budget
  (`PUT /api/v1/admin/api-keys/{id}/quota`, a configuration audit event; `null` clears it), and the
  rate limiter refuses the key's request past it with `429` (`RateLimit-Policy: api_key_quota`) on any
  route, on top of the per-category limits. `GET /api/v1/admin/api-keys` lists every key with its
  owner, quota and requests over a window; the new API usage screen (`/xrm/admin/api-usage`) shows
  both and the most requested routes. Migration 0243 adds `api_key.requests_per_minute`.
- Signed gate reports (AC4-T9): `attome-release tag` signs each operating system's gate report with
  the release key (`COSIGN_KEY`, refused when it lies inside the working tree) into `gate-<os>.json.sig`
  and verifies it against `deploy/cosign.pub`, offline; a missing key or a failed signature refuses
  the tag. `docs/release-signing.md` says how the key pair is made and kept.
- HTTPS without a proxy (Z5-T6): with `app.tls.enabled` the server terminates TLS itself (HTTP/2 and
  HTTP/1.1 by ALPN; `app.tls.min_version = "1.3"` refuses TLS 1.2) from `app.tls.cert_path` and
  `key_path`, reloading the files every 12 hours and on SIGHUP. Boot names the file that is missing
  or unreadable. Behind nginx, leave it off.
- OAuth 2.0 client credentials for server-to-server clients (S11-T1): `POST /api/v1/oauth/token`
  issues a ten-minute access token for the client's service user, typed `s2s_access` so no session
  validator accepts it. Clients authenticate with private_key_jwt (RS256, ES256 or EdDSA; each
  assertion's `jti` is accepted once) or client_secret_basic; every issued token writes a
  `s2s_token_issued` credential event. A bearer request gets the signed path's checks (status, idle
  limit, IP allow-list, rate, concurrency and payload limits, entity ceiling) and cannot act as a
  user. The admin client API gains `oauth_public_key_pem` and `oauth_scopes` (migration 0205).
- Content-Security-Policy nonces and reports (Q21-T2): each web app page is served with a fresh
  128-bit nonce, on Angular's `ngCspNonce` and the page's scripts, and its `script-src` names it;
  every page policy adds `object-src 'none'` and reports violations to the new public, rate-limited
  `POST /api/v1/security/csp-report` (counted as `csp_violations_total{directive}`, nothing
  stored). `style-src` still allows inline styles while Angular needs them.
- Keyset cursors are signed (Z14-T5). **Breaking:** every `next_cursor` a list returns is now an opaque
  signed value; send it back verbatim. A cursor the deployment did not issue, a tampered one or a bare
  row id (what the entity list, AI evidence and others sent before) is `400 invalid_cursor`; start
  again from the first page. The key derives from `auth.jwt_secret`, so all nodes agree and a key
  rotation keeps lists paging.
- Trial mode and earned autonomy (AH6, AH8-T8, AH8-T9): an agent definition in `testing` runs on
  real triggers but records its writes instead of making them; an hourly job compares each with what
  a person did, `GET /api/v1/admin/ai/agents/{agent}/trial-report` shows the agreement and
  `POST .../go-live` sets the agent active above a threshold (Trial tab on the agent form). Strong
  trial agreement proposes raising an action's autonomy level one step
  (`/api/v1/admin/ai/autonomy/proposals/{id}/accept|reject`), and each person gets a daily summary of
  what their agents ran automatically. Migrations 0193 and 0194.
- Act on review (AH8-T13, V2-D702): a new autonomy level, `act_on_review`, stages an agent's action
  instead of running it; the person applies or discards an agent session's staged actions together
  (`POST /api/v1/ai/deferred-actions/apply|discard`), and they run in order, each re-checked. New
  outcome `awaiting_review`. Migration 0192.
- Agent autonomy levels (AH8, V2-D693): an administrator can now let an agent run an action on its
  own, per agent and per action (`/api/v1/admin/ai/agents/{agent}/autonomy`), including a
  consequential one, which until now always waited for a second person's approval. With no level set
  nothing changes. Limits (daily count, money cap, owned records only, hours) ask first when
  exceeded, untrusted text in the agent's context lowers the level by one, and every change is a
  security event. New: the undo window, which holds any action (`act_with_undo`, the invoke API's
  `undo_window_seconds`, or an agent's `_undo_window_seconds`) so it can be cancelled before it runs
  (`/api/v1/ai/deferred-actions`), and the `email.send` agent action. `ActionOutcome` gains
  `scheduled`. Migration 0190.
- Integration secrets stay sealed (Z1-T10): a decrypted credential is now an
  `attome_integration::credential::Credential` that only sets itself on a request (header, bearer,
  basic, HMAC signature) or is lent to one closure; it never prints and is zeroed on drop. The
  `Connector` trait, the webhook check, mail, SMS, voice, social, video, reputation, billing gateways,
  push and marketing posting take it sealed, and the helpers that returned a plaintext secret are
  private to the integration crate. Callers name a connection (`connection::Connection::resolve`)
  and authenticate through `apply_auth` without seeing the secret. New REST auth types:
  `api_key_header` (header named by `config.auth_header`), `bearer` and `client_certificate` (a PEM
  certificate and key as the TLS client identity). Push and the adapters now read the live key ring,
  so a rotated `integration.credential_encryption_key` applies without a restart.
- Every outbound HTTP call goes through one guarded client (Q21-T1, `attome_outbound::http`): private
  addresses are refused unless the call's purpose lists the host from configuration (a model server,
  an identity provider, the render sidecar, an Asterisk PBX, an SES endpoint, alert webhooks), cloud
  metadata addresses are refused always, and each redirect hop is checked. Vendor APIs (Twilio, SMS,
  push, Gmail, Microsoft Graph, Meta, Google, ZATCA) reach public addresses only. Server-initiated calls
  no longer use `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY`; a network that needs a proxy sets
  `deployment.outbound_proxy`, used for public hosts only. See `docs/security/outbound-calls.md`; the
  `outbound_client_guard` test fails when code builds an HTTP client another way.
- Legal holds block every delete (K1-T3): a record under an active hold (on it, or on its whole
  entity) now refuses an ordinary delete into the recycle bin with 409, not only a hard delete, on
  every path (single, bulk, agent, portal, merge); a held document also survives its file field
  changing. Documents gain a `document_type` (contract, invoice, identity, correspondence, policy,
  report, other), so a retention rule can target one type.
- Weekly rescan (K2-T2): every file promoted in the last 30 days is scanned again once a week with
  the scanner's current signatures (the `UploadRescanSweep` job, 200 files a run, migration 0127). A
  file now found infected moves under the quarantine prefix so nothing serves it, its upload is marked
  rejected with an audit event, and the uploader and administrators are told.
- Malware in an upload (K2-T1): when the virus scanner finds malware, the uploader (a staff user) is
  told their file was blocked and every administrator gets the file, record, field and signature;
  the file stays quarantined and is never served, as before. An unclear scanner answer keeps the
  file pending. `attome_notification::dispatch::alert_admins` now holds the administrator alert
  that `attome-ai` used.
- `attome secrets` (Z1-T9): `generate --env-file <path>` fills the secrets an install issues itself
  (encryption keys, peppers, role passwords) that are missing from an env file, never a provider's
  credential and never an existing value; `rotate <VAR>` turns a key-ring secret into
  `ring:<new>=…;<old>=…` after a `.bak` copy, so the old key stays readable; `rewrap <domain>`
  starts the rewrap through the API. No subcommand prints a secret.
- The `secrets.list` agent action (Z1-T13, administrators): each configured secret's name, the
  features that use it, whether it is set and its active key's age in days. Never a value or key id.
- Rejection counts (Z5-T11): every protective layer counts its refusals in
  `http_rejections_total{layer, reason}` with fixed reasons (`waf`, `flood`, `pre_auth_rate_limit`,
  `rate_limit` with `limit`/`temporary_ban`/`account_budget`, `body_limit`, `host_gate`, `csrf`,
  and `auth` with `no_credential`, `invalid_session`, `invalid_api_key`, `revoked_token`,
  `epoch_stale`, `ip_not_allowed`), and the new `HttpRejectionsSpike` alert fires when a layer
  refuses ten times its hourly average. `security_rejection_total` is unchanged.
- Flood protection (Z5-T5), right after the web firewall and before sign-in: at most
  `app.max_concurrent_requests` (default 1024) requests run at once on a node, past which a request
  is `503 overloaded`, and at most `app.max_concurrent_per_ip` (default 64) from one address, past
  which it is `429`; both with `Retry-After: 1`. Refusals count in
  `http_rejections_total{layer="flood"}`.
- A basic web firewall (Z5-T4) runs before body limits, rate limits and sign-in: more than 100
  headers, a header value or URI over 8 KiB, a `..` path segment (plain or percent-encoded), `%00`,
  a raw backslash, or a double-encoded dot, slash, backslash or NUL is `400 request_rejected` (new
  error code). A literal `%` or `..` inside a path value (alternate-key lookups) still passes.
  Refusals count in `http_rejections_total{layer="waf",reason}` and log the reason, never the URL;
  `/api/` requests with no `User-Agent` count in `http_waf_signal_total` and are not refused.
- A self-hosted proof-of-work challenge (Q20-T3): `portal.captcha.provider = "pow"` (the default
  on a sovereign deployment with no provider) needs no outside service. `GET /api/v1/auth/challenge`
  hands out a signed, two-minute challenge (`portal.captcha.pow_difficulty`, default 18 bits); an
  answer is accepted once. A challenged sign-in's `429` carries `Attome-Challenge`, and the sign-in
  page solves the challenge in a Web Worker and retries; portal sign-up accepts it too.
- Session and pending tokens can be signed with Ed25519 (Z4-T3): `auth.jwt_signing_keys` holds
  32-byte seeds (64 hex characters) by key id. With an active key, new tokens are EdDSA under it;
  HS256 tokens already issued keep verifying under `auth.jwt_secret` until they expire, and any
  other `alg` is refused. Empty (the default) keeps HS256. A malformed seed fails config load,
  naming the key id only.
- Sign-in slows down and resists password spraying (Q20-T2): after three failed sign-ins in a row
  an account's attempts wait 1, 2, 4, 8, 16 and then 30 seconds (never past the request timeout
  less five seconds) before the password is checked, and a success clears the streak. Ten
  different accounts failing from one address in ten minutes challenge that address for ten
  minutes: a sign-in from it needs `captcha_token` accepted by `portal.captcha`, or gets `429`
  when no provider is configured. Both triggers write a `FailedLogin` security event
  (`login.backoff_started`, `login.spray_detected`) naming only the hashed address.
- Stored third-party secrets are bound to their row (Q18-T2): integration credentials, AI
  provider keys, S2S client-key secrets and event webhook secrets are now sealed with envelope
  version 2, whose AES-GCM associated data is `table|column|row_id`, so a ciphertext copied to
  another row does not decrypt. Values written before this still open; the S2S rewrap job
  re-seals them bound.
- Stored idempotency responses can be sealed (S9-T3): with `idempotency.response_encryption_key`
  (a key ring), a durable record's response body is encrypted with AES-256-GCM, bound to the
  record's id, and its key id is kept in `idempotency_record.response_key_id` (migration 0119);
  a replay decrypts it. Without the key, bodies are stored as before.
- The audit chain is verified every week (Q16-T2): the `AuditChainVerify` job runs the same checks
  as `verify_audit_chain` for every organization, records each result in
  `audit_chain_verification` (migration 0117) and, on a failure, logs
  `audit.chain_verify_failed` and counts `audit_chain_verify_failures_total`.
- Every API response now says how it may be cached (AA7-T1): writes and every read of
  credentials, tokens, keys, sessions, secrets or exports answer `Cache-Control: no-store`; other
  API reads answer `private, no-cache` with `Vary: Authorization, Cookie`; a handler's own
  `Cache-Control` still wins.
- Cooked artefacts at hash-named URLs (AA7-T5): `GET /api/v1/cooked/{kind}` lists the published
  forms or option sets with each artefact's content hash and URL, and `GET
  /api/v1/cooked/{kind}/{hash}` serves the artefact as `private, max-age=31536000, immutable`
  (new cache class `private-immutable`), Brotli-encoded when accepted, so a browser downloads each
  once per version. Other kinds answer 404.
- Revoked session tokens stay revoked across a restart without Redis (Z4-T5): with
  `cache.backend = memory` the token denylist lives in Postgres (`auth_jti_denylist`, migration
  0114) instead of process memory, still failing closed on a database error; the auth token prune
  job deletes expired entries.
- Optional online breached-password check (Z4-T9): with `auth.breach_check_online`, registration
  and password reset also ask a k-anonymity range service (`auth.breach_range_url`, Have I Been
  Pwned's by default); only the first five hex characters of the password's SHA-1 leave the
  server, the answer is matched locally, and an unreachable service is logged and skipped (the
  offline list still applies). Off by default.
- Sign-in honours a role's concurrent-session limit (`role_auth_policy.max_sessions`, Q8-T6): at the
  limit it ends the person's least recently active sessions, or with `max_sessions_mode =
  refuse_new` refuses with `409 conflict` (`session_limit_reached`) and audits the refusal. Agent
  sessions never count; the strictest of the person's roles applies.
- ammonia 4.2.4 (RUSTSEC-2026-0373, CSS `url()` matched case-sensitively) and zip 9.0.5 through
  rust_xlsxwriter 0.100 (RUSTSEC-2026-0367, -0368, -0369, extraction permissions and symlinks).
- An erasure answers with a certificate: what was erased, when, by whom, its SHA-256 digest and
  the audit key's signature when one is configured. Legal holds still refuse the erasure.
- Data profiles keep only the shapes (`999-AAA`) of a personal, special-category or masked
  attribute's sample, minimum and maximum values, never the values.
- Workflow nodes no longer act as an administrator: a flow runs as its starter (an entity- or
  schedule-triggered run as the version's publisher), or as its own service account with
  `settings.run_as: "flow_identity"` + `run_as_user_id`; record writes need the entity privilege.
- A new password found in an offline breached-password set is refused (a small list ships;
  `auth.breach_list_file` loads the full Have I Been Pwned SHA-1 download, checked locally), and
  a password reset may not reuse the current password or any of the last five (migration `0040`).
- rustls 0.23.46 (RUSTSEC-2026-0346 to 0349).
- A password reset with an already used token answers `409` whatever password it carries.
- Removing a role from a user, or resetting their MFA, now ends the user's sessions everywhere at once
  (refresh tokens revoked and the auth epoch bumped in the same transaction), like disabling them.
- A caller (a user, or an address when anonymous) that trips a rate limit in five separate windows
  within an hour is refused outright for 15 minutes (`429` with `Retry-After`). Rate-limited
  responses also carry the IETF `RateLimit-Policy` and `RateLimit` headers.
- A JSON request body nested deeper than 64 levels, or with an array of more than 10,000 items, is
  refused with `413 payload_too_large` before authentication or any handler reads it.
- Pages carry `Permissions-Policy` (camera, microphone and location for this origin only) and
  `Cross-Origin-Opener-Policy: same-origin-allow-popups`; API responses deny every browser feature
  and carry `Cross-Origin-Resource-Policy: same-origin`, except the two that other sites embed (the
  tracking script and the email open pixel), which carry `cross-origin`.

### Added
- Recovery drills (AB4-T3, T6, T7, T9, T10, T11, T12): `attome drill keygen|verify|readiness` makes the
  drill signing key, checks a signed `attome-evidence/v1` report offline and runs the preflight checks
  plus the drill's own. `POST /api/v1/ops/drills/evidence` stores a signed report once (migration
  0266, not deletable for 400 days, its SHA-256 audited); `GET /api/v1/ops/drills`,
  `/drills/{id}`, `/drills/freshness` (fresh, stale, failed, never; a daily notice to `ops.read`),
  `/drills/due` and `/drill-schedules` (migration 0267; the monthly restore drill is proposed, off)
  and `GET /api/v1/ops/drills/auditor-pack` (a zip of the period's evidence, keys and a bilingual
  guide). The `/xrm/ops/drills` page shows it all; agents read freshness and evidence only.
- Recovery targets and the live recovery point (AB3-T1, T2, T8, T10, T11): RPO/RTO per profile
  (`ops.profile`) and scenario with whether a fresh drill proved it (migration 0268,
  `GET`/`PATCH /api/v1/ops/recovery-targets`), the live recovery point from WAL archiving, the replica
  and the newest backup every minute (`GET /api/v1/ops/rpo`, gauge `ops_live_rpo_seconds`, a notice
  when one goes over), a generated bilingual disaster runbook (`GET /api/v1/ops/dr-runbook`,
  `ops.dr_contacts`), disaster lists (`GET /api/v1/ops/disasters`, `/disasters/{id}/actions`) and the
  `/xrm/ops/recovery` page.
- Database cluster and planned switchover (AB2-T7, T8, T11, T12): `GET /api/v1/ops/cluster` and
  `/ops/failovers`; `POST /api/v1/ops/cluster/switchover` only creates an approval a second person in
  the Operations role decides, after which the server asks Patroni once; the `/xrm/ops/cluster` page,
  and agent tools that read the cluster and propose (never perform) a switchover.
- Email campaigns (E3-T1): `POST /api/v1/marketing/lists/{id}/email/send` sends a designed email to a
  list's consenting people on the bulk stream, at most three marketing messages per person per week,
  with one-click unsubscribe (`List-Unsubscribe`, RFC 8058; `/api/v1/marketing/unsubscribe/{token}`).
  Migration 0269.
- Sending-domain checks (Z8-T4): `GET /api/v1/admin/email/domains/{domain}/check` reads a domain's
  SPF, DKIM and DMARC records from DNS and says what to publish; with `email.domain_check.domains`
  set, a daily check raises `SendingDomainBroken` when one breaks.
- Record templates on New (B8-T3): `GET /api/v1/record-templates?entity=` lists the templates a
  person may use; the entity list offers "New from template" with the template's questions, and an
  administrator can save a record as a draft template from its form.
- Search by phone, email and identifier (A25-T2): an attribute named as a phone, mobile, email,
  national id, identity number, code or reference is indexed as an exact key too (a phone in its
  international form, an email lowercased), and a query that is a phone number written locally
  also looks up its international form, so `0501234567` finds `+966501234567`. The new setting
  `core.default_country` (`SA` by default) places local numbers; an attribute's search setting
  (`key`, `text`, `off`) overrides the default.
- Carrier booking (F6-T9): `POST /api/v1/fulfilment/shipments/{id}/book` books a packed shipment
  with Aramex (an integration system whose config names `"carrier": "aramex"`, its account fields
  and the ship-from party; the password is its credential) and stores the waybill as the tracking
  number; `POST .../track` reads the latest update and moves the shipment's status.
- Stored hierarchy paths (A17-T1): a lookup from an entity to itself saved with `"hierarchy": true`
  in its options gets a `hier_path` column (the ancestors' ids and its own, joined by `/`) with a
  prefix index, kept right by database triggers on every write and move and filled once for
  existing rows. `GET /api/v1/{entity}/{id}/descendants` then reads the subtree by prefix.
  `hier_path` is reserved as an attribute name.
- OpenAPI overlay (S2-T16): `GET`/`PUT /api/v1/admin/openapi/overlay` store an OpenAPI Overlay 1.0
  document whose actions set `summary`, `description` or `example` on `/api/v1/` paths and their
  operations; `GET /api/v1/openapi/deployment.json` applies it after filtering for the caller.
  Migration 0253 adds the one-row `openapi_overlay` table.
- Form layout (A12-T1): a `form` can now have tabs, section columns, related lists and embedded
  components, a kind (`main`, `quick_create`, `quick_view`, `card`) and targeting by role, record
  type and stage; forms saved before keep working. `GET /api/v1/model/entities/{entity}/default-form`
  returns the render plan of the form an entity has when none is published (administrators).
- Generated formula fields (Y2-T11): a formula saved with `"generated": true` in its options is a
  database `GENERATED ALWAYS AS (...) STORED` column, kept right by PostgreSQL whichever path
  writes the row. Only number and text fields of the entity, literals, `+ - *`, text joins and
  `coalesce` translate; anything else, or a later change to its expression or flag, is a 422.
- Conflicting business rules are refused (A11-T4, part): saving or validating an active rule that
  makes a field required while it or another active rule of the entity hides it, or that sets a field
  another active rule also sets, under conditions that can hold together, answers `rule_conflict`
  naming both rules. Rules applied from packs and bundles are not checked.
- Prediction model versions and drift (O1-T2): training records the holdout AUC and each feature's
  mean and spread; a retrain more than 0.02 AUC worse than the active version is recorded and the
  active version kept. A weekly job compares recent records with the stored profile and lists
  drifted features in the model's metrics.
- Revenue recognition patterns (F11-T5): point in time on delivery, ratable over service dates,
  milestone shares on completion, usage in its rated period, and percent complete as a catch-up
  (reversing when the cost estimate rises), each as amounts per fiscal period.
- Fulfilment exceptions (F6-T14): every 15 minutes a released, picking or packed order past its
  promised date opens a `late` exception, and an order left in one open status longer than
  `fulfilment.stuck_hours` (48) opens a `stuck` one, never two open of a kind per order, each with a
  suggested action. The fulfilment pack adds an Open fulfilment exceptions view.
- Picking and packing (F6-T8): `GET /api/v1/fulfilment/orders/{id}/pick-list` groups the goods still
  to ship by product, and `POST /api/v1/fulfilment/orders/{id}/packages` records the packages as a
  shipment with its lines and marks the order packed. The fulfilment pack adds Packing slip and
  Delivery note document templates, English and Arabic side by side.
- Dependency editor (A6-T4): `/model/dependencies` edits which dependent values each controlling
  value allows, as a grid or a tree, and before publishing counts the live records the draft would
  no longer allow (`GET /api/v1/admin/model/dependency/{id}/impact`).
- Forms follow allowed values (A6-T2): `allowed_values` business rules (and so A6-T1 dependencies)
  now reach the form, which offers only the allowed choices, fills a field that has exactly one, and
  clears a value the other fields no longer allow, with a note and Undo.
- Backorders (F6-T7): a fulfilment order's `ship_policy` decides whether short lines wait for the
  rest (`ship_complete`) or ship what is there and backorder the remainder (`ship_as_available`).
  `POST /api/v1/fulfilment/backorders/allocate` gives arrived stock of a product at a location to
  the waiting lines, highest priority and oldest order first, under one lock per product and location.
- Fulfilment agent tools (F6-T16): `fulfilment.status.read` (an order's fulfilment orders, lines and
  open holds), `fulfilment.hold.explain` (what each open hold means and who clears it) and
  `fulfilment.sourcing.propose` (the fewest-shipments plan from enabled locations and the stock seam).
  All three only read; no agent tool releases, cancels, clears a hold or changes a carrier.
- AsyncAPI document (Y7-T7): `GET /api/v1/asyncapi.json` describes the change feed for the entities
  the caller may read, one channel per entity (created, updated, deleted, restored) and one per
  published business event, with payloads typed from the attributes.
- Email from a record (J1-T2): the Communications section has a New email composer with a reply
  template picker, the record's own files to attach, and an optional time to send later. Compose and
  reply take `attachments` (the record's file keys, at most 10 and 10 MiB together); a key that is not
  one of the record's files is refused.
- Dependent values (A6-T1): a `dependency` metadata object says which values a dependent attribute
  may take for each value of a controlling one (the cities of a region), with an optional default.
  Publishing it writes one allowed-values business rule per value through the changeset ledger, so
  the server refuses a city outside the chosen region and the form offers only the allowed ones;
  a value dropped on a later publish has its rule switched off.
- Record forms check fields as you type (A3-T7): a field's pattern, its A2-T2 format and a number's
  range are checked in the browser with the server's own rules (Arabic digits normalised the same
  way), and each failure shows under its field in English or Arabic; a 422 from the server still
  lands under every failing field.
- Text formats (A2-T2): a text attribute may declare `options.format`, one of `email`, `phone`
  (E.164), `url`, `iban` (mod 97 and the country's length), `saudi_national_id`, `iqama`,
  `uae_emirates_id` (check digits), `percent` or `duration`. Every write normalises the value first
  (Arabic digits, spaces and dashes in identifiers, upper-case IBANs) and refuses one that does not
  match, as a per-field `invalid` error.
- Business events (Y7-T5): builders define a named event about one entity's records with typed
  attributes (the `business_event` metadata kind); flows raise it with the `events.raise` step and
  code with `attome_api::business_event::raise_event`, which checks the payload and writes it to the
  change feed in the caller's transaction under the event's name.
- Record emails can be sent later and carry a signature (J1-T1): compose and reply on a record take
  an optional `send_at` (email only, up to 90 days ahead; the send job waits until then, committed
  with the message), and each user's own signature (`GET`/`PUT /api/v1/me/email-signature`,
  migration 0252) is appended to the emails they write, below a `-- ` line or escaped in HTML.
- Search settings in the page editor (E13-T12): page settings gain a search and sharing panel with
  title and description length counters (Arabic marks don't count), search-result and sharing-card
  previews (right to left for Arabic), a page check with its score and findings, and "go to block".
  `/content/seo` lists search topics and edits a site's robots.txt, showing the lines changed and
  asking before it saves.
- Promised dates (F6-T5): when an order is split, each goods line is promised from the location's free
  stock (today plus a handling day), the first incoming receipt that covers it, or a 7-day lead time when
  stock is not tracked; the fulfilment order gets the latest line's date and short lines their expected
  date. Stock comes through a seam the inventory engine registers (`attome_core::stock_seam`).
- Fulfilment holds (F6-T6): releasing a fulfilment order (`POST /api/v1/fulfilment/orders/{id}/release`)
  first opens the holds it should carry (credit when the customer's credit check refuses the order,
  prepayment for prepaid terms, address for goods with no delivery address) and is refused while any is
  open; `POST /api/v1/fulfilment/holds/{id}/clear` needs `fulfilment_hold.release` (fulfilment pack `0002`).
- Revenue recognition switches and roles (F11-T11): flags `revrec.basic`, `revrec.contracts`,
  `revrec.ssp_allocation`, `revrec.usage_completion`, `revrec.change_rules` and `revrec.disclosure`, all off
  by default (the others need `revrec.basic`; the old `revrec.contracts` setting is gone); the revenue routes
  answer 404 while `revrec.basic` is off; ledger pack `0005` adds the Revenue Accountant, Revenue Controller
  and Revenue Auditor roles.
- A `time` field type (A2-T1): a time of day in a `TIME` column (`HH:MM` or `HH:MM:SS`), OData
  `Edm.TimeOfDay`, OpenAPI `format: time`, a time input on forms; not yet usable in rule conditions.
- Visitors identified on form submit (E14-T7): with `marketing.tracking_identify` on and marketing
  consent ticked, a form carrying the tracking script's `atm_vid` links that visitor's web sessions to
  the lead or contact and writes its first touch (only while empty) and latest touch (marketing pack
  `0011`) through the generic update path.
- Microsoft Teams bot (C5-T1): a connector adapter posts messages through the Bot Connector API with
  the customer's own Azure bot app, builds notification and approval Adaptive Cards (an approval card
  opens the request's single-use approval link), and answers link-unfurl invokes with a record card.
- Confirmed orders split into fulfilment orders (F6-T3): every 30 seconds a change-feed consumer turns
  each newly confirmed order into one draft fulfilment order per ship-from location and delivery group
  with a line per order line (`goods`, or `service` without a product), once per order. The location
  is `fulfilment.default_location_id`, else the only stock location.
- Revenue allocation by standalone selling price (F11-T4): each new revenue contract's price is split over
  its obligations in proportion to their SSPs (an entered `ssp_entry`, else the median standalone sale,
  else list price less `revrec.ssp_list_discount_percent`, else cost plus `revrec.ssp_cost_margin_percent`),
  the rounding cent on the largest, with the method and SSP version stored (ledger pack `0004`);
  `PUT /api/v1/ledger/revrec/ssp` adds a product's next SSP version.
- LinkedIn Lead Gen Forms (D30-T1): a connector adapter reads a form's questions and pages through an
  ad account's sponsored responses since a time (versioned Marketing API), and maps each onto `lead`
  fields (standard questions built in, custom ones by the connection's map, `source` =
  `linkedin_lead_gen`), keeping unmapped answers listed.
- Sitemaps are built (E13-T9): an hourly job rebuilds the stored sitemap of every site whose pages
  changed (published public pages that are not `noindex`, `lastmod` and `hreflang` alternates per
  translation), splitting past 50,000 URLs into an index and parts served with
  `GET /api/v1/content/sitemap?part=N`; a nightly job re-audits every published page while
  `content.seo_audit` is on.
- `seo.draft` agent action (E13-T11): drafts a content page's search titles, descriptions and FAQ
  in Arabic and English, internal links to other published pages of its site and an explanation and fix
  for each audit finding; returns a checked draft (lengths flagged, unknown links dropped) and saves
  nothing. Administrators only, behind `content.seo_agent`.
- DocuSign (K4-T3): a connector adapter sends envelopes for signature (documents, signers in routing
  order on `/sn1/`-style anchors) and reads an envelope's status; inbound hooks gain a `docusign`
  preset that checks DocuSign Connect's `X-DocuSign-Signature-n` HMAC, and Connect messages map onto
  the `esign_envelope` and `esign_signer` statuses.
- Who still calls deprecated API versions (S8-T4): every API key and S2S client call is counted by
  day, API version and route (a nightly rollup into `api_version_usage`, migration 0251), and
  `GET /api/v1/admin/api-versions/usage` lists the callers of a deprecated version or route with their
  calls and the last day they called.
- Job queues at a glance (Z7-T6): `GET /api/v1/admin/jobs/lanes` gives each queue's waiting,
  running, retrying and dead-lettered jobs, the age of its oldest waiting job and its failure rate over
  the last hour; the failed-jobs screen shows them above the dead letters (Arabic and English).
- `attome storage migrate --from <config.json> --to <config.json>` (Z6-T5) copies every file to
  another storage backend, 100 a batch and 8 at a time, checks each copy's size and SHA-256 by reading
  it back, records progress in a state file so a rerun resumes, refuses a target outside
  `deployment.data_region`, never deletes a source file, and ends with the config change to make.
- Embedded dashboards (P8-T1): an administrator lets named `https://` sites frame a dashboard
  (`POST /api/v1/admin/dashboards/{id}/embeds`; `DELETE /api/v1/admin/dashboard-embeds/{id}` stops it,
  both configuration audit events). The host site's server asks for a viewer token
  (`POST /api/v1/admin/dashboard-embeds/{id}/tokens`) that fixes the dashboard parameters for one viewer
  and lives at most an hour; the public `POST /api/v1/embed/dashboard/data` reads a page with it, as the
  embed's creator, with those parameters and `Content-Security-Policy: frame-ancestors <the embed's
  sites>` in place of `X-Frame-Options: DENY`. The Angular embed page is still to come.
- Records management (K7-T1): `POST /api/v1/admin/records/categories` (and `GET`) keeps records
  categories; `POST /api/v1/admin/records/declarations` declares a record under one, after which the
  generic update, delete, hard delete and restore refuse it with `409`. `POST
  /api/v1/admin/records/dispositions` asks for a declared record's disposition and
  `.../dispositions/{id}/decide` lets a second administrator approve or reject it: approval refuses a
  record under a legal hold, purges it as retention does and stores a certificate with its SHA-256
  (migration 0242).
- Evidence collectors (R11-T1): the daily `grc_evidence_collect` job writes a `grc_evidence` record
  per check: administrators with a confirmed second factor, the administrator count (at most
  `grc.max_admins`, default 5), undecided accesses in completed access reviews, the newest restore
  drill (passed, at most 35 days old), every organization's newest audit chain verification (passed,
  at most 8 days old) and the running release. A failing check opens one high-severity finding,
  not another while it is still open.
- Policy reviews, attestations and exceptions (R9-T1): the new grc pack adds a review date and
  cadence to policies, attestation campaigns (a policy, a role, a due date) and policy exceptions
  (requested, approved, rejected, expired). The daily `grc_policy_sweep` job reminds a policy's
  owner once, 14 days before its review; asks each holder of an open campaign's role who has not
  acknowledged the policy's current version, once per campaign; closes campaigns past their due
  date; and expires approved exceptions past `expires_on`.
- Page SEO audit on save (E13-T7): with `content.seo_audit` on, saving a content page audits its
  draft after the save commits (never blocking it): missing or badly sized title and description,
  duplicates within the space, one H1, heading order, images without alt text, thin content, links
  to noindex pages and unpublished translations. The findings replace the page's
  `content_seo_finding` rows and set `seo_score` (100 less 15 per error and 5 per warning). Topic
  cluster gaps (a cluster page not linking to its pillar, a pillar linking to none) are a pure check;
  broken links, render time and the mobile layout are applied once that evidence is recorded.
- Access review screen (Q11-T1): **Security → Access reviews** (`/xrm/admin/security/access-reviews`)
  lists the campaigns with their progress, opens a campaign's accesses (all, or only those the
  signed-in reviewer reviews), keeps or revokes each with a reason, and exports the campaign's
  evidence as CSV. The decide route takes an optional `reason`, kept on the item
  (`decision_reason`, migration 0241) and in the decision's audit event.
- Bulk data-quality fixes (L2-T5): bulk edit gains a `fix` operation (`trim_spaces`, `title_case`,
  `digits_to_western`, `phone_e164`, read in the deployment's `core.country` or a named one) that
  transforms each picked record's own value; `POST /api/v1/admin/data/quality/fixes/preview` shows the
  counts and 20 records before and after, and `.../fixes/apply` runs the fix as one undoable bulk
  update (its `undo` list goes to `POST /api/v1/{entity}/bulk-edit/undo`) and takes the fixed records
  out of the A3 clean-up queues.
- Rule-change and flow-change scenarios (O9-T1): `POST /api/v1/scenarios/{id}/simulations` runs the
  A3 business-rule preview (`rule_change`: the stored records the rule would refuse) or the M4 replay
  of a flow version (`flow_change`: the past runs that would go differently) and stores the result
  against the scenario (migration 0240); `GET` on the same path lists them, newest first, with how
  many records or runs each affects.
- Golden-record changes for subscribers (L1-T7): a master-data rebuild that changes a golden record
  writes a `master.golden_changed` change event naming the changed attributes, in the rebuild's own
  transaction. An event subscription can name its `external_system` (migration 0239), and its webhook
  body then carries `master`: the golden record's certification and that system's own external id
  for the record. Entities listed in the `master.certified_only` setting send changes only while the
  golden record is certified.
- Data steward routes over master data (L1-T5): `POST /api/v1/master/{entity}/{id}/pins` pins an
  attribute of a golden record (optionally setting its value first), so survivorship rebuilds leave it
  alone, and `DELETE .../pins/{attribute}` unpins it and queues a rebuild;
  `POST /api/v1/master/{entity}/contributions/{cid}/release` validates a held contribution again
  (with a corrected `payload`, if sent) and attaches it, `/reject` detaches it with a reason and
  `/detach` takes an attached one out of its golden record; `POST /api/v1/master/{entity}/{id}/certify`
  sets `draft`, `certified` or `retired` (migration 0238); `GET /api/v1/master/held` lists held
  contributions. An administrator or an owner or steward of the entity's data domain may act; pins
  and certification write a Configuration security event.
- Device readings and device rules (I7-T1): `POST /api/v1/service/device-readings` takes up to 500
  readings from devices that know only their own id and records each on the asset holding that
  `device_id` (field-service pack `0010`); a device that knows its asset can use an inbound hook
  instead. A `device_readings` job, every minute, counts each new reading once into the asset's
  latest value of the meter and its hourly summary (migration 0237), and fires the `device_rule`s it
  meets: a condition over `reading`, `previous`, `meter` and `unit` opens a work order or a case as
  the rule's owner, at most once per asset within the rule's quiet period (default an hour).
- Revenue contracts from sources (F11-T3): with `revrec.contracts` on, a confirmed order or an active
  subscription gets a revenue contract and, per line, obligations from the product's revenue rule
  (one per split template kind by weight), built once in a background job;
  `POST /api/v1/ledger/revrec/contracts/combine` merges one customer's contracts unless a schedule
  line is locked.
- Revenue schedules (F11-T2): `attome_ledger::revrec::schedule` spreads an invoice line evenly per day
  over its service period across fiscal periods of any length (the last takes the rounding
  remainder), or recognises it on the invoice date, and writes its revenue contract, obligation and
  schedule lines once.
- Revenue recognition records (F11-T1): ledger pack changeset 0003 with revenue rules (and a rule on
  product), revenue contracts, performance obligations, standalone selling prices, schedule lines,
  contract changes, close runs and balance snapshots, with Arabic labels and Accountant/Ledger Viewer
  access; install after crm and sales.
- Failover retry window (AB2-T3): a GET, HEAD or `Idempotency-Key` request that failed only because
  the database connection was lost is run again inside the server for up to
  `app.failover_retry_max_secs` (default 10, 0 off, at most 30), with backoff and jitter;
  `http_failover_retries_total{outcome}` counts recovered and given-up requests.
- Grant ceiling (Q12-T3): assigning a role to a user or team, or a privilege to a role or user, is
  refused when the granter does not hold every privilege granted; full administrators are never
  refused, and role grants keep their optional second-approver gate (D-195).
- Quality issue routing and authoring (L2-T4): new open issues go to the domain steward or the
  record owner, due in the target's `issue_sla_days` (7; migration 0236); `PATCH
  /api/v1/admin/data/quality/issues/{id}` moves an issue through open, in progress, fixed,
  accepted (with a reason) and resolved; `metadata.read` holders list the issues of records they may
  read; quality rules and targets get list, create, update and delete routes.
- Master data contributions (L1-T4): `attome_records::entity_crud::master::ingest` stores a source
  system's version of a record, holds it when it fails field validation, attaches a valid one to its
  golden record (by its A29 external-id link, or a new record) and queues `MasterRebuild`, which
  recomputes the golden record per attribute (source-system rank, else newest; pins kept), writes
  changes through the generic update path and records provenance.
- Data quality agent tools (L2-T9): `quality.explain_drop` (each dimension's change since the day
  before, the biggest fall, and the open issues' sources and attributes), `quality.record_score`
  (a record's score and failed checks against its target) and `quality.propose_rules` (measure-only
  rule drafts from the newest profile, with the rows each would fail). All read-only.
- Steward quality alerts (L2-T7): after the daily snapshot an entity below its target, or whose
  overall score fell more than `quality.drop_alert_points` (10) since yesterday, alerts its domain's
  stewards (else owners, compliance administrators, or one full administrator) once a day, naming
  the issues' main source; the alert to every `system.admin` holder is gone (migration 0235).
- Administration areas (Q12-T1): twelve privileges `admin.users`, `admin.roles`, `admin.security`,
  `admin.data_model`, `admin.automation`, `admin.ai`, `admin.integrations`, `admin.communication`,
  `admin.reports`, `admin.compliance`, `admin.audit` and `admin.deployment` (platform changeset 0071),
  with `attome_server::authz::AdminArea` and `Privilege<area::X>` extractors; `system.admin` holds
  every area. Routes move to them in Q12-T2.
- Incremental data quality (L2-T3): entities are scored as their records change, off the change
  feed (every minute), with per-record scores when `quality_target.record_scoring` is on; a change
  to an entity's rules, weights, threshold or required attributes queues a resumable keyset rescan
  (migration 0234). The daily job now writes the snapshot and alerts only; the issue caps are the
  settings `quality.max_issues_per_run` (2000) and `quality.max_issues_per_entity` (200).
- Source-system rank survivorship (L1-T3): a `source_system_rank` rule ranks source systems per
  attribute (`config.ranks`), breaks ties by recency or completeness and can skip unvalidated
  contributions; `survivorship_rule.config` (migration 0233) holds it, and the admin API accepts it.
- Data profile agent tools (L6-T8): `profile.summary` returns the newest profile of an entity as
  masked statistics only (counts for every attribute, ranges only for non-sensitive ones, no top
  values or texts), and `profile.explain` adds one budgeted model call explaining it in words.
- Hand-documented lineage links (L5-T5): `POST /api/v1/lineage/manual-links` records an outside
  system (connector, events, import, warehouse, source) or a missed definition use feeding or reading
  an entity, marked `hand` with who documented it and why; `DELETE .../manual-links/{id}` removes
  one. Administrators or the entity domain's owners and stewards; both audited. A definition's
  republish keeps its hand links.
- OpenLineage export (L5-T6): `GET /api/v1/lineage/export/openlineage` (administrators, off unless
  `lineage.export_enabled`) returns one OpenLineage `RunEvent` per definition, with the entities it
  reads and writes as datasets; names only, audited as an export.
- Lead domain match (D24-T4): a new lead with a work email at a known company's domain gets that
  account as `suggested_account_ref` (CRM pack changeset 0004), off the change feed, without any
  provider call; the enrichment runner skips records already known this way.
- Connector and map flow nodes (S14-T1): a `connector` node calls an operation of an integration
  system's connector definition (a GET reads every record, any other method sends the wired body
  with the run's effect key as `Idempotency-Key`), and a `map` node reshapes JSON by a mapping
  definition, so one flow moves data between two outside systems.
- Data residency map (R7-T1): `residency.allowed_regions` and `residency.components` declare where
  data may live and where each component (database, cache, storage, backup, audit anchor, AI,
  email, traces) holds it, falling back to the component's own region (an S3 bucket's) or
  `deployment.data_region`; boot refuses a component outside the allowed regions or of unknown
  region.
- Index advisor (AA3-T1): the daily index sweep counts the attributes views sort and filter on and
  the attributes definitions read (lineage), and on tables over 10,000 rows queues online index
  builds for the most used unindexed ones, at most 15 indexes per table (`index_advice`).
- Identity agent assists (Q2-T5), administrators only and read-only: `identity.broker_steps` reads
  SAML metadata (at most 256 KB, no DTD or entities processed, no signature trusted) and returns
  Keycloak brokering steps with the entity id, sign-on URL and certificate SHA-256 filled in;
  `identity.explain_signin_failure` lists the last 20 failed sign-ins with plain reasons.
- Odoo and SAP Business One connectors (S12-T2): customers, products, sales orders and invoices
  are pulled into `account`, `product`, `order` and `invoice` records keyed by the ERP's id
  (Odoo JSON-RPC `search_read` by offset; the SAP B1 Service Layer with its session cookie and
  `odata.nextLink` pages, signing in again when the session expires). Only customers are pushed
  back (Odoo partners, SAP business partners); orders and invoices stay the ERP's.
- Connector SDK (S12-T1): `attome_integration::connector::sdk` reads a declarative connector
  (`config.sdk`: base URL, auth none/bearer/basic/header/OAuth client credentials, endpoints with
  path templates, records pointer and cursor/page/offset/`Link` paging, rate limit, retries) and
  runs it: filled paths, credentials as redacted secrets, rate-limited calls retried on 429/5xx
  with backoff and `Retry-After`, every page up to 1,000, through the SSRF-guarded client.
- SCIM 2.0 provisioning (Q3-T1): `/scim/v2/Users` and `/scim/v2/Groups` (list with `eq` filters,
  create, read, replace, PATCH add/replace/remove in Entra ID's and Okta's shapes, delete) map to
  user accounts and teams, under a bearer token per identity provider issued at
  `POST /api/v1/admin/scim/tokens` (shown once, peppered, with an address allow-list).
  Deactivating ends the account's sessions and revokes its API keys; repeated creates with the
  same `externalId` are idempotent; every change is audited.
- Financial statements (W5-T3): `GET /api/v1/ledger/statements/trial-balance`, `/profit-and-loss`
  (date range) and `/balance-sheet` (as of a date) sum the posted entry lines per account in exact
  decimals; the trial balance ties debits to credits and the balance sheet ties assets to
  liabilities, equity and current earnings. Reading takes `gl_entry.read`.
- Enrichment runner (L9-T1): `attome_integration::enrich` asks a configured source about records
  within its provider's daily budget and stores field proposals with their source and fetch time
  (`enrichment_proposal`); empty fields get `fill` proposals, filled ones that differ `review`
  ones, and no record is written.
- Governed change at publish (L3-T5): with `PUT /api/v1/admin/governance/domains/{id}/governed-change`
  on, a changeset apply that changes the domain's entities waits for approval by its owners or
  stewards, with the lineage impact of every deleted, retyped or renamed field attached; approved,
  it goes on as before. After each apply, certified entities whose definition changed are marked
  `stale`. Applies touching no governed domain are unchanged.
- Profile a staged import before applying it (L6-T6): `POST /api/v1/data/profile:file` profiles an
  import's staged rows in a job with the entity profile's statistics, shapes and masking. Data
  profiles are now readable with the new `metadata.read` privilege, not only `system.admin`, for
  entities the reader may read and without the sensitive attributes they may not.
- Master-data side tables (L1-T2): making an entity master creates its `<entity>__contribution`
  (what each source system sent, unique per source and external id, attached, held or detached)
  and `<entity>__provenance` (which contribution and rule each golden attribute came from, and
  who pinned it) tables, idempotently.
- Six data-quality dimensions (L2-T2): the daily sweep now also scores validity and consistency
  (the entity's `quality_rule` conditions, through the shared rule evaluator, over its 1,000 most
  recent records) and timeliness (`quality_target.timeliness_days`), and writes a weighted
  `overall` score (`quality_target.dimension_weights`), alerting below the entity's threshold
  (default 70). Quality rules only measure; they never refuse a save.
- Proposal-only governance agent tools (L3-T8): `governance.list_overdue` reads overdue exceptions,
  stale certifications and unowned entities; `governance.propose_domains` and
  `governance.draft_policy` are Consequential, so an agent's call waits for a person's approval and
  then runs as the person it acted for, through the governance routes' own functions.
- Export-to-stream handover (L7-T5): a completed export's status carries `stream_token`, a
  change-stream cursor built from the export statement's own snapshot. Reading a subscription
  from it yields exactly the changes the export did not see: nothing is lost or doubled.
- Erasure and schema events on the change stream (L7-T6): an erasure writes a `purge` change event
  named `record.erased` (entity and id only), and a schema change made by an admin request or a
  changeset apply is a `schema.<op>` event (entity and attribute names) for the entity's
  subscribers. `POST /api/v1/change-stream/{subscription}/erasure-confirmations` records that a
  subscriber erased its copies, as evidence.
- Agent lineage tools (L5-T8): `lineage.downstream`, `lineage.upstream` and `lineage.impact` read
  the lineage graph and the impact engine as the person the agent acts for; an agent proposing a
  schema change is told to call `lineage.impact` first.
- Lineage graph routes (L5-T4): `GET /api/v1/lineage/{kind}/{ref}` walks up or down from an
  entity, attribute or definition, by depth and definition kind, as of a point in time, and flags
  definitions that use personal attributes; nodes the caller may not see are counted, not listed.
  `GET /api/v1/lineage/compare?since=&until=` and `GET /api/v1/lineage/cleanup` (administrators). A
  replaced edge is now kept in `lineage_edge_history`.
- Change-stream subscriptions (L7-T3): an administrator subscribes an S2S client to entities
  (`/api/v1/change-stream/subscriptions`) with operation, changed-attribute and rule-condition
  filters and a payload level (`id`, `changes`, `record`). The client reads its events in commit
  order with its own cursor at `GET /api/v1/change-stream/{subscription}/events`, or as
  server-sent events at `.../sse`, through its service user's record and field permissions
  (sensitive attributes never, personal ones only when allowed). A cursor older than the feed
  keeps answers `410 resync_needed`.
- Governance roles, policies, exceptions and certifications (L3-T2) under
  `/api/v1/admin/governance/`: `domains/{id}/roles` (GET, PUT, DELETE), `policies` (CRUD; every edit
  raises the version, with enforcement links), `policies/{id}/exceptions` (a request goes to the
  domain's owners and stewards for approval) and `certifications` (an entity's definition hash;
  read back as `stale` once it changes). A domain's owner or steward edits without
  `system.admin`; any role holder reads.
- One lineage impact engine (L5-T3): `attome_core::lineage::impact` walks the lineage graph
  downstream of a draft change (up to 10 edges, through metrics to the dashboards that show
  them). Deleting or retyping a field that a dashboard, metric or model definition reads is now
  refused with those definitions listed (`field_in_use`); stored queries and workflows keep their
  field hooks. `GET /api/v1/admin/lineage/impact` previews it.
- Personal data detection in data profiles (L6-T4). A profile checks the sampled values of every
  unlabelled text attribute for Saudi national IDs and Iqamas (with the ID checksum), IBANs
  (mod 97), phones and email addresses. Above 5% it proposes the `personal` label, listed at
  `GET /api/v1/admin/data/label-proposals` with counts only; a builder decides.
- Inbound hook handlers route and upsert (M14-T4). A record handler with a `key` attribute updates
  the record holding the event's value for it (an external id) and creates one only when none
  does. An `events` handler picks a record or flow handler by the event type at a JSON pointer,
  with an optional default; an event of an unrouted type is acknowledged and ignored.
- Quote submission under a discount policy (F2-T1): `POST /api/v1/sales/quotes/{id}/submit`. The
  setting `sales.discount_policy` holds thresholds by product family, role and deal size. A quote
  within all of them is sent; one over a threshold goes to the approval process the strictest
  names and stays a draft, and once that process approves it at no lower discounts, submitting
  sends it.
- Lineage edges captured at publish (L5-T2). `attome_core::lineage` has an `EdgeSource` trait and
  parsers for expressions (the fields a formula, rollup or rule reads), structured query trees
  (select, filter, sort, group), view and form attribute lists, and agent triggers; flows implement
  it in `attome-workflow`. Each edge says whether the definition triggers on, reads, derives from
  or writes its target. A definition that cannot be parsed, such as raw SQL, gets `entity_only`
  edges; attributes are never guessed. Flow publishes and stored queries now write their edges in
  the publish's transaction.
- Data profile drift, schedules and retention (L6-T5). Each completed profile is compared with the
  entity's previous one: a null share up 10 points or more, a new most-frequent value, or a
  changed top pattern shape. Any drift is stored on the profile (`drift`) and sent once per run to
  the data stewards; system administrators receive it until stewards exist. The new
  `data_profile.schedule` setting profiles entities on a cron in the deployment's time zone; none
  by default. Snapshots older than `data_profile.retention_days` (365) are deleted. Migration 0220.
- Data profile patterns (L6-T3). Each text field also reports its ten most common value shapes
  with their share (digits `9`, Latin `A`, Arabic `ع`), the share matching its declared format
  (`options.pattern`), and Arabic-aware counts: Arabic, Latin or mixed script; Eastern or Western
  digits; values with diacritics; Hijri or Gregorian dates; and name parts (1 to 5 or more) for
  name fields.
- Agent permission test runs (AH7-T2). `attome_ai::permission_test::run` resolves an agent
  definition as a session start does and puts every generated case through the gate, executing
  nothing; entity cases also check the owner's read of the entity. A case fails when the gate
  lets through what must be refused or executes what needs approval. Runs are stored in
  `ai_permission_test_run` (migration 0219).
- Inbound hooks acknowledge fast (M14-T3). A verified call is written to the hook's inbox
  (`inbound_hook_event`, unique by event id) with a processing job, and answered 202 with its
  `event_id`. A duplicate delivery is acknowledged with `duplicate: true` and processed once. With
  the hook's new `ordering_key` (a JSON pointer), events of one key are processed in arrival
  order. A failing event is retried five times, then marked failed and left in the dead-letter
  inbox; a replay from there starts it again. Migration 0218.
- Builder-defined inbound endpoints (M14-T1). Administrators define hooks under
  `/api/v1/admin/inbound-hooks`; each change is audited and the secret is sealed and never
  returned. Providers call the public `POST /api/v1/hooks/{name}`. Authentication is HMAC, with
  GitHub, Stripe and Standard Webhooks presets or a custom header, encoding, prefix and timestamp
  header, or a bearer secret. A hook can also have an IP allow-list and require mTLS at the TLS
  edge. Signed timestamps must fall in a 5-minute window. Each event id is accepted once (Redis,
  or Postgres on Solo), and the check fails closed. A bad signature is 401, a replay 409, and a
  missing required body field 422. The handler creates a record from JSON pointers or starts a
  flow, as the hook's service user. Migration 0217.
- `flow_template.adapt` agent tool (M6-T2). It proposes how a published flow template's parameters
  map to this deployment: an entity per entity parameter (by shared words in names and labels), an
  attribute of it per attribute parameter (numbers and currency preferred for amount-like ones),
  and defaults for text and number parameters. Users are left unresolved. It returns the proposed
  `args`, alternatives, the unresolved parameters, and the instantiate route to confirm with. It
  writes nothing.
- Record passages for retrieval (N15-T2). A second change-feed consumer
  (`attome-search/record-chunks`) runs on the search drain's tick. It chunks long text and
  rich-text fields (400 characters or more), timeline items (notes, communications, activities)
  and documents' extracted text into `record_chunk` (migration 0216), splitting by headings, then
  paragraphs, then sentences, with each field as a heading. Changed chunks lose their vector,
  and the embedding loop refills it. Sensitive fields are never chunked, and a timeline item's
  passages keep both their own record and the record they are attached to.
- Stage bar and stage metrics (M7-T2, M7-T3). `GET /api/v1/stage-processes/for/{entity}` returns an
  entity's published stage process. Record forms of an entity with a `stage` show a stage bar: the
  stages, the current one, its checklist, and a button per allowed next stage that names the
  required fields still empty. `GET /api/v1/stage-processes/{id}/metrics` (administrators) gives,
  per stage, records entered, left and current, mean and p90 time in stage, and drop-off. A new
  record's first stage is now recorded as a move.
- Stage processes (M7-T1): a new `stage_process` metadata kind holds an entity's ordered stages,
  each with required attributes, a checklist and allowed next stages. Publishing the first one
  gives the entity `stage` and `stage_entered_at` (stamped on every change). A new record starts
  in the first stage. A write that moves to a stage the current one does not allow is refused
  (`transition_not_allowed`), and so is a move into a stage with empty required attributes (422,
  one `required_for_stage` failure per attribute). Every move is recorded in `stage_move`
  (migration 0215), with the reason from the optional `Attome-Stage-Reason` header.
- One schedules screen (M12-T3). `GET /api/v1/admin/schedules` lists flow schedule triggers, report
  deliveries and the platform's own schedulers (read-only) with next and last run, owner and
  paused state. `POST /api/v1/admin/schedules/{kind}/{id}/pause|resume` pauses a flow or report
  schedule; both write a Configuration event (migration 0214, `schedule_pause`). The new
  `jobs.quiet_windows` setting holds heavy scheduled work (a flow over a view's records, a report
  delivery) until a window closes. The web app has the screen at `/xrm/jobs/schedules`.
- Fix: `notification.*`, `i18n.*` and `approval.*` settings now have a console area.
- Approve or reject from email (M9-T3). Every minute, the approvers of each pending request step
  (eligible as for My Work) are emailed a one-time link to `/approval-link`, with the token in the
  URL fragment. The token is single-use, per approver and step, stored only as a peppered HMAC,
  and expires in 72 hours or with the request. A request whose action type is in the
  `approval.email_decide_actions` setting (by default approval processes) is decided on that page
  through the public `POST /api/v1/approvals/email-link/decide`. Any other request's link only
  opens the signed-in request page. `POST /api/v1/approvals/email-link` reads the request without
  using the link. A reused link is 409; a wrong or expired one is 401. The `approval.email_links`
  setting turns the emails off. Migration 0213.
- Approval request page (M9-T4): `GET /api/v1/approvals/{id}` returns what is asked, by whom, why
  (the new optional `reason` on `POST /api/v1/approval-processes/{id}/submit`), the attribute
  changes as from → to, every decision, and whether the caller may decide. It is visible to an
  administrator, the requester, anyone who decided it, an eligible approver, and anyone who may
  read the record. `GET /api/v1/approvals/regarding/{entity}/{record_id}` lists a record's
  requests. The web app has the page at `/approvals/requests/:id` and an Approvals tab on every
  record form.
- Approval on change (M9-T2): an approval process may start on `change` with `watched_attributes`.
  An update that changes a watched attribute, on a record meeting the entry condition (judged on
  the record as the update leaves it, e.g. `discount > 20`), keeps the stored value, writes the
  rest, and opens an `approval_process.change` request; the response carries `approval_request_id`
  and `held_attributes`. Approval writes the held values as the requester; rejection leaves the
  record unchanged; a second change while one is pending is refused (409). Migration 0212.
- Crawl one intranet host per source (K6-T8): a website source's `allow_host` (exact host name,
  audited when set) may resolve to a private address through the same guarded resolver; a
  metadata address and every other private host stay refused, and each redirect hop is checked
  again. `credential_ref` names an integration connection whose stored credential (basic, header,
  bearer or OAuth) signs the crawl's requests to the source's own host only; credentials never
  follow a redirect off it and are never logged.
- Data profiles in one sampled scan (L6-T2): `POST /api/v1/admin/data/profile` reads every attribute
  in one query, sampling a table of more than 100,000 rows (`TABLESAMPLE SYSTEM`, about 100,000
  rows) unless `full_scan` is set, under a 120 s statement timeout. Each field now reports nulls,
  blanks, distinct count (exact up to 100,000), top values, and by type: number min, max, mean,
  median, percentiles, a ten-bucket histogram and outliers; date range; text length spread. The
  profile states `sample_size` and `full_scan` (migration 0211). Personal and masked fields keep
  only value shapes, as before.
- Approval processes (M9-T1): administrators define processes
  (`/api/v1/admin/approval-processes`: entity, optional entry condition in rule text, the approval
  plan, `lock_record`, `editable_attributes`). A person who may update a record submits it
  (`POST /api/v1/approval-processes/{id}/submit {record_id}`): the record must meet the entry
  condition and have no other pending request of the process; the request is an ordinary approval
  request decided through the usual routes. While it is pending, a locking process refuses every
  update of the record except its editable attributes (403 `attribute_not_writable`). The requester
  recalls it while undecided (`POST /api/v1/approval-processes/requests/{request_id}/recall`).
  Migration 0210.
- Flow template gallery (M6-T4) at `/xrm/workflow/templates`: search the published `flow_template`
  objects, fill in a template's parameters and create a draft flow from it (opened in the editor),
  or save an existing flow's newest version as a template. New
  `POST /api/v1/admin/model/flow_template/{id}/instantiate {args}` answers the filled graph or the
  arguments' issues and writes nothing. English and Arabic.
- Replay a flow version over recent runs (M4-T3):
  `POST /api/v1/workflow/definitions/{id}/versions/{version_id}/replay {last}` (1–50, default 10)
  runs each of the flow's latest finished runs' trigger input and approval decisions through the
  simulation of that version and lists, per run, every node whose outcome differs from what really
  happened. Nothing is written.
- Webhook subscriptions screen (M13-T4) at `/xrm/webhooks`: create (the signing secret shown once,
  also in Standard Webhooks form) and edit subscriptions (target, payload shape, ordered, on/off),
  see a paused subscription's reason, read the delivery log, send a test event
  (`POST /api/v1/admin/events/subscriptions/{id}/test`) and send everything again from a time
  (`POST /api/v1/admin/events/subscriptions/{id}/replay`, at most 10,000 deliveries, each keeping its
  event id). English and Arabic.
- Ordered webhooks and auto-pause (M13-T3): a subscription with `ordered: true` sends one record's
  events one at a time, in the order they happened (a delivery waits while an earlier one of the
  same record is still pending or retrying). When fewer than half of a subscription's last 100
  attempted deliveries succeeded, it is turned off (`paused_at`, `paused_reason`), the change is
  audited and its owner is notified in-app and by email; turning it back on clears the pause.
  Metric `events_subscriptions_auto_paused_total`. Migration 0209.
- Standard Webhooks signatures and target auth headers (M13-T2): every webhook delivery also carries
  `webhook-id` (the event id), `webhook-timestamp` and `webhook-signature` (`v1,` + base64
  HMAC-SHA256 of `id.timestamp.body`), so a receiver can verify with any Standard Webhooks library;
  creating a subscription or rotating its secret returns the secret in that form too
  (`webhook_secret_standard`, `whsec_…`). A subscription may name `target_auth_header` and
  `target_auth_value` (write-only, encrypted, bound to its row; migration 0208) to send on every
  delivery. `X-Attome-Signature` stays as before.
- Notification delivery settings on the Notifications page (M15-T3): beside the grid of kinds by
  channels, a person chooses how low-priority notifications arrive (each on its own, hourly or daily
  summary) and their quiet hours. English and Arabic.
- One notify API with digests and quiet hours (M15-T1, M15-T2):
  `attome_notification::notify::notify(state, Notify {recipient, kind, data, priority, route})` sends
  the template `kind` with `data` as its variables through the dispatch engine (mutes and channel
  outcomes as before). Personal settings `notification.quiet_hours` (`{"start": "22:00", "end":
  "07:00"}` in the person's own time zone): low and normal priority notifications sent then wait
  until they end; and `notification.digest` (`off`, `hourly`, `daily` at 08:00): low-priority ones
  are collected into one in-app and email message. Held notifications live in
  `notification_queue_item` (migration 0207) until the five-minute `notification_queue_sweep` sends
  them. A high or urgent push without email falls back to email when unread after 5 minutes.
- Scheduled flows over records (M12-T1): a schedule trigger with `for_each_record_of: "<view id>"`
  starts, per slot, a batch job (`workflow_record_schedule`) that pages the view 100 ids at a time
  (read as the flow's publisher) and starts one run per record, with the record as the run's
  correlated record. A replayed chunk starts nothing twice. `overlap: "skip"` (default) skips a slot
  while the previous slot's batch still runs; `"queue"` starts it anyway. Missed slots still run once.
- Business-time waits and event-wait timeouts (M10-T3): `wait` and `wait_for_event` nodes take
  `business_time` (count only the working hours of `calendar_id`, else the deployment's default
  calendar, skipping its holidays) and `relative_to` (count from a date field of the wired record
  instead of now). `wait_for_event` takes `timeout_seconds` and gains a `timeout` port: when the time
  passes before the event, the sweep resumes it with `{"timed_out": true}` and the run goes down
  `timeout` instead of `event`.
- Flow simulation reads real data (M4-T1): `POST /api/v1/workflow/definitions/{id}/versions/{version_id}/simulate`
  takes `read_record: {entity, id}`, read as the person simulating (record access and field grants
  apply) and handed to the trigger as `{entity, record_id, record}`. Each update step's trace now
  shows `values` (what it would write), `record_id` and `before` (the record's current values of
  those fields, or `before_error` when the record cannot be read). Nothing is written.
- Flow loops, error branches and run limits (M1-T4): node type `for_each` runs the flow named by
  `definition_logicalname` once per batch of its `items` (`batch_size` 1–100, default 100), each
  batch with `{items, batch_index, batch_count}` as input, and waits for every batch run; its output
  counts the runs that completed, failed or were cancelled. Every node except a trigger may wire an
  `on_error` port: a node that fails for good takes it with `{error_kind, message, node_id}` instead
  of failing the run, and a node that succeeds skips what only that port feeds. New runtime limits
  `limits.workflow.max_steps_per_run` (1,000), `max_loop_items` (10,000), `max_nesting` (20, which
  replaces the fixed sub-flow depth) and `max_run_minutes` (30 days); a run past one fails with the
  reason in `node_data.limit_exceeded`.
- Dead-letter alerts and retention (M5-T4): an hourly `dead_letter_sweep` job discards items that
  first failed more than `jobs.dead_letter_retention_days` ago (through their source, as the system
  user, with the reason on the audit event), and counts groups that are new or gained ten or more
  items since the last sweep (`dead_letter_groups_new_total`, `dead_letter_groups_growing_total`;
  gauges `dead_letter_items`, `dead_letter_oldest_age_seconds`). Built-in alerts
  `DeadLetterGroupNew`, `DeadLetterGroupGrowing` and `DeadLetterOldItem`, each with a runbook.
  Migration 0206 (`dead_letter_group_watch`).
- Dead-letter inbox screen (M5-T3) at `/xrm/jobs/dead-letters`: groups with their count, last
  failure, a sample message and a "new today" / "still failing" marker; replay a group at a chosen
  number of items a minute; open a group to replay one item or discard it with a reason. English
  and Arabic.
- Dead-letter inbox (M5-T2): `GET /api/v1/admin/dead-letters/groups` (dead letters of every source
  grouped by cause, largest first), `GET /api/v1/admin/dead-letters?source=&group=`,
  `POST /api/v1/admin/dead-letters/{source}/{id}/replay`, `POST .../{source}/{id}/discard` (a reason
  is required and kept on the audit event) and `POST /api/v1/admin/dead-letters/groups/replay`,
  which replays the group's oldest item at once as a preview and, when it goes through, queues the
  rest as a batch job (`dead_letter_group_replay`) at `rate_per_minute` (default 60, at most 600).
  Its progress and cancel are `GET /api/v1/jobs/{id}` and `POST /api/v1/jobs/{id}/cancel`.
- One dead-letter shape for every source (M5-T1): `attome_core::dead_letter::DeadLetterSource`
  (list, count, get, replay, discard with a reason) over `DeadLetter {source, id, step, error_kind,
  cause_group, message, first_seen, attempts, payload_ref}`, implemented for background jobs (fast
  and batch queues, `attome-api`), flow triggers and failed flow runs (`attome-workflow`) and webhook
  deliveries (`attome-events`). `cause_group` is source + step + a coarse error kind (`timeout`,
  `connect`, `http_5xx`, …), so items that failed the same way group together. A discarded flow run
  is cancelled; a discarded webhook delivery is deleted; each replay and discard is audited.
- Webhook subscriptions choose their body (M13-T1): `payload_shape` on
  `/api/v1/admin/events/subscriptions` is `id` (entity, record, operation, event name), `changes`
  (plus `changes`: each changed attribute the owner may read with its `old` and `new` value, copied
  from the outbox row when the event is matched) or `full` (the default and the old behaviour: plus
  the record as the owner may read it now). Every body now also carries `event_name` and
  `changed_attributes`, so a subscription to a business event (`filter_event_names`) sees which one
  fired. Migration 0204.
- Change events say where a change came from (L7-T2): `entity_change_event` gains `channel`
  (`flow` for a workflow pass, `job` for a bulk job, NULL for an ordinary request) and `flow_run_id` (migration 0203). Every write a
  workflow pass makes carries `channel = 'flow'` and the instance id, so a subscriber can skip a
  flow's echo of its own update.
- Model fallback (Z9-T4): `attome_inference::fallback::call_with_fallback` runs a routed AI call on
  the best catalogue model and moves to the next one the data rules allow when a model fails, times
  out, is busy or has its breaker open (one `ai_route` breaker per model id). A refused request is
  returned at once. The answer names the model that gave it and every model passed over, and why.
- A weekly file integrity sample (Z6-T3): one stored file in a hundred (at most 1,000) is read back
  and its size and SHA-256 compared with what was recorded at upload; a changed or missing file is
  logged by version id and key, counted in `file_integrity_failures_total{kind}` and raises the
  built-in `FileIntegrityFailures` alert (runbook included). Nothing is changed automatically.
- A queue per self-hosted model (Z9-T6): `inference.catalogue[].max_concurrent` (default 4) calls
  run at once on a self-hosted model; a chat call waits up to 10 s for a slot and then is passed
  over as busy (a retryable error), a batch call waits as long as needed and batch calls never hold
  the last slot.
- Allocation budgets for the key requests (AA14-T4, `tests/request_allocs.rs`): bytes allocated and
  peak live bytes per request, measured on the request's own task, against
  `tests/request_allocs.json`; more than 20% above a baseline fails.
- Admin > Dependencies (AB6-T9): each gated capability's state and each outbound service's breaker
  (red when open), error rate and retries over the last hour, in English and Arabic; the webhook
  row links to the dead letters. `GET /health/dependencies` gains an `outbound` array.
- `POST /api/v1/query/changes` (AA7-T4): the records of one entity added, changed or removed since
  a signed cursor, as the caller may read them now. A record the caller can no longer read is
  listed in `removed` by id only.
- Image thumbnails (Z6-T6): once a PNG, JPEG or WebP upload is scanned clean, a background job stores
  a 320-pixel thumbnail beside it, and `GET /api/v1/{entity}/{id}/files/{field}/download-url?thumbnail=true`
  returns a link to it after the same record and field check (404 until it exists). Migration 0244 adds
  `upload_session.thumbnail_key`.
- Storage caps per entity and a warning before any cap (Z6-T7): `storage.max_entity_storage_bytes`
  (by entity logical name) refuses an upload that would pass the entity's cap with `413
  limit_exceeded` naming the setting, beside the user and deployment caps; when a cap passes
  `storage.quota_warning_pct` (80 by default), administrators are told once a day.
- Cache and compression metrics (AA7-T9): `http_conditional_total{route, result}` counts reads sent with
  `If-None-Match` and whether they were answered 304; `http_response_bytes_total{area, encoding}` counts
  response bytes per API area before compression (`identity`) and as sent compressed, so their ratio is
  the compression ratio; `delta_rows` is the size of each change-feed read. The Grafana dashboard
  shows the 304 rate per route and the compression ratio per area.
- Pages drafted from a description (T2-T5): the agent tool `page.draft` asks the model for a page in
  the page kind's shape, checks it and returns the draft with what the check found; nothing is saved
  until `model.page.edit` saves it, which an administrator confirms. Administrators only.
- Polling agents read only what moved (AA7-T10): `record.get` takes `etag` (the `row_version` read
  before) and answers `{"unchanged": true}` while the record is still at it, and the new MCP tool
  `record.changes` lists one entity's records added, changed or removed since a cursor, through the
  same engine function as `POST /api/v1/query/changes`.
- Conflict rules for flows and agents (A16-T5): an Update Record node's `on_conflict` is `retry_fresh`
  (default, up to three tries), `merge`, `stop` or `ask_person` (an approval request carrying the
  conflict; approved, the change is applied to the record as it is then). Agent record updates
  merge over a stale `row_version` when the attributes they send were not changed since.
- Master-data cross-references and point-in-time view (L1-T6): `GET /api/v1/master/{entity}/xref?system=&external_id=`
  finds the golden record of a source system's id, `GET /api/v1/master/{entity}/{id}/xref` lists every
  system id of a golden record, and `GET /api/v1/master/{entity}/{id}/as-of?at=` returns the values it
  held at a moment from the field history. Reads for anyone who can read the record; attributes the
  caller cannot read never appear, and a readable sensitive value changed since is listed as withheld.
- Golden record panel (L1-T9): a master entity's form gains a Golden record tab (each value with the
  source system, date and rule that chose it, pin and unpin, the contributions with Detach), and
  `/xrm/admin/master-data` holds the cross-reference search and the held queue (release, reject with a
  reason). `GET /api/v1/master/{entity}/{id}/provenance` says where each readable value came from; the
  entity schema carries `is_master` when true; the xref list carries each `contribution_id`.
- Steward agent tools (L1-T10): `master.xref` answers cross-reference questions (the golden record of a
  source system's id, or every system id of a golden record) under the record's own read check;
  `master.preview_ranking` counts, per attribute, the golden values a proposed trust ranking would
  change ("changes 1,240 city values"), pinned values left out, without writing anything; and
  `master.propose_release` releases a held contribution only after a person approves it, through the
  same release the steward route uses.
- Prediction model definitions (O1-T1): `attome_predict::model_def` describes a model by entity, target
  attribute, features (attributes, lookup paths, date parts, rollups over child records) and algorithm,
  checks it against the metadata (a target the algorithm can predict, real attributes, lookups and
  dates), compiles the features into QuerySpecs so the secured compiler applies the reader's security,
  and refuses to train below the model's minimum rows (200 by default, never below 50).
- Rolling upgrade (U8-T1): `attome upgrade --plan <nodes.json>` measures the fleet's error rate and
  mean latency from each node's `/metrics`, then upgrades the nodes one at a time (the first is the
  canary), watching each for `watch_secs` (300 by default); a node whose error rate rises more than
  `max_error_rate_increase` or whose latency passes `max_latency_ratio` times the baseline is rolled
  back and the upgrade stops. The upgrade and rollback commands per node are the plan's own.
- Redis reconnect counter (AB2-T5): every cache and coordination pool client counts its reconnects as
  `redis_reconnects_total{pool}`. Following a Sentinel failover was already built and is covered by the
  container test in `attome-cache/tests/sentinel.rs`; during the switch, commands time out and the
  fail-closed callers refuse.
- Failover read pin (AB2-T4): the replica watermark loop also reads the primary's timeline; when it
  changes (a new leader), every routed read goes to the primary for `database.failover_pin_secs`
  (default 30, at most 300, 0 off) through a shared Redis pin, read in the same round trip as the
  user's own pin and failing closed to the primary. Gauge `db_failover_pin_active`.
- SLA measurement (AB1-T1): `attome sla probe` checks a server's readiness from another host and appends
  each answer to a JSON lines file; `attome sla report` turns a month of probes into an availability
  report (HTML, English and Arabic), leaving out agreed maintenance windows and time no probe covered,
  with the incidents and an optional target.
- Optional Helm chart and lease-based singletons (Y6-T1, migration 0249): `deploy/helm/attome` runs the
  server (probes on the health routes, optional autoscaling), the worker, the audit chainer and a
  pre-install/upgrade migrate job; `attome_jobs::lease` keeps one row per singleton loop in
  `process_lease`, and audit chainers on several nodes now take turns through it (one polls, the others
  wait and take over when its lease expires).
- Legal hold scope and custodians (R4-T1, migration 0248): a hold on a record (or a whole entity) now
  also keeps every captured email linked to it, on top of the record and its file versions; chat holds
  already applied. `POST /api/v1/admin/legal-holds/{id}/custodians` emails each new custodian a
  bilingual notice, `GET` lists who was told and who acknowledged, and a custodian acknowledges with
  `POST /api/v1/legal-holds/{id}/acknowledge`.
- UAE Pass sign-in adapter (AJ2-T1, sign-in part): staging and production endpoints, the authorization
  URL, the code exchange and the profile read, with the Emirates ID checked (784, 15 digits, Luhn) and
  trusted only from a verified (SOP2/SOP3) account. Document signing through UAE Pass is not built.
- Unit auditors (Q17-T2): `GET /api/v1/admin/audit/search` and `/export` also admit holders of
  `audit.read_unit`, who read only the events of their organisations and those below them in the
  organisation tree; administrators still read everything, and anyone else gets 403.
- Feature flag targeting (T6-T1): a flag's policy gains team and unit overrides (after the person's own,
  before privileges), an owner, an expiry date and scheduled changes to its deployment value and rollout
  (the latest whose time has come applies, with no job to run); a flag is on only when every flag it
  requires is on for the same person. `GET /api/v1/admin/features/expired` lists flags past their date.
- Environment variables in flows (A30-T2): a flow condition's expression reads `env.<name>`: the value
  this deployment set, else the definition's default (`attome_core::env_vars`). Secrets are never
  readable by rules. Publishing a flow that reads a variable that is not defined, is a secret, or is
  required with no value fails with the names.
- Actionable approval pushes (J12-T2): each approver who gets an approval email also gets a push with the
  same single-use link token. For a low-risk request (`approval.email_decide_actions`) the push has
  Approve and Reject buttons that the service worker sends to `POST /api/v1/approvals/email-link/decide`
  without opening the app; any other request's push only opens the request. Quick replies are not built.
- SEO routes (E13-T8): `GET`/`PUT /api/v1/admin/content/pages/{id}/seo` (If-Match; every save is a
  configuration event, named `content_page.seo_indexing` when the canonical URL or noindex changed),
  `GET .../seo/findings`, `POST .../seo/audit`, topic clusters under `/api/v1/admin/content/seo/topics`
  (with `PUT .../{id}/pages`), and `GET`/`PUT /api/v1/admin/content/sites/{site_key}/robots` (advisory
  lock, before/after in the event). Public and bypass-listed: `GET /api/v1/content/sitemap?site=&lang=`
  and `GET /api/v1/content/robots?site=`, whose body always closes portal-only and preview paths; the
  server answers a crawler's `/robots.txt` and `/sitemap.xml` from them for the requested host.
- OData v4 feed (S7-T1): `GET /api/v1/odata` (service document), `/api/v1/odata/$metadata` (CSDL of the
  entities and attributes the caller may read), `/api/v1/odata/{entity}` (`$select`, `$filter`,
  `$orderby`, `$top`, `$count`, paging through `@odata.nextLink`) and `/api/v1/odata/{entity}/$count`,
  each run through the structured query executor with record and field security in the SQL; for Excel
  and Power BI (`docs/odata.md`). `$expand`, `$search`, `$apply` and `$skip` are refused.
- Data profiling guide (L6-T10): `docs/data-profiling.md` describes the one-scan profile and its
  sampling, statistics, shapes and Arabic measures, masking of sensitive attributes, personal-data label
  proposals, drift, schedules, file profiles of staged imports and the agent tools.
- Data lineage guide (L5-T10): `docs/lineage.md` describes the graph (nodes, edge kinds and
  confidences, versions and history), the impact report that stops a breaking field change, the walk,
  compare and clean-up routes, hand-documented links, the OpenLineage export and the agent tools.
- Data quality guide (L2-T11): `docs/data-quality.md` describes the six dimensions, measure-only rules,
  targets, incremental and daily scoring, issues with owners and due dates, fixes, alerts, the agent
  tools and the `/api/v1/admin/data/quality` routes, including what is not built yet (accuracy, issue
  sources, the Arabic checks in scoring, fills from a trusted source).
- Breach register intake and deadlines (R5-T2): `attome_compliance::breach::create_from_case` turns a
  security case into a `privacy_breach` (regulator deadline from `core.country`, 72 hours for every
  country pack so far; the case links it), and every open breach with a deadline and no regulator notice
  gets two timers, a warning a day before and one at the deadline, which raise the
  `privacy_breach_deadline` operations alert while a notice is due or late.
- Security detections (Q22-T1, migration 0247): every five minutes the `security_detections` job reads
  new security events and opens one `security_case` per detection: password spray (Q20's own
  detections), impossible travel (two countries within two hours, through `auth.geoip_database`), mass
  export (over 5,000 records in ten minutes, which also opens a privacy breach record with its 72-hour
  deadline when the privacy pack is installed), privilege escalation (a grant to oneself, a grant naming
  `system.admin`, or five grants in ten minutes) and a new device (a user agent unseen for 90 days,
  kept hashed). The `security_cases_open` operations alert fires while any case is open.
- Company walls (U12-T1, platform changeset 0072): an organisation marked `is_company_wall` is a
  company, and a person whose organisations all sit inside walls sees only records whose
  `organization_ref` is inside their companies: `Global` depth is capped to `BusinessUnit` and the
  business-unit set becomes the companies' organisations. Holding `security.cross_company` (or
  `system.admin`) lifts the wall; shares and ownership still cross it. Sign-in now runs one more query
  (Q9-T1's role rules), so the `sign_in` request budget is 11.
- Vendor risk assessments (R14-T1, vendor-supplier pack `0004`): vendors get a risk tier and rating,
  questionnaires are published surveys with scoring rules (bool, choice, multi-choice, number and
  rating questions; unanswered questions earn nothing), and the daily GRC sweep opens an assessment
  for each due vendor, which the survey sends to the vendor's contact, scores the answers into a
  low/medium/high/critical rating and schedules the next one by tier (critical twice a year, high
  yearly, medium every two years, low every three).
- Yakeen identity checks (AJ3-T1): a national ID or iqama and birth date (Hijri year and month for a
  citizen, Gregorian for a resident) answer matched, not matched or not found, and nothing else; a check
  needs the person's consent first, and `identity_verification` (migration 0246, append-only) keeps the
  outcome with that consent and the ID's last four digits, never the register's data. Checked against
  recorded answers; no Yakeen account is wired yet.
- Wathq commercial registration client (AJ4-T1): looks a CR number up (ten digits, Arabic-Indic digits
  accepted) and reads the legal names, status, legal form, city, dates, ISIC activities and contact details;
  `account_patch` maps them onto the CRM `account` fields, and a branch's main CR becomes a
  `proposed_parent_ref` proposal, never a parent link. Checked against recorded answers; no Wathq
  subscription is wired yet.
- SPL National Address client (AJ5-T1): looks an address up by its short address (`RRRD2929`) or as
  typed, reads SPL's answer into standardised parts and coordinates, and maps them onto the library's
  `address` entity, which gains `region`, `latitude` and `longitude` (library-core changeset 0002).
  Checked against recorded answers; no SPL account is wired yet.
- `POST /api/v1/query/run` (S4-T2 to S4-T8): one structured query, as a QuerySpec (`spec`) or its
  SQL-like text (`q`, parsed by the server, never sent to the database as text). Fields through up
  to three lookups (`primary_contact.team.name`), `exists` / `not_exists` over child rows or a
  many-to-many relationship, relative dates, `between`, `not_in`, `mine`, `my_team` and the
  Arabic-aware `text_matches`; or `count`/`sum`/`avg`/`min`/`max`/`count_distinct` grouped by fields
  and date buckets with `having`. Record and field security are inside the SQL, on every joined
  entity too. Rows come as a signed keyset page; `explain` returns the plan's summary instead.
- Outbound metrics and breaker state (AB6-T8): `outbound_calls_total{service,outcome}`,
  `outbound_latency_seconds{service}`, `outbound_retries_total{service}` and
  `outbound_breaker_state{service}` (0 closed, 1 half open, 2 open). While the `ai_model`,
  `object_storage` or `smtp` breaker is open, the capability probe counts that capability as failed;
  each open and close writes a `dependency_breaker_changed` audit event attributed to the system.
- A census test fails when a crate builds its own HTTP client outside `attome_outbound::http`
  (AB6-T11, `tests/outbound_single_layer.rs`).
- Background jobs that run in chunks slow down while the node is busy (AA10-T6): every five seconds
  the server reads the p95 latency of the requests it served since the last look and the read
  replica's lag, and the batch runner waits 0 ms, 200 ms or 1 s before each chunk (p95 under
  100 ms and lag under 5 s; up to 300 ms and 30 s; above). Gauge `background_chunk_delay_ms`.
- OAuth 2.0 for integration systems (Z1-T11): `auth_type` `oauth2_client_credentials` (credential
  `{"client_id", "client_secret"}`) and `oauth2_refresh_token` (plus a first `refresh_token`), with
  the provider's `token_url` and optional `scope` in the system's config. Tokens are stored
  encrypted in `integration_oauth_token` (migration 0202), used while they have more than a minute
  left, and renewed every five minutes when under ten minutes remain; a failed renewal records a
  masked reason, counts `integration_oauth_refresh_failures_total` and logs
  `integration.oauth.refresh_failed`.
- Bulk reassign and bulk share (Q14-T5): `POST /api/v1/admin/security/record-shares/bulk` reassigns
  records to a user or team, or shares them, selected by id (up to 10,000) or by current owner.
  `preview: true` answers the count and the first 50 records; otherwise it starts a background
  batch (progress at `GET /api/v1/jobs/{id}`, cancel at `POST /api/v1/jobs/{id}/cancel`) that works
  500 records at a time, each chunk with one security event naming its records.
- `POST /api/v1/query/execute` answers in MessagePack when the request sends
  `Accept: application/msgpack` (AA7-T7): the same page, with each row an array in the order
  `data.fields` names, so attribute names travel once. JSON stays the default; responses carry
  `Vary: Accept`.
- `docs/metadata-versions.md` (Y8-T13): how a metadata publish reaches every node (the Postgres
  doorbell, the `cache.metadata_poll_interval_secs` safety-net poll, the `registry` readiness flag),
  the `Attome-Metadata-Version` header the web app reloads on, builder pins, and rollback.
- Model catalogue and routing (Z9-T3): `inference.catalogue` lists models with their capabilities,
  context size, price, whether they are self-hosted and the data labels they may receive; the
  router picks the cheapest model that fits a task and may see its content, keeps `secret` content
  on self-hosted models and refuses rather than breaking a rule. Empty by default, which changes
  nothing. `docs/model-servers.md` has the settings.
- File storage backends (Z6-T1): `storage.backend` is `s3` (the default, unchanged), `local` (a
  folder on this machine), `azure` (Azure Blob Storage) or `gcs` (Google Cloud Storage), all through
  the same client. On local disk, upload and download links point at the server's own signed
  `GET/PUT /api/v1/storage/local` route instead of a bucket. The `s3_*` settings are now optional
  when another backend is chosen. `docs/storage.md` has the settings.
- A record read with a matching `If-None-Match` answers `304` from a cached row version instead of a
  database probe (AA7-T8); a write drops the cached version on every node.
- `GET /api/v1/schema/{logicalname}` answers from in-memory metadata and sends an `ETag`; a request
  with a matching `If-None-Match` gets `304 Not Modified` with no body (AA7-T2).
- Users share their own records without admin rights (Q14-T1): `GET/POST /api/v1/{entity}/{id}/shares`
  and `DELETE .../shares/{share_id}`, with the new per-entity `{entity}.share` privilege. A view share
  needs read access to the record and an action share update access, so nobody gives more than they
  hold; every change is a security event.
- Job kinds can cap how many of their jobs run at once across all workers (Z7-T3, migration 0191);
  validation clean-up scans run at most two at a time.
- A flow run replayed after a crash no longer repeats an action step (S9-T5): each module step claims
  its run-and-step key in the idempotency ledger and a replay returns the step's stored result. Jobs and
  flow steps carry that key to outbound calls, and the REST connector sends it as `Idempotency-Key` to
  a system whose configuration sets `"supports_idempotency": true`.
- Rejections and validity per entity (A3-T8): every write a check refuses is logged, in batches
  off the request path, with its rule, field, channel and user (migration 0183); a nightly sweep scores
  each entity by the share of its stored records passing every active check.
  `GET /api/v1/admin/validation/stats` returns both.
- Simulate a check before publishing it (A3-T5): `POST /api/v1/admin/business-rules/{id}/simulate`
  runs the rule over the entity's stored records (up to 10,000) and returns how many it would refuse
  and the first 50 of them. Publishing a rule now queues a full scan that fills its clean-up queue,
  `GET /api/v1/admin/business-rules/{id}/cleanup`: each refused record with its message and owner
  (migration 0182).
- Metric lineage and impact (P10-T1): the lineage graph can point at metrics, not only entities
  (migration 0181). A metric records what it reads (its stored query's entities and the metrics its
  formula uses) and a dashboard widget the metrics it shows, kept current by the catalog lineage
  sweep and backfilled for existing metrics and widgets. `GET /api/v1/metrics/{id}/impact` lists a
  metric's inputs and consumers with counts per kind, a preview of what changing it reaches.
- Master-data settings on entities (L1-T1): `PATCH /api/v1/admin/entities/{id}` takes
  `master_data: {is_master, hub_style}` (hub style `registry`, `consolidation` or `coexistence`) and
  `GET` returns it. A master entity needs a data domain (422 naming `is_master`). The settings are
  stored on `entity_info` (migration 0180) and travel in changesets as the new
  `set_entity_master_data` operation.
- Settings from the command line and for agents (U10-T2): `attome settings list|get <key>|set <key>
  <json> --url <server>` reads and changes settings with the administrator API key in `ATTOME_API_KEY`;
  the agent tools `settings.list` and `settings.set` do the same for administrators, a change waiting
  for a person's approval and written through the settings API itself. A build test fails when a
  registered setting is missing from the console, the API, the CLI or the agent tool.
- Report schedules on the job scheduler (M12-T2): job schedules gain a recurrence-rule kind (an
  RFC 5545 RRULE without `COUNT`, counted from a start time), and each report schedule is now one
  entry of the job schedule ledger (`report-schedule:{id}`), counted from the schedule's creation, so an
  occurrence runs once across all workers and restarts. A rule such as `FREQ=WEEKLY` no longer drifts
  to the time of the last run. The report sweep's own claim is gone.
- Timers that follow a date (M10-T2): a timer whose payload carries `follow` (an attribute, an offset
  in minutes and an optional rule condition) moves when the record's date changes and is cancelled
  when the record is deleted, clears the date or leaves the condition. The `attome-workflow/timer-follow`
  change-feed consumer applies it at the start of every timer sweep.
- Assignment simulation (M11-T2): `attome_workflow::assign::simulate_assignments` replays past records
  with any assignment strategy and reports how they would have been spread, against who got them.
- Component manifests (T3-T3): a `component` metadata kind holds a custom element's tag, its module
  inside a published package, typed properties set by the builder or bound by the host, and its events.
- Record templates (B8-T1): a `record_template` kind holds fixed, expression or prompted values, child
  templates and a condition. Saving and publishing now check a value against its attribute's field type.
- Pages (T2-T1): a `page` kind holds a component tree with view, query or record bindings and events that
  start a flow, run an action or navigate inside the app.
- MFA done at the identity provider counts (Q2-T2): an `oidc.providers` entry gains `mfa_acr_values`
  (the `amr` entries or `acr` value that mean MFA, as the provider presets list them) and
  `trust_idp_mfa` (default `true`). When a verified ID token carries one of the values, the session
  records `mfa` after `fed` in its `amr`, so a policy that requires MFA can accept it without
  Attome's own factor. A provider with no values configured, or `trust_idp_mfa: false`, never counts.
- Flow templates (M6-T1): a `flow_template` metadata kind holds a workflow graph with typed
  parameters (`entity`, `attribute` of an entity parameter, `user`, `users`, `text`, `number`) written
  as `{{name}}` placeholders; `attome_model::kinds::flow_template::instantiate` checks the arguments
  and returns the graph to save as a new flow's draft.
- Recorded model answers for tests (Z9-T7): `FakeModelServer::recorded` answers by the hash of a
  request's messages from a fixture file (`Recordings::load`), tool calls and streamed chunks
  included; an unrecorded request gets a 404 naming its hash. With `ATTOME_TEST_NO_NETWORK=1`, every
  inference call to a host other than loopback is refused, so no test reaches a real model.
- Metadata switch timing (Y8-T10): each node records `metadata_switch_seconds`, the time from a
  metadata version becoming current (a publish, switch or rollback) to the node serving it, on the
  database clock. `GET /api/v1/admin/metadata/versions/{version}/nodes` lists which nodes serve a
  version and when they switched; the `MetadataSwitchSlow` alert fires when the p95 stays above 30 s
  for 10 minutes.
- Publish crash points (Y8-T11): a node that cannot load the current metadata version now reports not
  ready on `/health/ready` until a retry loads it, proven with three publish crash tests in
  `metadata_chaos`.
- Server-rendered pages and sites (E12-T1, E12-T2, E13-T6): publishing a page renders its HTML
  once (Open Graph and X cards, hreflang for its translations, JSON-LD for articles), served by
  `GET /api/v1/content/html` (ETag, 304) and, by host, `GET /api/v1/content/site`; a content space
  can be a site with a domain, theme (`GET /api/v1/content/theme.css`), menu and blog
  (`GET /api/v1/content/rss`), set through `PATCH /api/v1/admin/content/spaces/{id}`.
- Contract comparison (W1-T7): `POST /api/v1/contract/contracts/{id}/compare` queues a word-level,
  section-by-section diff of two versions and flags clauses unlike the library's standard and
  fallbacks; the result is stored on the `contract_comparison` record.
- Org chart drafts (D23-T10): `POST /api/v1/sales/accounts/{id}/org-chart/propose` and
  `POST /api/v1/sales/orgchart-drafts/{id}/decide`, and the agent tools `sales.orgchart.read`,
  `sales.committee.read`, `sales.coverage.gaps`, `sales.orgchart.propose`.
- Journeys (E8-T5, E8-T8): entry sources (list joins, events, dates including Hijri, list at a
  time) start live journeys; publishing a journey version can move waiting people to it.
- Metric members (P9-T5): a query metric with dimensions stores a snapshot per member beside the
  total; `GET /api/v1/metrics/{id}/snapshots?dimension_attribute=` lists them.

- Power dialer documented (D21-T14, `docs/dialer.md`): the call list routes
  `POST /api/v1/sales/call-lists/{id}/build`, `/claim`, `/dial` and `/voicemail`, and
  `POST /api/v1/sales/call-list-members/{id}/outcome` and `/skip`; what is off until set up, and that
  no calling hours ship (a country without a `calling_hours` row cannot be called). The per-person
  calling metrics now count each call for the person who made it (sales pack changeset 0022).
- Deal committee and org chart export (D23-T7, D23-T9): `GET /api/v1/sales/opportunities/{id}/committee-map`
  answers a deal's contacts with their roles (influence and attitude only through the Deal Attitude
  profile), influence links, the stage's required roles and the coverage gaps;
  `POST /api/v1/sales/accounts/{id}/org-chart/export` queues a PDF of the account's people (202, the
  docgen render id).
- Email deliverability (E6-T10, E6-T13): `POST /api/v1/marketing/precheck` scores a message before it
  is sent; `GET /api/v1/marketing/deliverability/overview` gives the dashboard's figures; the daily
  alerts notify the marketing owner role and administrators. Marketing > Deliverability shows the
  dashboard.
- Page redirects and Arabic paths (E13-T5): changing a page's `url_path` keeps the old path working —
  `GET /api/v1/content/view`, `/content/delivery` and `/content/internal` answer an old path with 301 and a
  `Location` naming the page's current path (percent-encoded), only for a published page the caller's
  audience may read. With `content.seo_arabic_paths` on, an Arabic page or translation may use Arabic
  letters in its path.
- Tracking collection (E14-T5, E14-T6): `POST /api/v1/track/collect` takes the script's batches
  (`text/plain` JSON, at most 50 events and 32 KB), rate-limits per visitor and per truncated
  address, drops unknown or disabled sites and foreign origins with the same 204, and answers 202
  after queuing one `marketing_web_event_batch` job; it writes no event on the request path and never
  queues a full IP (IPv4 /24, IPv6 /48) or the user agent (only its class). The job drops crawlers,
  staff sessions and office networks, writes each event once (re-running a batch changes nothing) and
  keeps a session's first landing page, UTM values and click ids.
- Website tracking script (E14-T4): `GET /api/v1/track/script.js?site=` serves the script (under 10 KB
  gzipped, cached a day) for an enabled tracked site when `marketing.tracking` is on. It sends nothing
  before analytics consent, stays anonymous under Global Privacy Control, uses only first-party
  cookies (`atm_vid`, `atm_sid`), batches page views (with UTM and click ids) and, when custom events
  are on, `window.attome.track` events to the deployment, and never fingerprints.
- Page search settings and structured data (E13-T4): `attome_content::seo` reads and writes a page's
  title, description, canonical, robots flags and Open Graph card at its row version (409 on a stale
  one), fills empty ones from the page (title, first paragraph, base URL plus path), and builds and
  checks schema.org JSON-LD for organizations, breadcrumbs, articles, FAQs, events, products, job
  postings and local businesses.
- Dynamic email blocks (E25-T1): an email design's `dynamic` block holds variants (a rule condition over
  the recipient and/or a list they must be in) and a default; `attome_marketing::dynamic_blocks::resolve`
  picks the first match per recipient and reports the choice, the renderer refuses an unresolved block,
  and `POST /api/v1/marketing/emails/preview` shows a design as one contact or lead.
- Live segments (E7-T6): a segment list with `refresh_mode = live` is re-checked every five seconds for
  only the people a change-feed batch touched (the record, or the target records whose lookup points
  at it), as its owner, with one membership event per change (reason `live`). Its query may read only
  its target, consent and entities one lookup away (from the published version's relations); others
  stay on the scheduled refresh.
- Journey storage (E8-T3): `workflow_definition.kind` (`flow`, `journey`, `nurture`; existing ones are
  flows) and the journey enrolment, node-count, message-log and block tables (migration 0168); the
  marketing pack's `marketing_journey` settings entity (pack changeset 0007), whose status only the
  journey engine moves.
- Workflow step seam (E8-T1): engines register workflow step handlers and kind guards on the
  `EngineSystem` builder (`attome_core::workflow_step`).
- Profile events (E23-T1): `profile_event` (migration 0167), monthly partitions kept ahead by the
  partition job, indexed by contact and by anonymous id; the daily `profile_event_retention` job drops
  months older than `marketing.profile_event_retention_months` (default 13).
- Marketing forms (E10-T1): the marketing pack's `marketing_form` (target lead or contact, field map,
  consent purposes, UTM capture, publishing) and `marketing_form_submission` (pack changeset 0006);
  the public `POST /api/v1/marketing/forms/{id}/submit` maps the fields, finds the person by email or
  creates them, records each ticked consent in the ledger with the form as proof, and keeps the UTM
  tags — filed as `marketing.form_intake.user` (empty: no submissions), rate-limited, with the
  deployment's challenge.
- Deliverability agent tools (E6-T12): `deliverability.explain` and `deliverability.propose_segment`,
  read-only, marketing module, `marketing_deliverability_policy.read`.
- Static list operations (E7-T5): `POST /api/v1/marketing/lists/{id}/members` and `/members/remove`
  (at most 1,000 readable people, membership events and audit), `POST /api/v1/marketing/lists/{id}/imports`
  (a CSV document of emails or ids, run by the `marketing_list_import` job with its progress at
  `GET .../imports/{import_id}`) and `POST .../imports/{import_id}/undo` (removes exactly that import's
  members within seven days). Segment lists refuse all of them. Migration 0166.
- Deliverability routes (E6-T11): `GET /api/v1/marketing/deliverability/daily` (paged rollup),
  `GET /api/v1/marketing/deliverability/sends/{send_id}`, `GET /api/v1/marketing/deliverability/dmarc`
  and `POST /api/v1/marketing/deliverability/dmarc/upload` (administrators; the report file as the
  body, 20 MB), and `POST /api/v1/marketing/address-check` (60 a minute per person).
- Deliverability rollup (E6-T4): the hourly `deliverability_rollup` job recomputes today's and
  yesterday's `marketing_deliverability_daily` (migration 0165) — sent, delivered, bounced, opened,
  clicked and complaints per sending domain, mailbox provider and campaign — from email
  `communication_event` rows and complaint suppressions, replacing the day's rows in one transaction.
- DMARC reports (E6-T7): `attome_marketing::dmarc` parses aggregate reports from XML, `.gz` or `.zip`
  (20 MB cap, no document type declarations), stores each reporter's report once
  (`marketing_dmarc_report`/`marketing_dmarc_record`, migration 0164) and summarises SPF and DKIM per
  sending source, naming the sources that fail both. Reading reports from a mailbox waits for
  attachment fetching in the mail readers.
- SMS campaigns (E16-T1): `POST /api/v1/marketing/lists/{id}/sms/estimate` answers who can be texted
  (a phone and SMS consent for the purpose), the encoding, segments and cost
  (`marketing.sms_price_per_segment`); `POST /api/v1/marketing/lists/{id}/sms/send` fixes the
  recipients (refusing an estimate grown past `expected_cost`) and the `sms_campaign` job sends them
  in batches, holding each until `marketing.sms_quiet_hours` end in the recipient's country, and
  re-checking consent before each message. Migration 0163.
- Marketing calendar (E29-T1): `/xrm/marketing/calendar` shows a month of campaign starts and ends and
  marketing events, and each running campaign's budget against actual (its own budget, finance
  budget lines naming it in `campaign_code` as planned, and their actuals).
- Note replies are records (C1-T1): a reply is a `note_reply` on the note's parent record (read only
  by someone who can read that record), with its own files, so replying no longer rewrites the note
  and two people replying at once both land. At boot, replies still held in a note's `replies` JSON
  move to `note_reply` records (text, author, time and attachments kept; a list that is not JSON
  stays on the note). `note.replies` is no longer written and goes in a later release.
- Case summaries (G1-T3): two minutes after a case's thread goes quiet, the `case_summary` job runs
  `record.summarize` for the case as its assignee (through the AI gate, read ceiling, the assignee's
  own grants and budget), so the workspace's new Summary panel opens on a ready summary.
- Shared mailboxes (J2-T2): every two minutes the `inbound_mail` job reads each active
  `kind = "mailbox"` integration system and routes each message once: onto the case it threads to,
  else by the mailbox's `config.routing` (`create`: `case`, `lead` or `none`; `unknown_sender`:
  `create` or `ignore`), as the system's service principal. Automatic, bulk and our own mail is
  skipped and each sender is limited to 20 routed messages an hour. Migration 0162 adds
  `inbound_mail_state` and `inbound_mail_message` (where each message went, or why not).
- Service desk presence (G5-T3): each person sets `service.presence` (available, busy, away) from the
  workspace header; round-robin and least-loaded queues route new work only to available members.
  `POST /api/v1/service/viewing` records that the caller has a record open (a two-minute Redis
  heartbeat) and answers who else is viewing it; the workspace shows them on each case.
- Case email threading (G1-T2): `attome_service::email_threading` joins an inbound email to its case by
  the `[Case #N]` subject token (merged numbers included), its reply headers, or its sender's open case
  updated within `service.email_thread_days` days (default 7).
- Email address checks (E6-T6): contacts and leads refuse an email address with a syntax error;
  internationalised addresses are accepted.
- Subscriptions (F3-T5, F3-T6): `/api/v1/billing/subscriptions` creates a subscription by hand or from
  an accepted quote, reads it as of a date (`?as_of=`), amends it from a date (closing and opening
  dated segments, with a planned proration charge or credit for the rest of the period), reverses an
  amendment nothing has invoiced, cancels (at term end or on a date; `subscription.cancel`), pauses
  and resumes. A new price needs `subscription.amend_price`. Each change holds a per-subscription
  lock (409 for a second one at the same time) and emits `billing.subscription.*` change events.
- Reporting lines (D23-T4): a contact's `reports_to` and `dotted_line_ref` change only through
  `PUT /api/v1/sales/contacts/{id}/manager` (If-Match), which keeps the manager in the contact's
  account or group and refuses loops; the answer names the previous manager for undo.
- Plays (D26-T2): `GET /api/v1/sales/opportunities/{id}/plays` lists the playbooks whose condition
  holds for the deal, and the opportunity form shows them.
- Dialer (D21-T7): `POST /api/v1/sales/call-list-members/{id}/skip` passes over a claimed member.
- Contract drafting (W1-T6): `POST /api/v1/contract/contracts/{id}/draft` adds the contract's next
  version and queues a render of its type's draft template (`contract_type.draft_template_ref`, a
  document template) as the caller, in the contract's `language`, with the clauses chosen for it
  (`contract_clause`); the document is attached to the new version. A document render may now name
  the record its document is attached to (migration 0160).
- Contracts from the business (W1-T13): an accepted quote or a confirmed order drafts one sales
  contract, and each contract type gets an intake offering whose requests draft a contract of that
  type (`ContractLinkSweep`, every quarter hour; `contract.source_kind` and `source_id`).
- Contract security (W1-T14): Contract Manager, Legal, Contract Requester and Contract Viewer roles;
  confidential contracts are read by Legal only; contract value, terms and clause text sit behind
  the Contract terms field profile; a review retention rule starts at each contract's end date.
- Browser push and sharing into Attome (B19-T2): a person turns on browser notifications from the
  notification panel; a push opens its record when tapped, and the installed app's icon shows the
  unread count. Files shared from another app on the device land on `/xrm/share` and are saved as
  documents in the Shared folder of the person's own record. A push to a browser is now sent in the
  shape the app's service worker shows.
- My timesheet (V3-T1, `/xrm/project/timesheet/week`): the person's week as a grid of work items by
  day, with days on approved leave marked and closed, totals, and Submit for approval.
- Admin console (U10-T3, `/xrm/admin/console`): settings and admin screens by area, one search over
  both (setting descriptions in English and Arabic), and each setting's change history.
  `GET /api/v1/admin/settings` items gain `id`, the stored row a value comes from (`null` while the
  default applies), whose audit trail is the setting's history.
- Identity provider presets (Q2-T1, `attome_auth::oidc_presets`): Entra ID, Okta, AD FS and Keycloak
  reached through an OpenID Connect broker, each with its issuer URL shape, email and groups claims,
  the claim values that mean MFA was done, and whether a forced sign-in reaches the provider.
- Metadata versions (Y8-T4): every publish records the deployment's next metadata version (its cooked
  manifest kept as an artefact), and `POST /api/v1/admin/metadata/versions/{version}/switch` and
  `POST /api/v1/admin/metadata/rollback` move the current version without cooking anything. Every node
  follows the move on its next metadata catch-up and records it in `metadata_node_switch`.
- Save conflicts on the record form (A16-T3): a save that someone else's change overtook opens a dialog
  listing each attribute they changed, with your value and theirs, to keep or take per attribute;
  nothing typed is lost. The form now sends only the attributes it changed, with
  `If-Match-Merge: attributes`, so a save merges over other people's changes to other attributes and
  says which. `If-Match-Merge` is allowed through CORS and ignored on server-to-server requests.
- Cache numbers and purge (Z3-T9): `GET /api/v1/admin/caches` lists each declared cache on this node
  with entries, hits, misses, evictions and hit rate; `POST /api/v1/admin/caches/{name}/purge` drops one
  key or everything on every node (audited). Metrics `cache_requests_total`, `cache_evictions_total`
  and `cache_entries`.
- Admin > Caches (Z3-T10, `/xrm/admin/caches`): each cache's entries, hit rate and evictions on the
  server that answered, and a purge of one key or the whole cache after a confirmation, in English
  and Arabic. No cached value is shown.
- Record types on the New button (A27-T4): `GET /api/v1/{entity}/record-types` lists the types the
  caller may create, their default first; with several, the New button offers each, and the form opens
  with the chosen type.
- Option set merge (A5-T2): `POST /api/v1/admin/model/option_set/{id}/merge` retires one value,
  publishes the set and moves every record holding it to another value in a background job, through
  the ordinary update path (audited, in each record's history).
- Secret inventory and configuration history screens (Z1-T14), in English and Arabic, at
  `/xrm/admin/secrets` and `/xrm/admin/config-starts`, with their sidebar entries.
- My background work (M12-T4): `GET /api/v1/jobs` lists the batch jobs a person started, newest
  first, and the profile menu opens a page showing their progress with Cancel for a running one.
- Pending timers (M10-T4): `GET /api/v1/{entity}/{id}/timers` lists what is waiting to happen to a
  record and when (shown on the record form), and `GET /api/v1/admin/timers` every pending timer for
  administrators (`/xrm/admin/timers`).
- Installable app (B19-T1): a web manifest and a service worker cache the app shell and the
  hash-named render plans; a new version downloads in the background and a notice offers to reload.
- Every failing field under its field (A3-T7, part): when a save is refused with several field
  failures at once, the record form shows each under its field, in Arabic or English by the failure's
  code.
- Offline search (B18-T11): the records on a device can be searched without a network, by prefix
  and with light fuzzy matching; Arabic matches however it was typed (diacritics ignored, alef forms,
  ta marbuta and alef maqsura unified). The index is rebuilt after each sync pull (MiniSearch 7.2.0).
- Opportunity lines are documented for builders and administrators (D6-T14, `docs/opportunity-lines.md`):
  the flags, pricing order, how the deal's amount follows its lines, schedules, quote sync and undo.
- Share an attachment by link (B3-T3): the K1 expiring, password-protected file links cover record
  attachments, proven end to end.
- Developer tooling: per-request SQL and Redis call budgets for key requests
  (`crates/apps/attome/tests/request_counts.json`, AA14-T3); `attome_testkit::jobs` runs a job at
  once and moves schedule time with a fake clock (Z7-T7); `attome_inference::adapter::ModelAdapter`
  puts model providers behind one trait (Z9-T1).
- The developer guide explains concurrent edits (A16-T8), in English and Arabic: the
  `409 version_conflict` body (`current_version`, and `current_state` with `changed_attributes` and
  `hidden_changes`) and the `If-Match-Merge: attributes` header with its `merged_over` answer, with
  an example request and response.
- Territory realignment (D13-T3): `POST /api/v1/sales/territories/realign/preview` lists the accounts
  whose rule-made territory would change. `POST /api/v1/sales/territories/realign` queues the
  `territory_realign` job, which applies the changes in batches through the generic write path,
  leaving manual links alone.
- Dialer calls through J6 (D21-T6): `POST /api/v1/sales/call-lists/{id}/dial` rings the agent's
  phone and then the customer through the voice system. The customer sees the caller ID the
  caller ID rules choose for their country, and only ever a number the system owns.
  `POST /api/v1/sales/call-lists/{id}/voicemail` drops a recorded message into the agent's call when
  the list allows voicemail (Twilio). Migration 0148 records the chosen caller ID on the call.
- Online quote acceptance (D9-T3): a sent quote's guest link
  (`POST /api/v1/sales/quotes/{id}/guest-link`) opens `/quote/{token}`, where the customer reviews
  the quote and accepts or rejects it with their name. The link is bound to the quote's version and
  expires (30 days by default, never after the quote does). A decided quote is locked by the sales
  pack's new `quote_locked_after_decision` rule (pack changeset 0019).
- Email capture (D15-T2): emails in a connected Microsoft 365 or Gmail mailbox that involve known
  contacts or leads are captured once each and appear on the timelines of every matching contact,
  lead and open opportunity of their accounts. Private, automatic and bulk mail is skipped, as are
  addresses at excluded domains (`mail_capture.excluded_domains`). People can turn capture off
  (`mail_capture.enabled`). Migration 0147.
- Mailbox readers (J2-T1): a `mailbox` integration system reads IMAP (over TLS), Microsoft 365
  (Graph delta) or Gmail (history) mailboxes incrementally, each message once, through the
  connector's `pull`. Two new Rust dependencies, `async-imap` and `mail-parser`, both pure Rust.
- Browser softphone (J6-T2): with a Twilio voice system that has an API key, a TwiML app and the
  SDK's address, agents take and place calls in the browser. An incoming call pops the caller's
  record. `tel:` links on a record call through the softphone (or ring the agent's own phone when
  there is no softphone). New routes: `GET /api/v1/voice/softphone` and `GET /api/v1/voice/lookup`,
  plus `POST /api/v1/voice/twilio/{key}/client` for the TwiML app. `POST /api/v1/voice/calls` takes
  `mode`.
- Call recordings and outcomes (J6-T3): when a call ends, whoever placed it is asked for its
  outcome in the app. Its recording is fetched from the provider (only from Twilio's API host or the
  PBX's own address), stored as a document on the call through the upload pipeline and virus scan,
  and sent to transcription (the `voice_recording` job). Uploads now accept audio: MP3, WAV, Ogg and
  M4A.
- Calls (J6-T1): with a Twilio Voice or Asterisk voice system, `POST /api/v1/voice/calls` rings the
  caller's own phone (personal setting `voice.agent_number`) and then the customer, logging a phone
  call on the record. Calls to the Twilio number or reported by the PBX open a phone call on the
  matching contact. Ringing, answer, hang-up and the recording link update the call as they happen;
  a missed call is noted. Migration 0146.
- Social channels (J8-T1): Messenger messages, Instagram messages and comments, and Facebook page
  comments arrive through Meta's signed webhook (`/api/v1/social/meta/{key}`). New Google Business
  Profile reviews are read every 15 minutes. Each one becomes an inbound communication (new
  channels `messenger`, `instagram`, `facebook` and `google_review`). Staff answer them with
  `POST /api/v1/social/replies`, which sends through the provider and records the reply in the same
  thread.
- Booking links (D20-T2): a booking page (sales pack, `booking_page`) gives prospects a public
  link, `/book/{slug}`, listing the times someone on its team is free. Those times respect working
  hours, holidays and absences, Attome meetings, and the person's connected calendar. A booking goes
  round robin to a free member, becomes a meeting activity on the matching contact or lead (or a new
  lead) and lands in their calendar. The prospect gets an email with a signed link to reschedule or
  cancel. New public routes under `/api/v1/booking/`, migration 0145.
- Calendar sync (D15-T3): meeting activities a person owns sync both ways with the Microsoft 365
  or Google calendar they connected (D15-T1), every five minutes (the `calendar_sync` job,
  migration 0144). When both sides changed, the later edit wins and the other side's values are
  kept in `calendar_sync_conflict`; an event deleted in the calendar cancels the meeting.
- Video meetings on activities (J7-T2): a "Video meeting" activity creates a Teams, Meet, Zoom or
  Jitsi meeting and shows a Join button from 15 minutes before it starts.
- Offline use (B17-T4, B18-T4, B18-T5, B18-T12): `POST /api/v1/devices`, `GET /api/v1/devices/me/{id}`
  and `POST .../wiped` for the app; `GET /api/v1/offline/profile` (metadata and rules, never a
  sensitive attribute), `POST /api/v1/offline/pull` (records through the profile's stored query,
  with removals) and `POST /api/v1/offline/push` (queued changes, once each, merged per field); `GET /api/v1/admin/devices` with each device's sync state,
  `POST /api/v1/admin/devices/{id}/wipe` and `POST .../offline-refresh`. See
  [docs/offline.md](docs/offline.md).
- Scanning (B16-T5, B16-T8, B16-T13): `GET /api/v1/scan/find` finds the records a scanned value
  belongs to among scan-enabled fields, under the caller's permissions; `POST /api/v1/scan/act` runs
  a scan action (open, start its flow at a `scan` trigger, or set a field) with one audit event,
  behind the `scan.actions_enabled` flag. Agents get `scan.lookup` and `code.generate`. See
  [docs/scanning.md](docs/scanning.md).
- Batch document generation (K3-T3): `POST /api/v1/docgen/templates/{id}/render-batch` renders a
  template for up to 500 records, one render job each (attached to its record when the template names
  a field), and `GET /api/v1/docgen/batches/{batch_id}` counts them pending, running, completed,
  failed and attached (migration 0129).
- Page audiences and preview links (K5-T2): a content page is `public` or `internal`
  (`PUT /api/v1/admin/content/pages/{id}/audience`, migration 0128). The public view and delivery
  routes answer an internal page with the same 404 as a missing one; signed-in people read it at
  `GET /api/v1/content/internal`. `POST .../preview-link` makes a signed link (1 minute to 7 days) to
  the page's draft, opened at `GET /api/v1/content/preview?token=` without signing in.
- Headless delivery (K5-T3): `GET /api/v1/content/delivery?space=&path=` serves a published page's
  latest version (title, SEO text, blocks) as JSON without signing in, with an ETag naming the page and
  version so a client revalidates with `If-None-Match` and gets 304 until the next publish.
- Guided tours (B14-T1): a `tour` metadata kind (title, app route, roles, whether it starts by itself,
  and steps with a CSS selector and English/Arabic text, edited like any other kind and by agents as
  `model.tour.*`). `GET /api/v1/model/tours` gives a signed-in person the published tours for their
  roles. The web app starts a route's tour once per person (remembered in the personal setting
  `core.tours_seen`), highlights each step's element with a bubble in the page language, and offers
  "Show this page's tour" in the profile menu.
- Documentation site (AC9-T1): `node scripts/docs-build.mjs` builds static HTML from `docs/` in
  English and Arabic (right to left, `docs/ar/`, untranslated pages marked) with an API reference
  generated from `openapi.json`, one folder per version. No dependencies beyond Node.
- Anonymous service requests (G2-T1): `POST /api/v1/service-portal/offerings/{id}/requests` files a
  request on a public offering from a web form without signing in, off by default: the offering must
  be in `service.anonymous_intake.offerings` and `service.anonymous_intake.user` must name the service
  account requests are filed as. Five requests a minute per address and sixty per offering; the
  deployment's challenge (proof-of-work or CAPTCHA) when one is configured. The answer is the status
  token for `GET /api/v1/service-portal/status`. `/embed/service-intake.js` puts the form on another
  site in a shadow root (Arabic or English, solves proof-of-work); that site's origin goes in
  `cors.allowed_origins`.
- Page versions (K5-T1): every publish of a content page (by hand, by its schedule, or approved)
  keeps a numbered version (migration 0126). `GET /api/v1/admin/content/pages/{id}/versions`,
  `.../versions/{number}`, `.../versions/compare?from=&to=` (title, SEO and each block added,
  removed, changed or moved) and `POST .../versions/{number}/restore` (the old version becomes the
  draft and is published as a new version naming it). A space with `require_approval` sends every
  publish and restore through the approval engine (`content.page_publish`); scheduled publishing does
  not apply in such a space.
- Document templates in the template language (K3-T1): document generation renders a template with
  Z13 (`{{ total | currency('SAR') }}`, `hijri`, `date`, `number`, `{% if %}`, `{% for line in
  invoice_line limit 100 %}` over related records, `{% dir %}`) in the record's own `language` or the
  deployment's, before PDF conversion. Related lists hold only the child records and fields the
  requesting user may read. `{{ zatca_qr }}` is the ZATCA simplified-invoice QR (an SVG `data:` URI
  for `<img src>`) from `billing.seller_name`, `billing.seller_vat_number` and the record's
  `grand_total` and `vat_total`.
- Retention rules (R3-T1): `GET`/`POST /api/v1/admin/retention/rules` and `PUT`/`DELETE
  /api/v1/admin/retention/rules/{id}` (administrators, Configuration audit events) keep rules per
  entity and category: a filter condition, the date the period starts from (`created_at`,
  `modified_at` or a date attribute such as a closed date or contract end), the period in days and
  the action (`purge`, `archive` or `review`). The daily retention sweep proposes every live record
  past its rule's period (`rule_purge`, `rule_archive`, `rule_review`, migration 0125), never one
  under a legal hold. An approved review keeps the record; an approved purge or archive deletes it
  as the approver (audited, into the recycle bin) and then purges or archives it.
- First-run region setup (X12-T3): `GET`/`POST /api/v1/admin/setup/region` (administrators) list the
  countries the regions pack presets and set the deployment up for one: the pack is installed (the
  same idempotent path as `attome init --pack regions`) and the deployment's `core.country` (new),
  `core.locale`, `core.time_zone` and `core.calendar` are set. The web app's wizard
  (`/xrm/admin/first-run`, Arabic by default) asks for country, language and calendar, and an
  administrator sees a prompt leading to it until a country is set.
- Alert runbooks (AB10-T3): every alert in `observability/alerts.yml` and `builtin-alerts.json` has
  its own `observability/runbooks/<Alert>.md` (meaning, checks, fix, escalation), and every rule
  links to its file. Placeholders are filled with the deployment's addresses (never a secret): a
  firing built-in alert's email and webhook message carry the filled runbook, and
  `attome runbook <Alert>` prints it. `observability/RUNBOOK.md` is now the index.
- Chunked batch jobs (Z7-T4): a long job runs in chunks, each committed with its checkpoint and
  progress (`job_batch`, migration 0124), so a job killed mid-way resumes after its last committed
  chunk. `GET /api/v1/jobs/{id}` shows its status and progress and `POST /api/v1/jobs/{id}/cancel`
  stops it after the current chunk, for the person who started it or an administrator.
- The portal cache is two declared caches (Z3-T8), `attome-portal:portal` and `attome-portal:plan`,
  listed in `/api/v1/admin/caches`. Same TTL, capacity and keys; a generic write of a portal record
  now also drops its cached entry through the change feed.
- Calendar schedules (Z7-T2): a scheduled job can run on a five-field cron expression, once at an
  instant, on a Hijri day of each month or on every working day of a business calendar, each in a
  chosen time zone (`attome_jobs::schedule::Schedule`, claimed by `schedule::tick_at` once per slot
  across workers). A wall time skipped by a daylight-saving change runs one hour on; a repeated one
  runs once. Migration 0123 adds `job_schedule.schedule`.
- Secret inventory (Z1-T8): `GET /api/v1/admin/secrets` lists every secret the configuration holds by
  path, with the features that use it, its key ids, the active one, since when it has been active and
  its age, and never a value. Each start records them in `secret_inventory` (migration 0120). A daily
  job tells administrators about a secret older than `security.secret_max_age_days` (default 365,
  `0` off), at most once every 30 days per secret.
- Change-feed cache invalidation (Z3-T5): a `TieredCache` value read with `get_or_load_depending` is
  recorded under the entities and records it came from, and every node drops it within about a second
  of a write to one of them, by reading the entity change feed (no Redis needed); a record write also
  rings `attome-cache:invalidate` so nodes read at once.
- Automatic merge of a stale update (A16-T2): `PATCH /api/v1/{entity}/{id}` with
  `If-Match-Merge: attributes` and an `If-Match` version that is out of date is applied at the current
  version when none of the attributes it sends changed since that version, and answers 200 with
  `merged_over` (the attributes others changed; `merged_hidden` counts those the caller cannot read).
  An overlap, or a version the record's change history cannot account for, is the usual 409. Change
  events of generic updates now carry the row version they wrote (migration 0121).
- Job chains and fan-out (Z7-T5): a registered job can name the job to run after it
  (`RegisteredJob::then`), and `attome_jobs::chain::fan_out` runs several jobs in parallel and a final
  one once all have succeeded. Each follow-up is enqueued at most once even when a job is retried
  (`job_chain_step`, `job_group`, migration 0122).
- Job types registered at run time (Z7-T1): `attome_jobs::JobRegistry` maps a job name to its
  declaration (`JobType`: payload version, lane, priority, attempts, per-node concurrency cap) and
  handler, and `EngineJob::Registered` carries `{name, version, payload}`, so an engine adds a job
  with `attome_core::jobs::JOB_TYPES.register(...)` instead of a new enum variant. A job naming a
  type the worker does not have fails with `unknown_job_type` and ends in the dead letters; one
  written by a newer payload version fails with `newer_job_version` until the node is upgraded.
- `Server-Timing` response header (AA1-T5): `mw`, `auth`, `perm`, `db`, `app` and `ext` durations in
  milliseconds, phase names only. `observability.server_timing` says who gets it: `dev` (the
  default; every response, with `APP_ENV=debug` only), `admins` (responses to administrators) or
  `off`. While it can be sent, sqlx's per-statement debug events are enabled for the timing layer
  (log output is unchanged), which costs a little on every query.
- Configuration schema (Z1-T4): `config.schema.json` (JSON Schema, derived from the typed sections
  with `schemars`; secrets are `writeOnly` and carry no default) and `docs/config-reference.md` (one
  table per section: key, type, default, secret, description). Both are generated by
  `attome-config`'s `config_schema` test, which fails when a section changes without them; rewrite
  them with `ATTOME_WRITE_CONFIG_SCHEMA=1`.
- Changing a record's type (A27-T3): `POST /api/v1/{entity}/{id}/change-type?preview=true` lists the attributes
  holding a value the new type's form does not show and the stage a record of that type starts in; without
  `preview` it changes the type through the ordinary audited update (`row_version` required), clearing only
  the attributes named in `clear`.
- Record types per role (A27-T2): a record type may name the roles that may create it (`roles`) and the roles
  it is the default for (`default_for_roles`). A create that names no type gets its role's default, else the
  entity's default, and the type's `defaults` fill fields left out; a type the caller's roles may not use
  answers 403, and an unknown one 422.
- Record types (A27-T1): a `record_type` metadata kind (entity, code, English and Arabic labels, form, stage
  process, default values, a default flag). Publishing an entity's first type gives its table a nullable
  `record_type` text attribute, without rewriting existing rows: an empty type means the entity's default.
- A safe-SQL census (Z2-T11): `crates/apps/attome/tests/safe_sql_census.rs` finds every `format!` that builds an
  SQL statement with an argument other than `quote_ident(...)`, a constant or a number. Today's 335, in 104
  files, are baselined per file in `safe_sql_census.json`; the counts may only fall.
- The middleware order is pinned (Z5-T1): `attome_server::app::PIPELINE_ORDER` names the layers outermost
  first. A debug build with `app.debug_pipeline_trace` adds `x-attome-layers` to every response, and
  `middleware_pipeline.rs` checks the two match. New tests prove the size, rate, CSRF and authentication
  rejections answer without reading the request body.
- The release gate requires a version adapter for every breaking change (S8-T5): the OpenAPI document
  publishes `x-api-version` and the adapter chain as `x-version-adapters`, `attome release --check` fails on a
  break no adapter step covers, and `attome release --tag` writes `docs/api-versions/v{version}.md` listing
  every break and its adapter.
- The OpenAPI document describes outbound webhooks (S2-T12): a top-level `webhooks.entityChanged` with the
  `WebhookPayload` body, the `X-Attome-Signature` header (HMAC-SHA256 over `<t>.<body>`), the
  `Idempotency-Key` header and the retry schedule.
- Decrypted secrets cannot be printed (Q18-T5): `attome_auth::envelope::decrypt` and `decrypt_bound` return
  `attome_types::secret::SecretString`, whose `Debug` prints `[redacted]` and which has no `Display` or
  `Serialize`; the buffer is zeroed on drop. Reading it is `expose_secret()` or `into_exposed()`.
- Second administrator for an administrator's MFA reset (Q5-T8): `POST /api/v1/admin/security/users/{id}/mfa/reset`
  now needs a fresh step-up (`admin_mfa_reset`); resetting an administrator's factor answers `202` with an
  approval request (`security.mfa_reset_admin`) that a second administrator approves. The person is emailed
  either way.
- Limits you can see (AA9-T6): `GET /api/v1/admin/limits` lists every limit with its value in
  force, default, floor, ceiling and last week's hits and peak; `GET /api/v1/limits/me` tells any
  caller the limits that apply to them, with the requests left this minute per rate class. A
  runtime limit is changed through `PUT /api/v1/admin/settings/limits.{key}`.
- Audit inclusion proofs and evidence packs (Q16-T3): `GET /api/v1/admin/audit/events/{id}/proof`
  returns an event's Merkle path to its sealed batch's signed root, with the signature, the
  signing key's public half and the anchor key. `POST /api/v1/admin/audit/evidence-packs` (audited
  as a download) returns every sealed event of a time range or one record, at most 2,000, with
  their proofs, the public keys and the steps to verify them offline.
- Index-backed `contains` filters on large tables (AA4-T5): a filterable text attribute gets a
  trigram (GIN, `pg_trgm`) index, built `CONCURRENTLY` by the index-build job, once its table's
  estimated row count reaches `query.trigram_index_min_rows` (default 100,000). A daily
  `TrigramIndexSweep` job queues the builds for tables that have grown past the threshold.
- Service limits per deployment profile (Y5-T3): `attome service install --profile solo|team|ha|scale`
  (default `solo`; `none` sets no limit) caps the service: `MemoryHigh`, `MemoryMax` and `CPUQuota`
  in the systemd unit, a Job Object memory limit for the Windows service. The values per profile
  are in `docs/limits.md`.
- Error titles in the caller's language (Z14-T3): every error code has an English and an Arabic
  message (`attome_types::error_messages`). An error response's `title` is the code's message,
  in Arabic with `Content-Language: ar` when `Accept-Language` prefers Arabic, else in English;
  `code`, `error` and `detail` are unchanged.
- Runtime limit settings (AA9-T3): `limits.bulk.max_records_per_request` and
  `limits.query.timeout_ms.{interactive,report,export}` are deployment settings in the catalogue
  (Operations area). A stored value takes effect without a restart; with none stored the boot
  configuration (or the code default) applies, so nothing changes until an operator sets one.
- `GET /.well-known/jwks.json` publishes the public halves of the Ed25519 token-signing keys
  (Z4-T4) as a JSON Web Key Set, public and cacheable for five minutes, so another service can
  verify EdDSA tokens without a shared secret. It is empty while signing stays HS256.
- `POST /api/v1/query/execute` answers a query over one entity with a weak `ETag` (AA7-T3): a
  hash of the request, the caller and their permission set, the stored query's definition and the
  change feed's newest position. A request whose `If-None-Match` names it gets `304 Not Modified`
  without the query running, but only after the same privilege and entity-read checks the query
  itself applies. Custom queries over several entities, `include_total` requests and callers whose
  rows are filtered record by record (a share or ownership change is not in the hash) carry no ETag
  (AA7-T12).
- Priority load shedding (AB5-T7): reports, exports and AI calls each hold a number of slots
  (`shed.permits`); while more than `shed.interactive_high_water` interactive requests are in
  flight, each of those classes runs one request at a time, and a request that cannot get a slot
  within two seconds is refused with 503 `overloaded` and `Retry-After: 5`. Counted in
  `requests_shed_total`.
- Configuration fingerprints (Z1-T7): every node start records a SHA-256 fingerprint of its loaded
  configuration with secrets masked (`config_start`, migration 0118);
  `GET /api/v1/admin/config/starts` lists starts and `/starts/diff?a=&b=` names the keys that
  changed between two. Secret values are never stored: a secret-looking key shows only whether it
  is set, and a password inside a URL is replaced.
- Calendar calculations (Z12-T10): `POST /api/v1/calendars/{id}/calculate` answers `add`,
  `between`, `next` and `is_working` for any signed-in caller (or on a person's own calendar with
  `user_id`, theirs or an administrator's to ask), with the calendar version and content hash it
  used; SLA calculation rows now record `calendar_version` beside the hash.
- API versions (S8-T1): a request may name the version it was written for in an `Attome-Version`
  header (today `2026-10`, the only one); an API key or S2S client that sends none is answered at
  its `pinned_api_version` (migration 0116), a browser session at the current version. Every
  response echoes the version it was answered at; an unknown version is a 400
  `unsupported_api_version` listing the supported ones.
- Limit hit counts (AA9-T5): every refusal by a rate limit, the body limit or a named limit adds to
  `limit_hits_total{limit, principal_kind}` and to a daily table, `limit_usage_daily` (migration
  0115), with hits and the peak value per limit and caller, flushed by each node every five
  minutes.
- Encrypted cache values (Z3-T3): a cache declared `EncryptedInRedis` seals each value with
  `cache.encryption_key` (AES-256-GCM, key-id tagged) before it reaches Redis, and refuses to start
  over Redis without that key; a `LocalOnly` cache never reaches Redis. A credential column may not
  be cached at all (`attome_core::cache_sensitivity`).
- Email providers (Z8-T1): besides SMTP, mail can leave through Amazon SES (v2 API, SigV4) or
  SendGrid (v3 mail send), chosen per sender identity with `email.providers.by_sender` and
  `email.providers.default` (SMTP when unset). Every provider classifies its answers into the same
  configuration, transient, permanent and unknown outcomes. See `docs/email.md`.
- Metadata changes ring a Postgres doorbell (Y8-T1): `append_change_log` runs
  `pg_notify('attome_metadata_change', id)` in the writer's transaction, and every node listens on
  one runtime-identity connection to the `database.direct_url` endpoint and catches up on each
  notice or reconnect. Other nodes hear a committed change without Redis; with Redis both
  doorbells feed the same debounced catch-up.
- Caching: `attome_cache::tiered::TieredCache` (Z3-T2), one declared cache over an in-process tier,
  the shared store and the loader: one load per key per node for concurrent callers, TTL with
  per-entry jitter, `LocalOnly` values never leaving the process, and a store failure either
  falling back to the source (a rate-limited `cache.redis_degraded` warning) or refusing
  (`FailClosed`). Without a shared store it runs in process.
- Web: a field change's background run shows its state, a progress bar, rows done and the time
  left, polled every five seconds, with Pause, Resume and Cancel (asking first), and Abandon once
  it has failed, in English and Arabic (Y12-T13).
- Data: backfills follow the load (Y12-T6). A retype or archive run sizes each batch from what the
  last one saw: it halves and pauses under pressure (a batch over two seconds, a replica over ten
  seconds behind, most connections busy) and doubles in quiet hours (`metadata.quiet_hours`,
  default `01-05` local) up to `metadata.backfill_batch_max` (default 50,000).
- Records: a record read with `Accept-Language: ar` or `en` carries `labels`, each choice field's
  value as its label in that language (the stored value where none is written), and answers with
  `Content-Language` (S1-T13). `data` keeps the stored values.
- Web: the S2S client editor shows and edits the act-as-user grant, in English and Arabic (S1-T11).
- Calendars: each person's calendar (Z12-T5). `resolve_calendar_id_for_user` takes the person's
  own assignment, else their lowest-id team's, else the default; `load_calendar_for_user` closes
  the days they are on approved leave (HR registers itself as the absence source at boot).
- Agents: `table.health`, `table.index_proposals` and `table.change_plan` (Y2-T14, Y12-T12),
  read-only administrator tools over an entity's table: its health, the indexes slow statements
  suggest, and a preview of how structure changes would run. No agent tool applies an index or a
  structure change.
- Tests: `attome_types::Clock` with `SystemClock` and `FakeClock` (Z15-T5). The approval expiry
  sweep and step-timeout sweep have `_at` variants taking a clock, its time bound into their
  due-ness SQL, so a test advances a fake clock instead of sleeping; production passes the
  system clock. The job scheduler keeps the database's time (its slot claim needs one clock
  across nodes).
- API: `GET /api/v1/openapi/deployment.json` (Y9-T2), an OpenAPI 3.1 document of this
  deployment's own entities: typed list, get, create, update and delete per entity, schemas from
  the attributes, only the entities the caller may read; built once per metadata snapshot.
  `openapi` is now a reserved entity name.
- S2S: act as a user (S1-T10). A client granted `can_act_as_user` (admin client create/update,
  migration 0113) may send `x-attome-act-as: <user id>`; its value is a signed sixth line of the
  canonical message (requests without it sign as before). The request then runs as that user (an
  active, ordinary account; under an entity ceiling not an admin), and the access log records
  `acted_as_user_id` beside the client. Without the grant it is a 403; an unknown user a 403; a
  value that is not an id a 401.
- Records: `GET /api/v1/{entity}` (S1-T2), a keyset-paged list through the query engine (the
  entity's default view, its record scoping and masking): `select=a,b`,
  `filter[<field>][<op>]=<value>` (the column-filter operators; `in` and `contains_any/all` take a
  comma list), `sort=field` or `sort=-field`, `page_size` (1 to 200) and `cursor`; the answer is a
  `CursorPage`.
- Metadata: reserved names and layer locks (Y11-T10). Through the admin routes a new entity or
  field may not take a platform name or the prefixes `attome_` and `xrm_`; an item a layer locked
  in `metadata_lock` refuses changes (409 `metadata_locked`), and an add-only one takes additions
  (a new field, a new choice value) but refuses changing or removing what it has (409
  `metadata_add_only`). An entity's lock covers its fields.
- Performance: with no read replica (`database.readonly` without its own `host` or `port`),
  writes no longer capture an LSN and pin the writer, and reads no longer look the pin up: every
  read is on the primary already (Z2-T6). With a replica, the pin works without Redis on one
  server through the in-process store.
- Data: index proposals (Y2-T10). `GET /api/v1/admin/entities/{entity_id}/index-proposals` reads
  `pg_stat_statements` for statements on the entity averaging over 100 ms, finds the columns they
  filter on, and proposes a single-column index for each attribute no index leads on; applying
  one is making the attribute filterable, which builds the index concurrently. Without
  `pg_stat_statements` (an operator's choice: `shared_preload_libraries` and the extension) the
  answer is `available: false` with the reason.
- Data: storage tuning (Y2-T9). With `metadata.storage_tuning_enabled` (default off), the daily
  table-health job sets each entity table's fill factor from its measured updates: 80 when it is
  updated more than inserted and most updates miss heap-only updates, 100 when it is append-only.
- Data: renamed attributes keep their old name for 90 days (Y12-T8). A create or update body and
  a `query/execute` filter may use the old name; the response carries `Deprecation: true` and a
  `Link` to the current attribute, and always uses the new name. Migration 0112 adds
  `attribute_alias`; expired aliases are removed with the hourly recovery-archive purge.
- Data: data step run controls (Y12-T5). `GET /api/v1/admin/data-step-runs/{id}` shows a run's
  status, counts and ETA; `POST .../pause` stops it after its current batch, `.../resume` queues it
  to continue from its cursor, and `.../cancel` stops it (an orphan scan ends `abandoned`; a field
  run ends `failed` for the field's abandon route to undo). Migration 0111 adds the `paused`
  status and `started_at`.
- Data: the change plan (Y12-T3). `POST /api/v1/admin/entities/{entity_id}/change-plan` classifies
  proposed structure changes as `instant`, `online` (a concurrent index, a validated `max_length`
  CHECK) or `background` (a type change, backfill or delete), each with an estimate from the
  median rate of the last finished runs of its kind (20,000 rows a second until one is
  measured). A table at or under the inline limit runs everything inline. It writes nothing.
- Calendars: loading follows inheritance (Z12-T4). A calendar merges its parent chain (at most
  three levels; a loop is refused): the nearest non-empty working days and hours win, holidays
  are unioned, and a nearer exception wins on its date. Holiday rules and seasons expand for last
  year to two years ahead, a confirmed moon sighting moving a sighted Hijri holiday. Hours accept
  an overnight range (22:00 to 06:00 runs into the next weekday). `LoadedCalendar::version` is
  the content version, bumped once when the loaded definition changes.
- Workflows: a Condition node may carry `expression`, V2 rule text evaluated by `attome-rules`
  against the node's input (nested objects read as `deal.amount` and up to three-hop paths); it
  wins over the legacy `{field, op, value}`, parses at publish, and takes the false branch on a
  type or evaluation error (Z11-T15). `condition::condition_to_expression` writes a legacy
  condition as its expression.
- Fields: a text mask compiles as the rule language's `matches` (`^(?:pattern)$` under its size
  limits), so every alternative of `a|b` is anchored (Z11-T15).
- Rules: `attome_core::rules_sql::to_sql` (Z11-T10) turns the SQL-safe part of a rule expression
  into a bound predicate: literals as parameters, columns quoted from the entity's metadata,
  null-safe equality, `in`, `is_null`, `lower`/`upper`, `contains`/`startswith`/`endswith` (an
  escaped `LIKE` for a literal) and `if` as `CASE`. `translatable` tells an editor which rules
  can run in the database; lookups, paths, lists, lambdas, the clock, `trim`, Arabic and Hijri
  functions stay in the evaluator.
- Caching: `attome_cache::spec::CacheSpec` (Z3-T1), one declaration per cache of what guidelines
  section 5 asks (source of truth, key shape, TTL and jitter, L1 capacity, partition, sensitivity,
  failure mode, invalidation, cold start), validated and registered once per process.
- Tests: query budgets (Z2-T10). `attome_testkit::query_counter` (feature `query-counter`)
  counts the SQL statements a task runs; `attome-testapp`'s `query_budget` holds GET one record
  and a 50-row list to a statement budget and fails when a list's count grows with its page size.
- Operations: query tags (Z2-T8). The generic record queries, `query/execute` and the job queue
  start their SQL with a `/* class */` comment (`entity.merge`, `query.execute`, `jobs.queue`), so
  `pg_stat_statements`, the slow-query log and `pg_stat_activity` show which engine and operation
  sent a statement (`attome_db::tagged_sql!`, `attome_db::tag_dynamic`).
- Data: the orphan scan (Y2-T4). `GET /api/v1/admin/entities/{entity_id}/orphans` counts, per
  lookup field, the rows whose value names no record of the target; a table over 10,000 rows
  answers from its latest finished scan, which `POST /api/v1/admin/data-step-runs/orphan-scans` queues as a durable
  `orphan_scan` data-step run (migration 0110). The scan never changes a value.
- Tests: a fuzz target for the column-filter compiler (`crates/engine/attome-core/fuzz`) and
  `scripts/fuzz-all.ps1`, which runs every fuzz target for a set time and fails on a crash
  (Y13-T5; nightly and Linux or WSL).
- Templates: region filters (Z13-T4): `{{ total | currency('SAR') }}`, `| number(2)`,
  `| date('long')`, `| hijri`, `| digits('western')`, formatted for the render's locale (Arabic
  digits and separators, Arabic currency symbols and month names in Arabic), and `{% dir %}` for a
  block in the locale's direction.
- Rules: multi-hop paths (Z11-T7, V2): `deal.account.owner.region` (two or three hops) read from
  values the caller loads; `Compiled::paths()` lists them so the caller can check every hop's read
  access first. Four hops, or any path in V1, is `rules.lookup.multi_hop`.
- Calendar: the recurrence engine moved to `attome_calendar::rrule` (Z12-T9) and grew `COUNT`,
  `BYMONTH`, `BYMONTHDAY` (negative from the end), ordinal `BYDAY` (`2TU`, `-1FR`), exception
  dates, and `RSCALE=ISLAMIC-UMALQURA` with `SKIP=FORWARD` (Hijri months and days). Report
  schedules still refuse `COUNT`, since they keep no occurrence count.
- Email: the reset, verification, invitation and notification emails are written in the template
  language (Z8-T7), in English and Arabic (`password_reset_in("ar", ...)` and the like; the Arabic
  HTML is right to left), each with an HTML and a plain-text part. A link in `href` is now
  percent-encoded and only http, https, mailto, tel or relative links pass.
- Templates: `attome_html::tmpl` (Z13-T2), the one template language: text with `{{ expression }}`,
  `{% if %}...{% else %}...{% end %}` and `{% for item in list limit N %}...{% end %}` (N at most
  1,000; a longer list is an error), every expression a V2 rule compiled once against the
  template's schema; errors carry their line and column. HTML output escapes each value for where
  it lands (Z13-T3): text, a quoted attribute, inside a tag, or a URL attribute, where only
  http, https, mailto, tel and relative URLs pass (`javascript:` becomes `#`); text output strips
  control characters. A render stops after 100 ms, 1 MiB of output or 10,000 loop iterations
  (Z13-T6, `template.limit.*`). A `TemplateSet` (Z13-T5) holds variants by language and output
  (HTML, text, SMS, WhatsApp), falling back to the default language and then to the HTML stripped
  to text; `{% layout 'name' %}` with `{% body %}` and `{% include 'name' %}` nest at most five
  deep; an SMS render counts its GSM-7 or UCS-2 segments (Arabic is UCS-2, 70 a segment).
- Rules: Hijri, zone and working-day functions (Z11-T4, V2): `hijri_year`, `hijri_month`,
  `hijri_day`, `hijri_date`, `add_workdays`, `workdays_between`, `is_working` and `to_zone`; the
  working-day ones use the business calendar the caller supplies (`Context::with_calendar`) and
  fail with `rules.calendar.missing` without one.
- Calendar: recurring holiday rules and seasons (`attome_calendar::rules`, Z12-T2): fixed dates,
  the nth (or last) weekday of a month, Hijri dates (which can fall twice in one Gregorian year)
  and one-off dates, each spanning 1 to 15 days, expand into the calendar's holidays; a season
  (Ramadan's short hours, say) expands into per-date exceptions. `BusinessCalendar::
  next_working_moment` answers the next working instant.
- Rules: related lists and list functions (Z11-T3, V2): `sum`, `count`, `avg`, `first`, and
  `any`/`all`/`filter`/`map` with a lambda (`lines, l => l.qty > 0`) over a related list the caller
  supplies; lambdas nest two deep (`rules.budget.lambda_depth`) and each element costs a step.
- Rules: user-defined functions (`attome_rules::FunctionLibrary`, `compile_with_library`, Z11-T8).
  Typed, pure V2 expressions over their own parameters; built once in call order, recursion
  (`rules.function.recursive`) and built-in names (`rules.function.invalid`) refused; at most 200
  functions of 8 parameters; a call's steps count against the calling rule's budget.
- Rules: decision tables (`attome_rules::DecisionTable`, Z11-T9). Rows of V2 conditions on named
  inputs (`it >= 100 and it < 500`, `it == "gold"`, `in(it, [...])`, or empty for any) with a
  result, first-match or all-matches, compiled once; `check()` reports number gaps, overlapping rows
  and cells it cannot analyse. At most 500 rows and 10 inputs (`rules.budget.table_size`).
- Calendar: `attome_calendar::hijri::month_length` (Z12-T1).
- Tests: `bounded_state` (Y13-T3) fails on an unbounded channel or a moka cache without
  `max_capacity` in production code; the AI token-delta queue is now bounded (4,096, a full queue
  drops the delta, which the stored answer supersedes).
- Release: `attome perf record --release <v>` and `attome perf compare` (AA14-T5). A record
  (`docs/perf-history/<v>.json`, `attome-perf/v1`) keeps the machine, each SLO class's p95 per
  load-test run and each criterion benchmark's mean; compare fails when a class's median p95 grew
  past its `regression_threshold_pct` (new optional catalogue field, 10% when unset) against the
  previous release on the same machine. `attome release --check --perf` runs it as `perf_compare`.
- `POST /api/v1/query/execute` with only `entity` (no query, view or version) lists the entity's
  live readable attributes, as `GET /api/v1/{entity}` does, instead of the seeded default view's
  `id`-only columns: filters, sorts and selects by real attributes (and by an attribute's old name
  during its alias period, Y12-T8) now work there.
- API document: every operation carries `x-module` (S2-T9), the licence module whose gate it sits
  behind (`core` for ungated and core-gated routes), so the document can be split and filtered by
  licence. A test refuses an operation without one or with a name outside the module map.
- Docs: three Arazzo 1.0.1 workflows in `docs/api/arazzo/` (S2-T13): create an account with its
  contacts in one composite request, read an entity page by page from a keyset cursor, and approve
  and run a gated action. A test checks every step names an operation the API document has.
- Docs: [API versions](docs/api-versions.md) (S8-T6) — the `Attome-Version` header, pinning per API
  key and S2S client, adapters, the 24-month support window and the `Deprecation`/`Sunset` notices.
- Search while the index is down (AB5-T5): when the `search_index` capability is confirmed
  unavailable, `GET /api/v1/search` answers from the tables instead — a prefix match on each
  readable entity's title attribute (the one the index titles it by, never a sensitive field), five
  rows per entity, filtered by the caller's record access — with `route: "fallback"`,
  `degraded: ["search_index"]` and the new `limited: true`. At most two run at once per node and
  one a second per person.
- Chat streams survive a restart (AB7-T5): when a node starts draining, `GET
  /api/v1/ai/conversations/{id}/stream` sends one `reconnect` frame (`{retry_ms}`, 500 to 3000 ms,
  no `id`, with the SSE `retry` field) and closes instead of holding the shutdown open; the chat
  panel waits that long and reopens from its last durable ordinal, so no event is lost or repeated.
- Operations: reports and exports read through their own small pool (AB6-T6), `attome-long`: the
  `attome_readonly` role on the primary, sized by `database.pools.long` (at most 4 by default, 5% of
  the connection budget when sized from it), so a minutes-long export or a report never holds a
  connection an interactive request needs. Exports now read as the read-only role.
- Operations: a limits screen at `/xrm/admin/limits` (AA9-T8, English and Arabic): every limit with
  its value, range, seven-day peak as a bar and a warning chip; a runtime limit is raised in place
  within its floor and ceiling through the audited settings route, and a boot-config limit says it
  is set in the configuration file.
- Operations: limit warnings (AA9-T7). A limit warns when it refused someone in seven days or its
  peak use reached `limits.warn_at_percent` (new runtime setting, default 80) of its value; rate
  classes now record a signed-in caller's use past half the minute's budget. The daily
  `LimitWarningCheck` job notifies every administrator once per warning limit per day, and
  `LimitView.warning` follows the same rule. A bulk request over the cap now names the limit
  `bulk.max_records_per_request`, its registry key.
- Operations: a daily latency regression check after an upgrade (AA14-T8). The built-in metrics
  store now keeps the request-duration buckets of the nine SLO routes; the `PerfRegressionCheck` job
  compares each class's p95 since the last upgrade with the week before and fires the built-in alert
  `PerfRegression:<class>` when it rose more than 20% on at least 1,000 requests in each window.
- Operations: monthly SLO reports (AA13-T9). The `SloMonthlyReport` job writes each finished month's
  error budgets per class to `ops_slo_report` (migration 0109), read at `/api/v1/admin/slo/reports`
  and `/api/v1/admin/slo/reports/{YYYY-MM}`; the `SloBurnCheck` job notifies administrators once per
  class per hour when a class burns its budget at 14.4 times over the last hour and five minutes.
- Tests: `attome_email::testing::FakeInbox` (feature `test-support`, Z15-T6), an in-process SMTP
  inbox that keeps every message sent through `attome_email::send`, readable by recipient.
- Settings: `customer_tests.require_pass_before_publish` (off by default, Z15-T14). When on, a
  changeset apply, a model publish and a blueprint apply first run every active blocking customer
  test and are refused with the new `422 customer_tests_failed` (failing names in `tests`).
- Admin API: customer tests at `/api/v1/admin/customer-tests` (Z15-T13): list, create, show,
  PATCH with `If-Match`, delete, `/{id}/run`, `/{id}/runs`, `/run-all`, `/export` and `/import`
  (an `attome-customer-tests/v1` document of tests only; a name already here is replaced). Every
  write and run is a `Configuration` audit event (`customer_test.created|updated|deleted|run|imported`).
- Tests: customer tests (Z15-T12). `attome_records::customer_tests` runs a given/when/expect
  definition through the record mutation primitives inside one transaction that is always rolled
  back (`as_role` runs the steps with a role's privileges and field grants), and `run_and_record`
  keeps each run's outcome. Migration 0108 adds `customer_test` and `customer_test_run`.
- Migration 0107 grants `billing_gateway_event` to `attome_runtime` and `attome_readonly`
  explicitly, like the other billing tables.
- Tests: generated permission tests (Z15-T8, `attome-testapp` test `generated_permissions`): a user
  holding only one seeded role reads every entity's list (200 with `{entity}.read`, 403 without), is
  refused creating without `{entity}.create`, and never sees a sensitive attribute without a field
  profile. 11 roles by 232 entities, 5,091 checks, no leaks.
- Tests: fault injection (Z15-T7). `attome_testapp::faults` has a fake S3 endpoint that fails or
  slows down on a `FaultPlan`, and a dead Redis URL; `TestApp::start_with` builds an app of its own
  with an edited configuration. `faults.rs` proves an upload whose store fails answers a masked 5xx
  at once.
- Tests: `attome test mutants` (AC5-T9) runs cargo-mutants over the scope in `.cargo/mutants.toml`
  (the security and rules engines, and the record engine's access plan and query execution), scores
  each crate as caught over caught plus missed (unviable and timed-out mutants listed, not counted),
  and exits 2 when a missed mutant is not in `docs/testing/mutants-baseline.json`;
  `--write-baseline` records a run. No baseline is written yet: the scope holds 2,109 mutants, a run
  of well over 8 hours.
- Tests: every entity in the registry is round-tripped through the generic record API (AC5-T8,
  `attome-testapp` test `generated_entity_crud`): create, read, update with `If-Match`, a stale
  update refused with 409, delete, and a create missing each required attribute refused with 422.
  Two defects it found wait on a decision and are kept on a ratchet list (V2-D508).
- Documents: an `attome_document` whose `record_id` is not a UUID is refused at write with 422;
  before, it was accepted and every read of it failed with a 500 (found by AC5-T8).
- Tests: criterion micro-benchmarks for the hot paths (AA14-T1): rules evaluation (`attome-rules`
  bench `eval`), the record-access predicate (`attome-security` bench `permission`) and list-query
  SQL building (`attome-core` bench `query_build`); `cargo bench -p <crate> --bench <name>`.
  `criterion` is a dev-dependency only.
- Billing: customer payments (F5) summarised: `/api/v1/billing/payments*` (record, reverse, refund),
  `/api/v1/billing/payment-links`, the public `/api/v1/pay/{token}` page API, and
  `/api/v1/billing/gateways/{system}/webhook`; gateways, links, saved-card charges and
  reconciliation are off until configured; see docs/invoicing.md.
- Billing: payment screens (F5-T15). The public hosted payment page at `/pay/:token` (Arabic and
  English, right to left in Arabic, three-decimal currencies) starts the checkout and sends the
  payer to the gateway or embeds its form; Billing > Payments in the sidebar; views "Payments this
  month", "Unallocated credit", "Open disputes" and "Payouts with differences". Pack changeset 0021.
- Billing: payment roles and field security (F5-T14, roles and fields). The Payments Viewer role;
  saved-method reads for receivables and finance; `customer_payment.gateway_reference` and `fee` and
  every `gateway_payout` field are sensitive and readable only through the Finance Manager's
  "Payment finance fields" profile; `saved_payment_method.token` is sensitive and readable by no
  role. Pack changeset 0020.
- AI: payment tools for agents (F5-T13): `billing.payment.lookup` (read) and
  `billing.payment_link.create` (consequential, confirmed by the agent's user), offered in the agent
  policy's allowed actions; no tool refunds, changes payment methods, writes off or changes credit
  limits.
- Billing: settlement reconciliation (F5-T11). The daily `BillingReconcile` job lists each payment
  gateway's payouts for yesterday, upserts `gateway_payout` by system and payout reference, matches
  the payments it settles by gateway reference (`matched` or `difference`, with `differences` and
  `payment_count`), and puts the fees on the change feed as `billing.gateway_fee`. The Moyasar
  adapter now reports a payout's payments by the reference Attome stores (the invoice of a
  checkout). Pack changeset 0019 adds the fields, `gateway_payout.read` and the stored query
  "Billing: Payouts with differences".
- Billing: refunds and disputes (F5-T10). `POST /api/v1/billing/payments/{id}/refunds`
  (`payment.refund`) refunds up to what is left of a payment under its refund lock; above
  `billing.refund.approval_threshold` it waits for a `billing.refund` approval; the
  `BillingExecuteRefund` job refunds through the gateway (key `refund:{id}`), sets the payment
  `refunded` or `partially_refunded` and drafts proportional credit notes. Gateway chargebacks
  (`GatewayEvent.dispute`; HyperPay `CB`) open a `payment_dispute`, mark the payment `disputed` and
  notify Finance Managers; `GET /api/v1/billing/disputes/{id}/evidence` lists the invoices' PDFs and
  K1 attachments. Pack changeset 0018 adds the privileges.
- Billing: recurring charges to saved methods (F5-T9). The daily `BillingChargeDue` job (only when
  `billing.saved_methods.enabled`) charges due invoices to the account's default saved method with
  the key `invoice:{id}:attempt:{n}`, re-asks a pending attempt with the same key, retries failures
  after `billing.retry.days` (default 1, 3, 7) with an emailed payment link each time, and hands the
  invoice to collections after the last. Card-updater events (HyperPay registration updates) update
  saved methods. `PaymentGateway` gains `token_charge_reference`; `GatewayEvent` gains
  `card_update`. Pack changeset 0017 adds `customer_payment.charge_attempt`, `next_retry_on` and
  `charged_invoice_ref`.
- Billing: payment links (F5-T8). `POST /api/v1/billing/payment-links` (`payment_link.create`) makes
  a single-use, expiring link for an invoice, an order or an amount; the public `GET
  /api/v1/pay/{token}` and `POST /api/v1/pay/{token}/checkout` (exact bypass matches, rate limited,
  one 404 for every miss) show it and start the gateway checkout after saving a pending payment. A
  link is marked used when its payment succeeds, which allocates to the link's invoice first. Pack
  changeset 0016 adds `payment_link.account_ref`, `customer_payment.payment_link_ref` and the link
  privileges.
- Billing: payment gateway webhooks at `POST /api/v1/billing/gateways/{system}/webhook` (an exact
  bypass match; the adapter verifies the call with the gateway's `webhook_secret`), stored once per
  event in the new `billing_gateway_event` table (migration 0106) and applied to their payments by
  the `BillingGatewayEventApply` job; a gateway credential may now be JSON carrying
  `webhook_secret`, and gateway credentials are read with the live integration key ring (F5-T7).
- Billing: the HyperPay payment gateway adapter — COPYandPAY checkouts returned as an embeddable
  widget (with its integrity hash; mada on its own entity, never mixed with other methods), status
  by merchant transaction id across entities, merchant-initiated token charges and refunds that a
  retry never repeats, payouts from settlement reports, and AES-256-GCM webhooks that must decrypt
  and authenticate. `Checkout` now carries either a `redirect_url` or a `widget` (F5-T6).
- Billing: the Moyasar payment gateway adapter — hosted checkout through a Moyasar invoice, payment
  status, token charges that never charge twice for one idempotency key (`given_id`), refunds that
  never refund twice, payouts from Moyasar transfers, webhooks verified by their secret token in
  constant time, and saved cards kept as brand and last four digits only (F5-T5).
- The payment gateway seam (F5-T4): integration systems of the new kind `payment_gateway` hold a
  gateway's base URL and credential; `attome_billing::gateway` defines the `PaymentGateway` trait
  (hosted checkout, status, token charge, refund, payouts, webhook verification), an SSRF-guarded
  HTTP client with a 15-second timeout, and the `billing.gateway.rules` setting that picks the
  gateway by currency, country and amount. The Moyasar and HyperPay adapters follow.
- Payments (F5-T3): `POST /api/v1/billing/payments` records a payment received outside a gateway and
  allocates it to the payer's open invoices (oldest due first, or as given), refreshing their paid
  and open totals and payment status in the same transaction; what is left over stays as the
  customer's credit, which `POST /api/v1/billing/accounts/{id}/apply-credit` allocates later.
  `POST /api/v1/billing/payments/{id}/reverse` (`billing.payment_reverse`) reverses one with a
  reason and reopens its invoices. An account's payments are serialised by a lock (`409` to retry);
  payments are append-only for every other writer. Billing's engine writes to invoices now also
  reach the change feed (issue, write-off, payment status, e-invoice status, sending).
- E-invoicing screens (AG2-T4): `/xrm/billing/einvoice` lists the ZATCA devices with their state and
  counter, adds a device and onboards it with the Fatoora portal's OTP (ZATCA's reason shown when a
  step fails); the invoice form shows the invoice's e-invoice status with ZATCA's errors and
  warnings. Billing > E-invoicing in the sidebar for holders of `einvoice.manage`.
- E-invoicing in the issue step (AG2-T3): with `einvoice.enabled`, every issued invoice, credit and
  debit note and deposit invoice is written as ZATCA's UBL invoice, stamped on the oldest onboarded
  device (its hash chain kept under a row lock) and cleared (buyer with a VAT number) or reported
  (consumer) at once; `invoice.einvoice_status` follows (`pending`, `cleared`, `reported`,
  `rejected`). A five-minute sweep retries what ZATCA could not take and then runs the after-issue
  hooks again. The invoice PDF prints the QR code, sending waits for clearance and attaches the
  XML, and `GET /api/v1/billing/invoices/{id}/einvoice` shows the status and ZATCA's messages.
- E-invoicing devices (AG2-T3): `GET/POST /api/v1/einvoice/devices` and
  `POST /api/v1/einvoice/devices/{id}/onboard` (`einvoice.manage`, granted to Finance Manager by the
  billing pack) create a device with its key and CSR from the new seller settings
  (`billing.seller_crn` and the seller's national address) and onboard it with the portal's OTP:
  compliance CSID, a compliance check per document kind, production CSID. Keys and secrets are
  stored encrypted (migration `0105`), each credential write is audited, and a refused step leaves
  the device `failed` with ZATCA's reason. Accounts gain national-address fields for B2B e-invoices.
- ZATCA onboarding and API client (AG2-T3, library): the device's certificate signing request with
  ZATCA's template name and directory-name fields (checked with OpenSSL), reading the CSID
  certificate's issuer, serial number, public key and CA signature, and a typed client for the
  compliance CSID, compliance checks, production CSID, clearance and reporting calls that tells
  accepted, rejected, unauthorised and retry-later answers apart.
- ZATCA stamping (AG2-T2): `attome-einvoice` signs the invoice hash with a device's ECDSA
  secp256k1 key (pure Rust `k256`), writes the XAdES `ext:UBLExtensions` block (certificate and
  signed-properties digests as ZATCA's validator computes them) and the QR code TLV (tags 1 to 8,
  and 9 for simplified invoices); device keys are encrypted at rest under the new
  `einvoice.key_encryption_key` ring (config section `einvoice`, off by default).
- ZATCA e-invoicing groundwork (AG2-T1): a new `attome-einvoice` crate writes the UBL 2.1 invoice
  ZATCA receives (standard and simplified; invoices, credit and debit notes, prepayments), the
  canonical form it hashes (C14N in Rust, no native XML-security library) and the invoice hash with
  the per-device counter and previous-hash chain; it reproduces the hashes of signed sample invoices.
- Invoicing (F4) is documented in `docs/invoicing.md`: records, issue and numbering, the
  after-issue document and sending, corrections, requests and schedules, payment status,
  statements, ageing, write-offs, roles and agent tools. No breaking change to `/api/v1`.
- Billing forms: the invoice form shows the billing pack's buyer, amounts, corrections and document
  sections when the pack is installed, and `invoice_line`, `invoice_schedule` and `region_tax_rate`
  have their own forms, labelled in Arabic and English.
- Billing screens: the receivables ageing (`/xrm/billing/ageing`: five buckets per account and
  currency with per-currency totals) and an account's statement
  (`/xrm/billing/accounts/{id}/statement`: a period picker that also shows the Hijri dates for
  viewers who read them, a printable layout), both right to left in Arabic and with each currency's
  decimals (three for KWD, BHD, OMR, JOD). The billing pack adds a Billing sidebar group.
- After an invoice is issued, its bilingual PDF (Arabic and English side by side, seller and buyer
  VAT numbers, Gregorian and Hijri issue date) is rendered through the docgen sidecar and attached to
  the new `invoice.document` field, then emailed to the invoice's contact, which moves it to `sent`;
  sending waits for e-invoicing clearance when there is one. New settings `billing.seller_name` and
  `billing.seller_vat_number`. Emails can now carry attachments (`EmailMessage.attachments`), and
  other engines can render their own HTML to a file field (`attome_docgen::generate`).
- Billing agent actions: `billing.find_invoices`, `billing.account_balance` and `billing.explain_tax`
  read as the person (the tax facts come from the tax engine), and `billing.draft_invoice` and
  `billing.draft_credit_note` file drafts after a person confirms. No action issues, cancels, issues
  a credit note or writes off.
- Invoicing permission tests: a Billing Clerk cannot issue, credit or write off; a user scoped to
  their own accounts sees only those in the ageing and statements and cannot recompute; a new tax
  rate never changes an issued invoice. Statements and ageing now apply the same account scope as
  record reads (the owner arm and conditional grants were missing).
- `POST /api/v1/billing/invoices/{id}/write-off` (`billing.write_off`) writes off part or all of
  an issued invoice's open amount with a reason, posting a `write_off` ledger row; above
  `billing.write_off_approval_threshold` it waits for a `billing.write_off` approval. The amount is
  kept in the new `invoice.written_off_total`, off the open total, statements and ageing.
- `GET /api/v1/billing/accounts/{id}/statement?from=&to=` (opening balance, issued documents and
  payment allocations in the period, closing balance, per currency), `GET /api/v1/billing/ageing`
  (open amounts per account and currency in current, 1-30, 31-60, 61-90 and over-90-day buckets,
  paginated) and `GET /api/v1/billing/ageing/totals`; all need `invoice.read` and follow the
  caller's record scope on accounts.
- An issued invoice's `payment_status`, `paid_total` and `open_total` follow its payment
  allocations and due date: a nightly sweep marks past-due open invoices `overdue`, and the billing
  pack refuses hand edits of those fields (no manual "mark paid").
- `POST /api/v1/billing/invoice-requests` (`billing.issue`) stores an invoice another feature asks
  for, once per `source_kind` and `idempotency_key`; a five-minute sweep turns pending requests
  into draft invoices as their requester (one per currency and day for accounts with
  `billing_group_invoices`), and a daily run copies due `invoice_schedule` templates into drafts
  once per period. Migration `0104` records who asked.
- `POST /api/v1/billing/invoices/{id}/apply-deposit` deducts an issued deposit invoice from a final
  draft (one negative line per VAT category, `Deposit DEP-…`), once: a second deduction is `409`,
  and issuing re-checks it under a per-deposit lock. `POST …/{id}/convert-pro-forma` copies a pro
  forma invoice into a new priced draft; a pro forma itself is never issued.
- `POST /api/v1/billing/invoices/{id}/credit-notes`, `/debit-notes` and `/cancel` (`billing.credit`)
  correct an issued invoice: a credit note copies chosen lines negated (never beyond what is left
  uncredited, checked again under the series lock on issue), a debit note adds charges, and
  cancelling issues a full credit note at once. Each note links the original and carries a reason.
  The finance invoice's `amount` is no longer required and follows the billing grand total.
- `POST /api/v1/billing/invoices/{id}/issue` issues a draft invoice: the next gap-free number of
  its series and year (`INV-2026-000001`; credit notes `CRN`, debit notes `DBN`, deposits `DEP`)
  under a series lock, issue and due dates, locked lines and a ledger posting; above
  `billing.issue_approval_threshold` it waits for a `billing.issue` approval. The billing pack
  adds the `issued` status, lets drafts go unnumbered and locks issued invoices and their lines.
- `POST /api/v1/billing/invoices/{id}/recompute` prices a draft invoice's lines with VAT from the
  regions pack's rates and stores line and invoice totals (sums of rounded lines); an issued invoice
  answers `409`. The `billing.seller_country` setting (default `SA`) is the seller side of VAT.
- Invoicing records in the billing pack (`0005`): invoice kinds, payment status, buyer, VAT number,
  currency, number series, stored totals and e-invoice status on `invoice`; `invoice_line` with VAT
  category, rate and amount; `invoice_schedule`; the `billing.issue`, `billing.credit` and
  `billing.write_off` privileges and four billing roles.
- When a user is disabled while still owning open deals, the active users holding the position
  above theirs (administrators when there is none) get one notification listing the deals to
  reassign; deals, teams and splits are unchanged (migration `0102`).
- `docs/agents.md` describes the follow-up agent: what each rule reason finds, the three modes, the
  daily cap and `GET /api/v1/ai/follow-ups`, `POST /api/v1/ai/follow-ups/{id}/dismiss` and
  `POST /api/v1/admin/ai/follow-up-rules/{id}/run`.
- A "My follow-ups" screen (`/ai/follow-ups`, English and Arabic): the caller's open follow-up items
  with their reason, age and status, a link to each record and a dismiss button.
- Follow-up items now run: each hourly scan queues one `AiFollowupItem` job per open item. A rule in
  `remind_owner` mode reminds the owner; `draft_message` and `send_message` start a session of the
  `followup_agent` definition for the record's owner (once an administrator activates it; until then
  the owner is reminded), whose drafts and sends wait for the owner's confirmation or approval. A run
  claims its item, so a repeated job does nothing; nothing runs while AI chat is switched off.
- Agent actions `followup.remind_owner` (reversible) and `followup.send_message` (consequential)
  for follow-up items, under the rule's daily cap; each records an `agent_task` outcome with its
  agent session. The communication writer behind the compose route moved to
  `attome_notification::communication` so engines send through the same path.
- A battle card panel on the opportunity form: a tab per competitor on the deal with its strengths,
  weaknesses, price position and knowledge article, the competitors proposed from emails and notes
  with confirm and reject, and a link to a closed deal's unfinished win-loss review; hidden when the
  deal has none. `GET /api/v1/sales/competitors/{id}/card` returns a competitor's readable fields and
  its battle card article.
- Agent actions `sales.competitors.on_deal`, `sales.battlecard.get`, `sales.winloss.draft_review`
  and `sales.battlecard.draft_update`: read only, as the person; the review and battle card drafts are
  returned for a person to save or publish.
- Win and loss reports in the sales pack (`0017`): overall win rate, win rate and reasons by
  competitor, reasons by segment, region and size, discount and sales cycle by competitor, losses on
  price by discount band, and win rate by quarter, run through `query/execute`.
- Competitor routes: `POST /api/v1/sales/competitor-mentions/{id}/confirm` and `/reject`
  (`If-Match`; confirm puts the competitor on the deal as `suspected`),
  `GET /api/v1/sales/opportunities/{id}/battlecards` (a `PaginatedResponse`, all on one page) and
  `GET /api/v1/sales/competitors/{id}/head-to-head` (over the deals the caller may read).
- Competitor mentions: a minute job reads new emails and notes about a deal (or its account)
  and proposes each tracked competitor they name as a `competitor_mention` (status `proposed`),
  matched as a whole word after Arabic normalisation, written as the deal owner only when the
  owner can read the source; nothing is linked until a person confirms.
- `POST /api/v1/hr/offers/{id}/hire` (`employee.create`): an accepted job offer becomes an
  employee (name, start date, salary, posting title), linked to the user account with the
  candidate's email when one exists; a second hire of the same offer is refused.
- Table health: `GET /api/v1/admin/entities/{entity_id}/health` and `GET /api/v1/admin/table-health` report
  each entity table's size, live and dead rows, last autovacuum, unused indexes, lookups with no index
  and seven-day growth, from the statistics views only; a daily job keeps the size samples (migration
  `0101`).
- Follow-up routes: `GET /api/v1/ai/follow-ups` (the caller's open follow-ups),
  `POST /api/v1/ai/follow-ups/{id}/dismiss` (`If-Match`, owner only) and
  `POST /api/v1/admin/ai/follow-up-rules/{id}/run` (queues one rule's scan, audited as configuration).
- Event registration: `POST /api/v1/marketing/events/{id}/registrations` registers up to capacity and
  waitlists the rest with a random ticket code for the QR; `.../registrations/{registration_id}/cancel`
  gives the freed seat to the first waiting person; `POST .../check-in {ticket_code}` checks a person in
  once.
- `GET /api/v1/{entity}/{id}/ancestors` and `.../descendants` take `?field=` to choose which
  self-referencing lookup to walk (a contact's `reports_to` or its dotted-line manager); without it an
  entity with two such lookups answers 422 asking for it.
- Bulk edits above the new `records.bulk_edit_approval_count` setting (0, the default, never asks)
  answer `202` with an `approval_request_id` and run as their requester once approved
  (`records.bulk_edit`).
- Marketing list insight: `GET /api/v1/marketing/lists/{id}/count` (estimate or `exact`, and the people
  reachable for a `purpose_key`), `.../sample`, `.../explain/{person_id}` (which step put them in or left
  them out) and `.../members-as-of?at=`, all as the caller and never naming people they cannot read.
- Win/loss reviews: a deal closing at or above its stage's `review_amount_threshold` gets a draft
  `win_loss_review` with a snapshot of its competitors and a task for its owner due in seven days, made
  after the close and once per outcome.
- Follower notifications: a change, deletion or restore of a record tells its followers and its owner in
  the app (never the person who made it, never someone who can no longer read it), under the new
  `record_followed` notification preference category.
- `POST /api/v1/sales/call-lists/{id}/build` fills a call list as the caller from its saved query, the
  caller's phone calls due today, or named records (each read-checked), skipping records without a
  phone; a rebuild keeps existing members and adds only new ones (up to 10,000).
- `POST /api/v1/sales/call-list-members/{id}/outcome` saves a call attempt for the member the caller
  claimed, finishes or re-queues the member, and queues the list's outcome rules (lead status, deal stage,
  a callback task, the wrong-number flag), applied after commit as the caller and never twice.
- Commission into payroll: locking a period emits `commission.period_accrued`;
  `POST /api/v1/hr/payroll-handoff` returns the payroll CSV and moves its approved commission payouts to
  `exported`; `POST /api/v1/hr/payroll-handoff/confirm` marks them `paid` with `commission.payout_paid`.
- Human resources engine `attome-hr`: `POST /api/v1/hr/leave-requests/{id}/submit` counts the working days
  on the default calendar, checks the balance and opens the approval (`hr.leave_decide`), which moves
  the days to taken; `GET /api/v1/hr/availability` lists a user's days on approved leave; and
  `GET /api/v1/hr/payroll-export?from=&to=&template=generic|wps` hands the period's salaries, unpaid
  leave days and approved commission to payroll as CSV (salary and national id grants required,
  each export audited).
- Undo of bulk line changes: a deal discount or quote sync answers with a `snapshot_id`;
  `POST /api/v1/sales/undo/{snapshot_id}` restores the lines and reprices, for its author within
  30 minutes and only while the lines are untouched since (migration `0100`). Snapshots are removed
  after a day.
- Agent actions `sales.team.add`, `sales.team.remove` and `sales.splits.propose` (confirmed writes through
  the team and split routes' own functions; a won deal's split change opens its approval) and
  `sales.team.suggest` (people on won deals with the same account, as a draft).
- `POST /api/v1/sales/opportunities/{id}/sync {direction: from_quote, force}` replaces a deal's lines
  with copies of its primary quote's and reprices it; when both changed since the last sync it answers
  `409 sync_both_changed` with both line sets. `to_quote` is refused (quotes change through CPQ).
  Behind `sales.quote_sync`.
- Agent actions `sales.opportunity_line.add`, `.update` and `.remove` (confirmed writes through the line
  routes' own functions: priced, locked and version-checked) and `sales.products.suggest` (products
  most often won together with the deal's, as a draft).
- Revenue and quantity schedules: `POST /api/v1/sales/opportunity-lines/{line_id}/schedule` spreads a
  line evenly, by a percentage pattern (totalling 100) or by hand (totalling the line);
  `POST /api/v1/sales/opportunities/{id}/schedules/shift` moves a deal's rows by whole months when the
  user agrees, by a job past 500 rows. Behind `sales.schedules`.
- `GET /api/v1/sales/price-lists/{id}/products?q=&sku=&on=` lists the products a line can use on a
  date with their list price and quantity breaks, searched by name or SKU, filtered by the caller's
  product record rules.
- Opportunity lines: `GET/POST /api/v1/sales/opportunities/{id}/lines`, `PATCH`/`DELETE .../lines/{line_id}`
  and `POST .../deal-discount` (`If-Match` with the deal's row version) price every line together in one
  transaction, store each line total and the deal's one-time, recurring and contract totals and amount,
  and recalculate the stored split amounts. A product must be on the deal's price list in its currency
  (`product_not_on_price_list`). `opportunity_line` and the deal totals are now engine-managed.
- Stock ledger (I6-T2, field-service pack `0005`): `POST /api/v1/service/stock/movements`, `POST
  /api/v1/service/stock/reservations` and `POST /api/v1/service/stock/reservations/{id}/release` write an
  append-only `stock_movement` (signed quantity) and the `stock_balance` together under a row lock, so
  concurrent movers never oversell; stock leaves only from what is available unless the balance has
  `allow_negative`. The `stock_ledger` job reserves part lines of scheduled work orders, issues them on
  completion and releases them on cancellation.
- Static status page (H8-T2): when a status record changes, the status notice job writes the public
  status page as one static bilingual `status-page/index.html` (and `status-page/status.json`) to the
  object store, for a bucket or static host. `attome status-page --url <server> --out <dir>` writes the
  same files from a server's public `GET /api/v1/status` into a directory on another host.
- Work order invoicing (I1-T2, field-service pack `0004`): when a work order is completed, each line is
  split into what its entitlement covers and what is billable (a warranty by its term's parts and labour
  percent, an hours entitlement from the hours left, a cases entitlement with one case; contracts never
  cover parts), kept on the line as `covered_pct` and `billable_amount`, and the billable lines go to
  billing as an invoice request keyed `work_order:{id}` by the `work_order_invoicing` job. The request id
  is kept in the work order's `invoice_reference`.
- Warranty coverage per line (I10-T2, field-service pack `0006`): work order lines gain the `travel`
  kind, covered by a warranty's `travel_covered_pct` (parts and labour by theirs); an entitlement's own
  percentages win over its warranty term's. The nightly `warranty_expiry_reminder` job tells a warranty
  entitlement's owner 30 days before it ends, once per end date (`entitlement.expiry_reminded_on`).
- Maintenance generation (I5-T2, field-service pack `0007`): a maintenance plan on an asset makes its
  work order (with one task per task template) `lead_days` before `next_due_on` through an M10 timer
  of kind `service.maintenance` that follows the date, or when the asset's latest meter reading rises
  `meter_threshold` above the reading at the last generation (daily `maintenance_generation` job).
  Each due date makes one work order (`maintenance_plan_ref`, `maintenance_due_on`); none is made
  while another of the plan is open; repeating plans skip missed periods instead of catching up.
- Return dispositions (I11-T2, field-service pack `0008`): `POST /api/v1/service/returns/{id}/dispositions`
  acts once on each inspected line of a received or inspected return: `refund` makes a draft credit note
  on the line's `invoice_line_ref`, `restock` a `return` stock movement into the return's
  `restock_location`, `replace` a draft no-charge replacement order; repair, scrap and return to vendor
  are recorded. Each line keeps what it made in `disposition_reference`; a repeat answers `already_done`.
- Technician candidates (I2-T1, field-service pack `0009`): `GET /api/v1/service/work-orders/{id}/candidates`
  ranks the technicians (`technician_profile`) who have the job's `required_skills` (`skill` or
  `skill:level`, else the incident type's), belong to the account's territory, are on shift and not on
  leave in its window, and carry its parts in their van stock (`include_without_parts=true` relaxes the
  last); on-time first, then by straight-line travel estimate and slack to `scheduled_end`. It assigns
  nothing.
- Major incidents (H1-T2, itsm pack `0003`): `POST /api/v1/service/tickets/{id}/major-incident` declares
  one: sets the commander and `declared_at`, pages whoever is on call on the chosen `oncall_schedule`
  (layers, members and overrides are now stored) and the commander, opens a bridge on the named video
  provider, and posts a status page incident with a first update to subscribers. `.../children` links
  tickets (`parent_ticket_id`); `.../resolve` sets `restored_at` and resolves the status incident.
- Vendor compliance reminders (W2-T1, vendor-supplier pack `0003`): each compliance document with an
  expiry date gets an M10 timer (`procurement.compliance_expiry`) 30 days before it, following the date;
  when it fires the vendor's owner and the document's owner are told once per expiry date
  (`reminded_for`), and again after the document is renewed to a new date.
- Requisition to purchase order (W3-T2, procurement pack `0002`, needs the finance pack's budget lines):
  `POST /api/v1/procurement/requisitions/{id}/submit` checks the requisition's `budget_line_ref` (block
  unless the line's `overspend` is `warn`) and opens a `procurement.requisition_approve` approval whose
  approvers come from the `procurement_doa_rule` matching its amount, category and cost centre;
  approval commits the amount on the budget line. `.../order` makes a draft purchase order (not for a
  vendor on hold) and moves the commitment to it; `.../cancel` and
  `POST /api/v1/procurement/purchase-orders/{id}/cancel` release it; `.../change` applies a new total
  within the rule's tolerance (10% by default) or opens a `procurement.po_change` re-approval.
  Approving a requisition by hand now needs `purchase_requisition.approve`.
- Sealed RFQs (W3-T4, procurement pack `0003`): an `rfq_bid`'s price, lead time and notes are sensitive
  fields no field profile grants, so staff other than administrators cannot read them; the `rfq_open`
  job copies them into readable `opened_*` fields at `deadline_at`, marks later bids `late` and closes
  the RFQ. `POST /api/v1/procurement/rfqs/{id}/award` awards an opened RFQ to one of its on-time bids
  with a reason. Vendors bid through a portal role granted `rfq_bid` create on their own rows.
- Survey kind (G14-T1): a `survey` metadata object lists questions (text, long text, number, rating,
  yes/no, date, choice, multiple choice); publishing it applies a changeset (layer `project`, scope
  `survey_<entity>`) that creates its `response_entity` with one attribute per question plus respondent,
  regarding record and submitted time. Republishing the same survey applies nothing; a new question
  only adds its field.
- Project budgets and invoices (V1-T2, finance pack `0003`): `POST /api/v1/projects/{id}/spend-check`
  checks a spend against the budget line linked to the project; `POST /api/v1/projects/{id}/invoice-proposals`
  sends billing an invoice request for the project's `account_ref`: `milestone` for one accepted
  deliverable's `invoice_amount`, `time_and_materials` for billable hours on approved timesheets at each
  person's billable rate. Deliverables and time entries keep the request in `invoice_request_ref`, so
  nothing is proposed twice; people without a rate are left out and named.
- Customer sign-off of change requests (V5-T1, platform changeset `0063`):
  `POST /api/v1/project/change-request/{id}/send-for-signoff` sends a pending, customer-facing change
  request's document to the customer's signer in a K4 envelope; when it is signed, the `change_signoff`
  job approves the change request as the sender (impact applied, project rebaselined), and a declined
  or voided envelope rejects it. `signoff_status` shows where it stands.
- Schedule builds (G17-T6, workforce pack `0002`): the `workforce_build_schedule` job
  (`attome_workforce::build_job::enqueue`) reads a planning group's members (`wfm_group_member`), stored
  forecast (`wfm_forecast_interval`), shift templates and leave, solves each day on a blocking thread
  under a deadline (300 s by default; at most 2,000 people and 31 days), and writes one draft
  `wfm_schedule` per run id with its assignments and `coverage_json` (requirement, coverage before and
  after) under the group's build lock. A retry of the same run replaces its own draft.
- Schedule routes (G17-T7): `POST /api/v1/workforce/groups/{id}/schedules/build` queues a build (202 with
  its run id); `GET /api/v1/workforce/schedules` and `GET /api/v1/workforce/schedules/{id}` read
  schedules with assignments and coverage; `PATCH /api/v1/workforce/assignments/{id}` (`If-Match`)
  checks the person's week against their rule set (422 `rule_breach: <codes>`) and needs a `reason` on a
  published shift, which the person is told; `POST /api/v1/workforce/schedules/{id}/publish`
  (`If-Match`) books every shift on the person's time (`resource_allocation`), supersedes the group's
  overlapping published schedule and tells everyone scheduled.
- Surveys on events (G14-T2): a survey's `send_on` (entity, field, value, recipient lookup; for example
  `service_ticket.status = closed`, `requester_id`) makes the `survey_send` job email the recipient a
  signed 30-day link when a record reaches the value, one per record. The link opens
  `GET /api/v1/surveys/form` (a public bilingual form; `/api/v1/surveys/respond` is its JSON twin), and
  the answers are checked against each question and stored once on the survey's response row.
- Day plan proposals (I2-T2): `POST /api/v1/service/day-plans/propose` answers ghost assignments for a
  day's unassigned work orders (or the ones named): each job goes to a technician the I2-T1 hard rules
  allow, by cheapest insertion into their route within their shift (08:00-17:00 without one), then moves
  that cut total travel, within a 10-second budget. Nothing is written.
- General ledger (W5-T1, new `attome-ledger` crate on the `ledger` module, `ledger` pack):
  `POST /api/v1/ledger/entries` posts a balanced journal entry in exact decimals into an open period
  (append-only; an unbalanced entry, a closed period or a heading account is 422);
  `POST /api/v1/ledger/source-postings` posts a source document through its `gl_posting_rule`, once per
  source; `POST /api/v1/ledger/periods/{id}/close` and `/reopen` are audited.
- Schedule what-if and hiring view (G17-T11): `POST /api/v1/workforce/schedules/{id}/what-if` recomputes a
  schedule's requirement, coverage and service level with a forecast multiplier, target or handling-time
  overrides and a headcount change, writing nothing; `GET /api/v1/workforce/groups/{id}/hiring-plan?months=6`
  answers required full-time people per month from the stored forecast against current members.
- Workforce self-service (G17-T8): `GET /api/v1/workforce/me/schedule` (the caller's own published
  shifts), `PUT /api/v1/workforce/me/preferences`, `POST /api/v1/workforce/swaps` (approved and applied at
  once when the colleague's rules hold and they are free then, else waiting), `POST
  /api/v1/workforce/swaps/{id}/decide` for planners, and `GET /api/v1/workforce/coverage-impact` listing
  the intervals a person's leave would leave short.
- Workforce agent tools (G17-T15): `workforce.coverage`, `workforce.explain_gap`, `workforce.my_next_day_off`
  and `workforce.propose_fix` (free members who could cover each short interval, as a proposal). They read
  only, work on draft schedules and refuse a published one.
- Project Gantt (V1-T1): `GET /api/v1/project/{id}/gantt` answers the work items with dates, critical-path
  flag and float, their dependencies and the latest baseline's planned dates; the work plan tab's
  Timeline view draws them as bars over a day scale, critical items marked, the baseline under each bar
  and dependencies as links (English and Arabic labels).
- Intraday management (G17-T9, workforce pack `0003`): for planning groups with `intraday_enabled`, the
  `workforce_intraday` job (every 15 minutes) scales the rest of today's forecast by actual volume so far
  (service tickets on the group's channel) and proposes an overtime offer for each run short by more than
  one person, and time off for each run over. `POST /api/v1/workforce/offers/{id}/send` tells the people
  who could take it; `POST /api/v1/workforce/offers/{id}/accept` lets the first one take it, adding or
  trimming their shift. Both are audited.
- Collections follow-ups (AI5-T2, migration `0195`): the follow-up scan also runs each active
  `ai_collection_rule`, writing invoices coming due, overdue invoices and subscriptions coming up for
  renewal to the follow-up ledger (new reasons `invoice_due`, `invoice_overdue`, `renewal_due`), at most
  once a day per record, skipping invoices with an open payment promise and records at the rule's
  `max_reminders`.
- Scheduled report delivery (P3-T1): a report schedule's `recipients` (user ids or addresses) each get
  their own run under their own access instead of one run as `run_as`; each completed run is sent to its
  recipient in the app, or also by email with `delivery = email_link`, unless it is empty and the
  schedule says `skip_if_empty`; a failed scheduled run alerts the schedule's owner.
- Meeting briefs (AI6-T2): the `meeting.brief` AI action writes a one-page brief for a meeting activity
  from its account, up to 10 open deals and 10 open cases, the 5 latest activities and 10 open tasks,
  read as the meeting owner (and the asker) so it holds nothing either cannot read. It is written in the
  meeting's language, else the owner's locale, within the AI budget, into the meeting's one
  `ai_meeting_brief` row (refreshed on a rerun; `failed` with no text when generation fails). The prompt
  is `meeting.brief/v1`; agent policies can list the action.
- Meeting briefs made unasked (AI6-T3): the `ai_meeting_brief_scan` job (every 15 minutes) queues one
  `ai_meeting_brief` job for each meeting starting 60 to 75 minutes ahead that is not cancelled and has
  no brief; the job runs `meeting.brief` as the meeting owner through the AI gate and sends them an
  in-app notice. The new setting `ai.meeting_briefs` (user or deployment, on by default) turns it off.
- Meeting notes (AI6-T4): the `meeting.notes` AI action reads a recording's transcript (`transcript_ref`
  is the recording document; its N22 transcript, under the document's access) and writes draft
  `ai_meeting_notes`: summary, decisions, action items and proposed record updates in the transcript's
  language. Long transcripts are summarised in parts and merged (`meeting.notes_merge`). A proposed update
  is kept only for the meeting's record or account, a real non-system attribute, a quote found in the
  transcript, and a record the caller may update; nothing is applied. `action_items_json` holds
  `{action_items, record_updates}`; confirmed notes are never rewritten.
- Confirming meeting notes (AI6-T5): the `meeting.confirm_notes` AI action marks draft notes confirmed
  under the `row_version` the person read, makes each chosen action item an open task on the meeting,
  and proposes each chosen record update through `record.update_field` (its allow-list, approval and
  daily cap decide). Each task and proposal records an `agent_task` outcome row.
- Meeting routes (AI6-T6): `GET /api/v1/ai/meetings/{id}/brief` (anyone who may read the meeting),
  `POST /api/v1/ai/meetings/{id}/brief/regenerate`, `POST /api/v1/ai/meetings/{id}/notes` with
  `{transcript_ref}` (202; queues the `ai_meeting_notes` job, one per meeting, transcript and person) and
  `POST /api/v1/ai/meetings/{id}/notes/confirm` with `If-Match` and the chosen item indexes. The POSTs
  invoke the meeting actions through the gate as the caller.
- Meeting-notes evaluation (AI6-T8): `crates/engine/attome-ai/tests/fixtures/meeting_notes.json` holds five
  Arabic and five English made-up meetings with their expected decisions and action items and a recorded
  model output; `ai6_eval_notes_recall` replays them through the notes parser and fails under 80% recall.
- Meeting panels (AI6-T7, `@attome/xrm/ai`): `xrm-ai-meeting-brief` shows a meeting's brief in its own
  language's direction with a "make again" button; `xrm-ai-meeting-notes` asks for notes from a recording,
  shows the summary and decisions, and lists action items and proposed record updates (each with its
  transcript quote) as checkboxes; confirm sends only the checked ones under `If-Match`. English and
  Arabic labels (`aiMeeting.*`).
- Collections actions (AI5-T3): `collections.send_reminder` (Consequential: an agent's call waits for
  approval) emails a collections item's reminder from its rule's template in the customer's language, every
  amount, number and date filled from the invoice or subscription; `collections.record_promise`
  (Reversible) records an `ai_payment_promise` with the customer's own words. Rules on `whatsapp` or `sms`
  are refused until those channels are sent. Both record `agent_task` outcomes.
- Hand-off card and list (AI7-T6, `@attome/xrm/service`): the ticket form shows the ticket's newest hand-off
  (summary, reasoning, from and to with an agent, person or queue icon, status) with Accept and Hand back to
  agent (a note is required; If-Match); `/service/handoffs` lists what waits for me or my queues. English
  and Arabic (`serviceHandoff.*`).
- Hand-off routes (AI7-T5): `GET /api/v1/service/handoffs` (waiting for me or my queues),
  `POST /api/v1/service/handoffs/{id}/accept` and `.../return` (`{note}`), both with `If-Match`, and
  `POST /api/v1/service/tickets/{id}/handoff` (`{to_kind, to_ref, summary, reasoning}`) for a person handing a
  ticket to a person, a queue or an agent; `GET /api/v1/service/tickets/{id}/handoffs` lists a ticket's hand-offs.
- Hand-back to the agent (AI7-T4): the `ai_handback` job resumes the agent session that handed the ticket off
  with the person's note as its next turn when that session is still live, or starts a new session of the
  same agent for the person who returned it, its first turn carrying the ticket, the summary, the reasoning
  and the note. A revoked or paused session is never resumed; a retried job does nothing.
- Agent hand-off to a person (AI7-T3): the `handoff.to_person` AI action (Reversible) hands a ticket the
  caller can see to a person, queue or agent the caller can see, with a structured summary and required
  reasoning, through the service hand-off ledger; it records an `agent_task` outcome under rule
  `ai.handoff`, which agent performance counts. `bot.handoff` is unchanged for web chat.
- Service resolver agent (AI2-T1, platform changeset `0065`): the `service_resolver` agent (a draft until an administrator
  activates it) with its Service Resolver policy: read the case and the knowledge base, answer from it, update the case,
  translate, draft a reply and hand the case to a person, capped at Reversible with session and daily limits, so refunds and
  credits wait for a person. Its Arabic and English evaluation cases are `tests/fixtures/service_resolver.json`.
- Agent behaviour tests (AH5-T6): `tests/agent_behaviour.rs` covers a burst that pauses and suspends an agent and
  notifies its owner, an agent in its learning week left alone, and no job switching a stopped agent back on.
- Work done by agents (AK3, migration `0201`): a change-feed consumer counts, each minute, the completions of
  every active work measure (`ai_work_measure`) by agents and by people, from each event's initiator, with the
  day's ticket hand-offs. Counts are kept in `ai_work_share_daily` and rebuildable through
  `POST /api/v1/admin/ai/work-share/rebuild`. `GET /api/v1/admin/ai/work-share` and `.../{process_key}/events`
  read them, and the new page `/ai/agents/work-share` is linked from agent performance.
- Bulk edit dialog (B5-T4): the entity list's bulk edit now runs through `/bulk-edit`. It edits the selection or every
  record matching the current filters, with several operations (set, clear, add or remove an option, increase a
  number) and a preview. Results list each record not changed, linked, with the reason in the user's language. The
  edit can be undone, run without automation, and saved by name (new per-user setting `records.bulk_actions`) to run
  again. `POST /api/v1/{entity}/bulk-edit` and its undo now return `record_ids`, the records in item order.
- Roll an agent back to a time (AH2): `GET /api/v1/admin/ai/agents/{id}/rollback-preview?since=` and
  `POST /api/v1/admin/ai/agents/{id}/rollback` (admin or `ai_agent.supervise`; `since` in the past and inside
  `retention.audit_days`) revoke the agent's live sessions, then undo every session of the agent since then in one
  `agent_since` undo run, newest first, with the session undo's checks. The agent sessions screen gains "Roll back agent
  since…" with a time picker, the session count and the preview. `tests/agent_run_undo.rs` covers single-session undo
  (AH1-T7) and the rollback.
- Bulk edit without automation (B5-T3, migration `0200`): `POST /api/v1/{entity}/bulk-edit`, its `/undo` and
  `POST /api/v1/{entity}/bulk` accept `quiet: true` with the new `records.bulk_quiet` privilege (platform changeset
  `0070`); the records change through the normal path but their change events are marked `quiet`, so they start no
  workflow entry trigger (nor an agent a flow runs) and notify no follower. Change events gain a `quiet` column, and a
  quiet edit waiting on its approval runs quiet once approved.
- Agent-drafted label translations (A20-T2): with languages named in the new setting `i18n.draft_locales` (none by
  default), an hourly job (`label_translation_drafts`) translates up to 100 untranslated entity, attribute and choice
  labels per language through `text.translate` (glossary, cache, model approval and budget as usual) and stores them as
  `draft` for the workbench's review; a person's reviewed translation is never replaced.
- Model usage rows (Z9-T5, migration `0199`): every budgeted model call writes an `ai_usage_event` row with the person,
  the agent session when an agent made it, the feature, the model that answered, its prompt, completion and cached tokens,
  its cost when the model has a configured price, and its latency.
- Agent discount limit (AH4-T1): an agent object may set `limits.max_discount_percent` (0–100); an agent's step whose
  `discount_percent` is above it is refused with `discount_above_agent_limit` before it runs, so a person gives that
  discount.
- Agent attribution on engine writes (AK3-T1, migration `0198`): every agent action now runs inside
  `attome_core::agent_scope`, so the record audit headers and change events its engine writes name the agent's session
  (`initiator` 1) instead of reading as the person's own; `entity_change_event` gains `initiator` and `agent_session_id`.
  Agent run undo and agent baselines read exactly these.
- Agent behaviour on the performance page (AH5-T5): `GET /api/v1/admin/ai/agents/{id}/behaviour` (administrators) gives an
  agent's status, baseline, last 24 hours and last automatic stop; the agent performance page shows them for the chosen
  agent with an hourly writes chart, and a stopped agent's reason with a Switch back on button (the agent's ordinary
  update with If-Match). English and Arabic.
- Agent activity rules (AH5-T4): the four built-in departure rules are `behaviour::RULES`, and `behaviour::stop_agent`
  stops the agent an activity event names through the same trip as the check, ready for owner-added watcher rules.
- Agent stop on a departure (AH5-T3): when the five-minute check finds a departure, the agent's live sessions are paused
  (`automatic: <kind>`), the agent is set `suspended` (which new sessions already refuse) with a Configuration audit
  event, and its owner and the administrators are alerted with what departed; only a person sets it back to active.
- Agent departure check (AH5-T2): every five minutes (job `ai_agent_behaviour_check`) each agent with seven days of
  history has its current hour compared with its baseline: writes or deletes above the mean plus four standard deviations
  (and at least 20 writes or 5 deletes), an entity it never wrote, or writes in an hour it does not usually work.
  Departures are logged; stopping the agent follows in AH5-T3.
- Agent activity baselines (AH5-T1, migration `0197`): the hourly job `ai_agent_behaviour_rollup` writes each agent's
  completed record writes, deletes and outside calls or messages per hour, with the entities it wrote
  (`ai_agent_activity_hourly`), and at 03:00 UTC its 28-day baseline (`ai_agent_baseline`: mean and spread per hour with
  quiet hours as zero, usual entities and usual hours of the day), which AH5-T2's departure check compares with.
- Undo run on the agent sessions screen (AH1-T6, `@attome/xrm/ai`): each session row has Undo run, which previews the plan
  in three groups (will be put back; skipped because a person changed it, with the attribute names; cannot be undone,
  with why), then Undo now starts it and follows the run every two seconds until it ends. English and Arabic.
- Agent run undo routes (AH1-T5): `GET /api/v1/ai/agent-sessions/{id}/undo-preview` lists the planned steps,
  `POST /api/v1/ai/agent-sessions/{id}/undo` (202) starts the undo with an `Ai` audit event, and
  `GET /api/v1/ai/undo-runs/{id}` gives the run's status, counts and items; the session's owner or a holder of
  `ai_agent.supervise` only.
- Agent run undo execution (AH1-T4, migration `0196`): `attome_ai::undo::start_undo` stores the plan as an `ai_undo_run`
  with one `ai_undo_item` per step (the step kept in the new `step` column) and queues the `ai_undo_run` job, which applies
  each pending item as the person who asked with the planned `row_version` (a record changed meanwhile is skipped, never
  overwritten), commits each outcome on its own so a restart resumes, and ends the run `done` or `failed` with counts.
- Agent run undo plan (AH1-T3, `attome_ai::undo::plan_undo`): from a session's changes, per record and newest first, plans
  setting back each attribute still as the agent left it, skips (and names) the attributes a person changed since,
  soft-deletes what the agent created unless someone edited it, restores what it soft-deleted, and lists hard deletes and
  every message sent or outside call as not undoable. Writes nothing.
- Agent run changes (AH1-T2, `attome_ai::undo`): `collect_session_changes` returns every record change one agent session
  made, newest first, with each field's old and new value (opened with the record's audit key when crypto-shredding is
  on; sensitive and credential fields, and records whose key was destroyed, are marked not restorable), and
  `collect_external_effects` the completed calls that reached outside or sent a message, which cannot be undone.
- Agent message limits now count `followup.send_message`, `collections.send_reminder` and `lead.send_message` as
  messages sent (`max_messages_per_day`): the message-send rule also matches `*.send_message` and `*.send_reminder`.
- Agent permission cases (AH7-T1, `attome_ai::permission_test`): `negative_cases` lists, from an agent's policy, its
  capability packs' actions, its owner's privileges and the entities, every call the gate must stop (outside the
  allow-list, above the ceiling, a privilege the owner lacks, an entity the owner cannot read) and every Consequential
  call that needs approval; `positive_cases` lists the calls that must go through.
- Decision outcomes (O10-T1, platform changeset `0069`, `attome-dashboard`): executing a decision records `executed_at` and
  its outcome metric's latest value as `outcome_before`; the daily job `dashboard_decision_measure` takes each executed
  decision whose `measure_at` has passed, reads the metric's first value since then as `outcome_after`, and writes
  `actual_delta`, `effectiveness` (actual ÷ expected delta) and status `measured` with a business event.
- Metadata versions page (Y8-T12, `@attome/xrm/core/admin/metadata-versions`, `/xrm/admin/metadata-versions`): the
  published configuration versions newest first with the current one marked, each version's node switch times, and a
  Roll back button that asks first and then points every node at the version before the current one. New route
  `GET /api/v1/admin/metadata/versions` (administrators) lists the versions with how many nodes serve each.
- Sales orders from quotes and won deals (D10-T2, `attome-sales`, sales pack `0026`):
  `POST /api/v1/sales/quotes/{id}/order` and `POST /api/v1/sales/opportunities/{id}/order` make a draft order, once per
  source, with the quote's or deal's lines; `POST /api/v1/sales/orders/{id}/confirm` runs the account's credit check for
  the grand total, locks the lines' prices, files a billing invoice request keyed on the order and moves the order to
  `confirmed`, which the pack's new rules then lock. Orders gain `opportunity_ref`; order lines gain `description` and
  `is_locked`. `attome-sales` now depends on `attome-billing`.
- Credit limits and credit hold (F5-T12, `attome-billing`): `payment::credit::credit_check` refuses a sale on credit to an
  account on hold, over its credit limit (open balance from its invoices' stored open totals plus the new amount) or,
  with `billing.credit.block_overdue`, with an overdue invoice; `GET /api/v1/billing/accounts/{id}/credit` shows it. With
  `billing.credit.auto_hold`, the nightly job `billing_credit_hold` puts accounts with invoices more than
  `billing.credit.hold_after_days` (30) past due on hold. Three new settings.
- Operations agent (AK2-T1, platform changeset `0068`): `ops.report` (administrators, reads only) gives the nodes and their
  versions, the services this node depends on, the backups in `backup.dir` with the last restore drill, the database and
  backup sizes, each SLO class's status, and the routine actions they call for (a stale or missing backup, backups off, no
  passing drill in 35 days, a service down, writes paused, a silent node, mixed versions, an SLO over budget), each naming
  its fix. Every Monday from 06:00 UTC the same report and proposals go to every administrator as a weekly digest (job
  `ai_ops_weekly_digest`). The `ops_agent` (a draft) reads only, through its Operations policy.
- HR case access (W8-T1, human-resources pack `0004`): the HR Specialist role reads and works every HR case, confidential
  ones included, and manages the HR offerings; a new Employee role raises cases and sees only its own; a new case is not
  confidential unless set. Other ticket roles are kept off confidential cases by a grant condition the deployment adds
  (packs README).
- Inbox-to-record agent (AI3-T1, platform changeset `0067`): the `inbox_to_record` agent (a draft until an administrator
  activates it) with its Inbox to Record policy: read an inbound email and its attachments, classify it, extract its
  fields, find, create or update the lead, case or order, file the email on that record with the new Reversible action
  `inbox.file_message` (a `communication_link` row, so the email and its attachments show on the record too) and
  acknowledge the sender with `email.send`, which waits for approval or its undo window. `email.send` and
  `inbox.file_message` join the policy choices. Its Arabic and English evaluation cases are
  `tests/fixtures/inbox_to_record.json`.
- Lead qualifier agent (AI1-T1, platform changeset `0066`): the `lead_qualifier` agent (a draft until an administrator
  activates it) with its Lead Qualifier policy: read, research, update and assign the lead, and two new Consequential
  actions that reach the lead, `lead.send_message` (an email on the lead) and `lead.book_meeting` (a meeting on a D20
  booking page at an offered time, in the lead's name). Both wait for a person's approval and refuse unless the lead holds
  a grant for the `sales_outreach` consent purpose on email. Its Arabic and English evaluation cases are
  `tests/fixtures/lead_qualifier.json`.
- Customer 360 (G15-T1, `@attome/xrm/core/entity`): the account and contact pages show `xrm-customer-360`, the
  customer's open deals, open tasks, unpaid invoices, active entitlements, assets and people (each loading its first
  five and its count when opened, and hiding where its entity is not installed), the recent timeline and an AI summary
  on request; the same component serves the agent workspace's context panel.
- Community forums (G13-T1, new `community` pack): forum categories, threads with an accepted answer, posts,
  votes and ideas with statuses; business rules hold a new thread, post or idea with a link or a blocked term as
  `pending` for the moderation queue (a stored query and a Community menu); Community Moderator and Viewer roles.
- Inter-company postings (W5-T2, ledger pack `0002`): `POST /api/v1/ledger/intercompany` posts both companies' entries in one
  transaction (due-from and income in the first company's books, expense and due-to in the second's, from each pair's
  `gl_intercompany_account`), linked by `intercompany_ref`; `GET /api/v1/ledger/group-trial-balance?from&to` leaves
  linked entries out, eliminating them from group figures.
- `docs/workforce.md` documents workforce management (G17-T17): the records, the staffing requirement, schedule builds and
  publishing, what-if and hiring plans, staff self-service, intraday offers, the agent tools, and what is not built yet.
- AI outcome quality (O11-T1): `record.ai_field`, `record.classify`, `knowledge.answer` and `route.classify`
  declare the `ai_suggestion` outcome kind, so their suggestions now reach the outcome ledger (before, its
  dual-write refused them). `GET /api/v1/admin/outcomes/quality/by-model` and `.../by-agent` (`?days=`, default
  30) report proposals, measured, accepted, edited and rejected counts, acceptance rate and mean effectiveness.
- Export formats (P4-T1): CSV, XLSX and the new PowerPoint (`pptx`) report format write a text cell that starts with
  `=`, `+`, `-`, `@`, a tab or a carriage return as text (prefixed with `'`), for report runs and data exports
  alike; the deployment setting `records.export_formula_guard` (on by default) turns it off. A `pptx` report run
  is a title slide and the rows as tables, 12 a slide, Arabic laid out right to left, at most 600 rows.
- Ticket hand-offs (AI7-T2, `attome-service::handoff`): an agent or a person hands a ticket to a person
  (assigned at once), a queue (moved there unassigned) or an agent, with a summary and reasoning, at most one
  waiting per ticket; only the person it names or a member of the queue accepts it, and only the ticket's
  assignee returns an agent's hand-off with a note, which queues the `ai_handback` job. Each step is a
  business event on the ticket's timeline.
- Agent performance screen (AI8-T6, `/ai/agents/performance`): per-agent tasks, resolution, accuracy,
  hand-off rate, estimated time saved, tokens and cost per task ("no price set" when some tokens had no
  price) over a date range; an agent's daily trend (the dashboard chart) and days, each day's number
  opening the runs behind it. English and Arabic (`aiPerformance.*`), numbers in the page's locale.
- Agent performance routes and action (AI8-T4/T5): `GET /api/v1/admin/ai/agents/performance?from&to`
  (each agent's sums and the rates read from them: resolution, accuracy, hand-off rate, cost per task),
  `GET /api/v1/admin/ai/agents/{id}/performance/daily` and `GET /api/v1/admin/ai/agents/{id}/runs?day&metric`
  (the outcome rows or sessions behind one number, keyset-paged), administrators only, with no message
  text or record values; the read-only `agent.performance` action answers the same for the operations
  agent and MCP.
- Agent performance rollup (AI8-T2/T3): `ai_agent_daily_stat` is computed per agent and UTC day from the
  outcome ledger's `agent_task` rows (done, resolved, measured, effectiveness, hand-offs), the agent's
  message tokens and their price (configured prices, else the approved model catalogue; unpriced tokens add
  no cost and leave `cost_unit` empty) and an estimated time saved per task source. The
  `ai_agent_stats_rollup` job rolls up yesterday once the UTC day reaches 02:00;
  `POST /api/v1/admin/ai/agents/performance/backfill` (`{from, to}`, at most 400 days, administrators,
  audited) queues a range. A rerun replaces the day.
- Promises read from replies (AI5-T4): every five minutes the `ai_promise_extract` job reads new inbound
  messages on invoices with an open collections item and, through one budgeted model call answering strict
  JSON (Arabic or English, Arabic digits included), records a promise with a date as an
  `ai_payment_promise` pending staff review; a duplicate for the same invoice and date is skipped. Prompt
  `collections.extract_promise/v1`.
- Collections panel (AI5-T7, `@attome/xrm/ai`): the invoice form shows `xrm-ai-collections-panel` with the
  invoice's reminders and payment promises (amount, date in the viewer's calendar, the customer's words);
  confirm or reject a promise an agent read, mark an open one kept or broken, each with `If-Match`. English
  and Arabic labels (`aiCollections.*`).
- Daily collections (AI5-T5): the follow-up scan finds collection reminders from 08:00 in the deployment's
  `core.time_zone` each day, and a collections item's run sends its reminder as the owner while the rule
  is active and has reminders left (no customer email or an unsent channel reminds the owner instead).
- Collections routes (AI5-T6, platform changeset `0064`): `GET /api/v1/ai/collections/invoices/{id}/promises`
  and `.../reminders` (read access to the invoice), `POST /api/v1/ai/collections/promises/{id}/confirm` and
  `.../reject` (review of a promise an agent recorded; `ai_payment_promise` gains `review_status`,
  `reviewed_by`, `reviewed_at`) and `POST /api/v1/ai/collections/promises/{id}/status` (`kept` or
  `broken`), each under `If-Match` and update access to the invoice. A rejected promise no longer holds
  reminders back.
- `docs/agents.md` describes hand-offs between agents and people (AI7-T8): the ledger, accepting, handing back and what
  the agent receives, and that queues, claims and live routing stay with their own engines.
- `docs/agents.md` describes agent performance (AI8-T7): what each figure means, the time-saved estimates, the price
  source, the nightly recompute and the runs behind each number.
- `docs/agents.md` describes collections and renewals (AI5-T8): rule kinds, offsets, the email channel, `max_reminders`,
  approval for an agent's send, amounts from the invoice, and the `/api/v1/ai/collections/...` routes.
- `docs/agents.md` describes meeting briefs and notes (AI6-T9): when briefs are made, what they read and
  how they respect record access, notes from transcripts, and confirmation with gated record updates.
- Metric snapshots are banded (P9-T6): new rows say `on_track`, `at_risk` or `off_track` (and `failed`)
  instead of `ok`, `warn` and `crit`. A target's `at_risk_tolerance` (percent of the target) makes a
  near miss at risk and a bigger miss off track, for higher-is-better, lower-is-better and band metrics;
  the explicit thresholds still apply and the worse band wins. Each dimension member is banded against
  its own target (`dimension_value`), else the total's. Older rows keep their values and read as the
  matching band; alerts treat both the same.
- Commission plan acceptance, spiffs and draws (F10-T10, commission pack `0005`):
  `POST /api/v1/commission/plans/{id}/send-for-acceptance` renders a K3 plan document per participant of
  the latest published version and the `commission_acceptance` job sends it as a K4 signature envelope;
  a completed envelope marks the participant `accepted` and releases their `held` payouts (runs hold the
  payout of a participant asked to accept who has not). A component with its own `starts_on`/`ends_on`
  (a spiff) pays only on credits inside that window. Draws: a recoverable draw pays at least the draw
  and recovers the shortfall from later excess earnings; a non-recoverable one pays the larger of draw
  and earnings. Payouts keep `earned`, `draw_ref` and `draw_balance_change`; a repeated run for a period
  undoes its earlier draw change first.
- Commission recalculation previews (`comp_recalc_preview`, commission pack `0003`): publishing a plan
  or crediting an open period recomputes it into per-participant previews (current and recalculated
  amount) without touching statements; `POST /api/v1/commission/periods/{id}/recalc/apply` starts the
  calculation runs and marks the previews applied. Closed periods are never previewed.
- `POST /api/v1/commission/plans/{id}/publish` compiles a plan's draft version and publishes it with the
  hash of what compiled; overlapping or unreadable rate tables are refused with the component named.
- Commission credits from won deals: each revenue split of a deal at `closed_won` credits its member's
  plan participation once (keyed by the split), dated on the close date; a credit dated in a closed
  period lands in the next open one with an adjustment naming the closed period.
- `POST /api/v1/sales/opportunities/{id}/change-owner` moves a deal to a new owner in one transaction:
  the new owner's share and team membership, the old owner kept with a role or removed, and their
  splits moved or kept, with an owner-change Access event.
- Default deal teams: a new deal gets its owner's default team members (each with their share and
  Access event; a member whose roles do not allow the access is skipped).
  `POST /api/v1/sales/opportunities/{id}/team/copy-account-team` copies account team members with the
  given roles onto a deal on request; `POST /api/v1/sales/default-team/preview` lists the caller's open
  deals their default team would change and `.../apply` queues a job that adds the missing members.
- Deal teams: `POST /api/v1/sales/opportunities/{id}/team`, `PATCH` and `DELETE .../team/{member_id}`
  add, change and remove members; a user member gets a view or act share of the deal in the same
  transaction (refused above what their own roles allow, `access_above_role`), the owner cannot be
  removed, and each change writes an Access event. `opportunity_team_member` is now written only
  through these routes.
- Deal splits: `PUT /api/v1/sales/opportunities/{id}/splits` replaces a deal's splits under its lock,
  checks that each revenue split type totals 100% and that members are on the deal's team, and stores
  each split's amount (rounded once, remainder to the owner). On a won deal the change needs a reason
  and waits on approval (`sales.split_change`), applied only if the deal has not changed since.
  `opportunity_split` is now written only through this route.
- Agent actions `commission.explain_line` (a statement line's stored explanation, under the caller's
  record rules and field grants) and `commission.draft_plan_from_policy` (checks a plan drafted from a
  policy document compiles and returns the normalised draft; writes nothing).
- Commission period close: `POST /api/v1/commission/periods/{id}/submit` (`If-Match`) puts an open
  period in review and opens a finance approval (`commission.period_close`) regarding it; approval
  locks the period and approves its calculated payouts, rejection reopens it with the comment. A
  calculation run never recalculates an approved or locked period.
- Commission disputes and adjustments: `POST /api/v1/commission/disputes` (the line's owner),
  `POST /api/v1/commission/disputes/{id}/decision` (accept, reject or adjust) and
  `POST /api/v1/commission/adjustments` (reason required); an adjustment above the new
  `commission.adjustment_approval_amount` setting (default 1000) answers `202` with an approval
  request and is written only when that approval executes (`commission.adjustment_apply`).
- Commission statements: `GET /api/v1/commission/statements/me?period_id=` and
  `GET /api/v1/commission/statements?period_id=&participant_id=` list statement lines, adjustments and
  clawbacks under the commission roles' record rules, amounts hidden without the amount field grant;
  `POST /api/v1/commission/estimate` prices one of the caller's opportunities in the open period and
  writes nothing. Calculation runs now stamp lines and payouts with the participant's user as owner.
- Commission calculation runs: `POST /api/v1/commission/periods/{id}/runs` (privilege `comp_run.create`,
  `409` on an approved or locked period) queues a run that computes statement lines and payouts per
  participant in batches, resuming from its cursor after a restart.
- A/B variants for feature flags: a subject's variant comes from a stable hash of the flag and the
  subject, split by the variants' weights, and outcomes are recorded per variant for comparison
  (migration `0099`).
- Role grants can end: `POST /api/v1/admin/security/users/{id}/roles` takes `valid_until` (in the
  future) and `reason` (migration `0098`); an hourly job removes grants past their end exactly as an
  administrator removing the role would, with its audit event and the user's sessions ended.
- Nurture programmes with tracks move people to the best-fitting track (stage, then interest, then
  language) when those change, keeping what they have already seen; acquisition-only programmes let
  go of anyone who becomes a customer.
- The marketing-to-sales hand-off SLA: a hand-off is due after the programme's business hours (8 by
  default, Sunday to Thursday 09:00 to 17:00 Riyadh time); every five minutes the overdue ones are
  marked and the assignee's manager notified once, for programmes with the SLA on.
- Marketing lists refresh: a segment's people come from its stored query as the list's owner sees
  them, combinations include, intersect or exclude other lists in order (five deep, cycles refused),
  account lists expand to contacts or decision makers, and each refresh writes the joins and leaves
  as membership events; scheduled lists refresh hourly or daily on their own.
- Bounces and complaints reach the person: a nightly pass marks the email of a contact or lead whose
  address hard-bounced `invalid`, and withdraws marketing consent on email for each complaint, once.
- Target account lists (migration `0097`): each account on a list is rescored nightly from its
  contacts' activity of the last 90 days, with the buying roles covered and missing, and moves from
  identified to aware to engaged on its own.
- Referrals (migration `0096`): each contact gets a readable referral code; a lead arriving with it is
  attributed once (self-referrals by the same email or phone are refused), and when the lead converts
  the referrer earns 500 loyalty points, once.
- Loyalty points (migration `0095`): an insert-only ledger per member; a fulfilled order earns a point
  per whole unit of its total once, valid 12 months; redemption checks the balance; due points expire
  first in, first out; tiers come from the points earned in the last year.
- Timers (migration `0094`): one `timer` table for every point in time the platform waits for, with a
  sweep every 15 seconds that claims due timers once (`SKIP LOCKED`) and runs each as its own job.
- Consent ledger (migration `0093`): every marketing consent grant and withdrawal is an insert-only
  event with its proof, and the current state per person or account, purpose and channel is kept in
  the same transaction; the send gate allows a message only with a grant in force and no account-wide
  opt-out, failing closed otherwise. `POST /api/v1/consents/withdraw` takes an optional `channel`
  and writes the ledger; anonymous form captures wait for confirmation before they count.
- Workflows have an "Assign Owner" node: it sets a record's owner from a team, queue or role by round
  robin (remembered per node, migration `0092`), fewest records, skills, territory owner or rules,
  falling back to a queue when nobody fits.
- Watch-only website sources import nothing (the import route refuses them) and report each page
  whose text changed as a `webcrawl.page_changed` change event with the added and removed lines.
- Website crawls are scope-aware and polite: include and exclude patterns (exclude wins), sitemap
  seeding limited to pages changed since the last crawl, `If-None-Match`/`If-Modified-Since` with
  304 or an unchanged text hash leaving the stored page alone, the site's `Crawl-delay` or one
  second between requests, an `AttomeCrawler/<version>` user agent, and a stop after 20 errors in a row.
- Website sources on a `daily` or `weekly` schedule recrawl by themselves: an hourly job queues one
  crawl per due source, never one already queued or running, and nothing while webcrawl is off.
- Recurring revenue: a nightly snapshot of each account's MRR per currency (migration `0091`) and
  `GET /api/v1/billing/metrics/recurring?as_of=&period_days=` (privilege `subscription_metrics.read`)
  with MRR, ARR, new, expansion, contraction, churn and net retention per currency.
- `POST /api/v1/sales/call-lists/{id}/claim` (privilege `call_list.call`) gives a caller the next
  pending member of a call list, never the same one to two callers; members with do-not-call, no
  `sales_calls` consent (when that purpose exists) or too many attempts are skipped, and those outside
  their country's calling hours or over the daily limit are snoozed, each with a stored reason.
- Forecast cells fill themselves: deals carry a forecast category (on the deal or from its stage, sales
  pack 0015), and a nightly job sums each open period's deals per owner and category, rolls them up
  through the position tree, keeps adjusted amounts, and snapshots every cell once a week.
- Deal risk: every open opportunity is scored nightly from 0 to 100 (quiet for 14 days, close date
  pushed, no decision maker or economic buyer, stalled past 1.5 times its stage's median, close date
  passed), with the reasons on the deal and an "At Risk" deals query (sales pack 0014).
- Points scoring runs: `points_model` and `points_rule` define fit rules (rule-language conditions on
  the lead or contact) and behaviour rules (activities of a type, fading with the model's half-life);
  a nightly job stores each record's score and its reasons in `points_score`.
- Supplier SLAs: setting a ticket's `supplier_vendor_id` (with `supplier_target_minutes`) starts a
  supplier clock; it stops when the work comes back or the ticket resolves, and is met or breached
  against the supplier's own target, reported per supplier apart from the customer's SLA.
- Tasks have checklists (`task_checklist_item`) and repeat: a completed task with a
  `recurrence_rule` (`weekly`, `monthly`, `FREQ=...;INTERVAL=n`) gets its next task, with a fresh copy
  of its checklist, within 15 minutes.
- Approved contract amendments take effect on their date: the nightly key-date run folds their changed
  terms into the contract's current terms (and end date) and marks them effective.
- Counterparty matching for contracts: `POST /api/v1/contract/counterparty-match/run` (administrators)
  queues a job that proposes an account for each contract naming its counterparty only as text
  (Arabic spelling variants folded, exact name then whole-word prefix); `POST
  /api/v1/contract/counterparty-proposals/{id}/decide` confirms (setting the contract's account) or
  dismisses a proposal, with the new `contract.counterparty_confirm` privilege.
- Contract key dates run nightly: each active contract's notice deadline is kept current, a
  "Renew, renegotiate or terminate" task opens for its owner 30 days before it, obligation owners
  are reminded 7 days before a due date, overdue obligations go to the contract owner, and a
  completed recurring obligation (`monthly`, `quarterly`, `FREQ=...;INTERVAL=n`) creates the next.
- Staged imports with a mapping match choice cells to their stored values or labels, folding Arabic
  spelling variants, case and separators; text matching nothing is reported on its row.
- Price resolution for sales lines (account price, then contracted price, then the price list with
  quantity breaks and unit conversion) and the CPQ pricing waterfall that records each step.
- Rule language V2 functions: `normalize_ar`, `concat`, `substr`, `replace`, `abs`, `floor`,
  `ceil`, `power`, `clamp`, the currency functions `round_currency`, `convert` (rates supplied by
  the caller's context) and `minor_units`, and `matches(text, pattern)` with a literal,
  size-limited, linear-time pattern; V1 expressions are unchanged.
- Procurement engine and pack (`procurement` module): requisitions, purchase orders, goods
  receipts and vendor bills, a budget check (warn or block) and monthly vendor scorecards.
- GRC regulatory changes linked to the controls, requirements and policies they touch; metric
  governance (scorecards, commentary, certification, dimensions, cascading targets) and a
  notification when a metric crosses into a worse status; call-analysis entities with tracker
  matching; scan-action bindings.
- Database tables for nurture state and hand-offs, list membership, property layers,
  deliverability rollups and DMARC reports, website events (monthly partitions), metric snapshot
  dimensions, calendar v2 and the lineage graph (migrations 0082 to 0090). New migrations must be
  expand-only; removals go to the contract set (`crates/apps/attome/contract/README.md`).
- Metered usage: `POST /api/v1/billing/usage` takes up to 1000 usage records per call with an
  idempotency key each; a repeated key is counted as a duplicate and not stored again
  (privilege `subscription_usage.write`, migration 0088).
- Website crawl sources take settings: include and exclude path patterns, languages, import mode, schedule, sitemap URL, watch-only and one allowed intranet host, on
  `POST /api/v1/webcrawl/targets` and in every target read; pages keep their ETag, last-modified
  date, content hash, missing count, alias and language (migration 0081).
- Approval out-of-office: `PUT /api/v1/approvals/out-of-office` hands the signed-in user's approval
  standing to another user for a window (an overlapping earlier one is replaced) and
  `DELETE /api/v1/approvals/out-of-office` ends it; leave approvals use the same delegation with
  source `leave`. Approval requests can be recalled while pending and resubmitted, linked to the
  recalled one (`parent_request_id`).
- Deal teams and splits (`sales.deal_teams`, `sales.splits`, `sales.line_splits`,
  `sales.partner_members`, `sales.team_suggestions`, all off by default): team members with roles,
  revenue splits that total 100% and overlay splits, rounding remainder to the owner; see
  `docs/deal-teams.md`.
- Packs: `field-service` (stock and serials, returns), HR positions, leave and labelled documents,
  service entitlements with a usage ledger.
- Packs: `privacy` (processing activities, DPIA, breaches), `internal-audit`, `bcm` (impact
  analysis, plans, exercises) and `recruiting`.
- Packs: `fulfilment`, `partner` and `workforce`; marketing campaigns and lists; sales opportunity
  lines and competitors with win-loss reviews.
- Packs: `commission` (plans, credits, runs, payouts, masked amounts), `marketing` (deliverability
  policy, email status on contacts and leads), `offline` (offline profiles) and the sales dialer
  (`call_list`, members, attempts, outcome rules, calling hours, caller ids).
- Billing pack (`packs/billing`): subscriptions with lines, dated segments and planned charges;
  payments, allocations, refunds, disputes, saved methods, payment links and payouts.
- Sales pack: account plans with goals, a products-by-department whitespace grid and actions
  (`packs/sales/changesets/0005-sales-account-plans.json`), labelled in Arabic.
- Rate-limit bans screen (`/admin/rate-limit-bans`) on `GET /api/v1/admin/rate-limits/bans` and
  `DELETE /api/v1/admin/rate-limits/bans/{bucket}` (audited).
- Security policy schema: per-operation entity access levels and child-unit flags on role grants
  (0076), per-role second-factor policy with grace periods and remembered devices (0077), and
  per-role session limits with device and activity on sessions (0078).
- Rule language versions: `attome_rules::compile_versioned` and `upgrade`; `endswith` is the
  first V2 function (V1 text keeps rejecting it). A QuerySpec JSON model (`attome_records::query_spec`).
- Mentions: `POST /api/v1/{entity}/{id}/mentions` notifies everyone a text names as
  `@[user:<id>]` or `@[team:<id>]` who may read the record; nobody else hears of it.
- Profiler probes keep a latency histogram; stats carry `p50_ms`/`p95_ms`/`p99_ms`, and
  `attome_profiler::budget_findings` names probes over their p95 budget.
- One-time codes (`attome_auth::otp`): six digits, peppered hash, 60 seconds, single use, five
  tries, Arabic-Indic digits accepted; table `one_time_code` (migration 0075).
- `GET /api/v1/{entity}/{id}?expand=<lookups>` returns up to five lookups' target records inline
  under `expanded`, each only when the caller may read it.
- `GET` / `PATCH /api/v1/{entity}/key/{keyspec}` address a record by its business key (or an
  external id, or a key an upsert indexed), e.g. `/api/v1/account/key/accountnumber=A-100`.
- `POST /api/v1/composite`: up to 25 record creates, updates and deletes in one request, each on
  its own (a failure is reported, the rest run), later ones using earlier results through
  `${ref.field}`. Entities can no longer be named `composite`, `query`, `search`, `graph` or
  `schema`.
- `POST /api/v1/query/execute` takes `select`: the attributes to return, in order (`id` always);
  a name the caller may not read is the same 422 as one that does not exist.
- Billing and sales logic, pure and tested: subscription segments read as of a date, charge models
  (flat, per unit, tiered, volume, setup fee, minimum commitment), billing periods with proration,
  payment allocation (oldest first or as the payer says, overpayment to credit), opportunity
  line pricing; `sales.*` feature flags for opportunity lines and what builds on them (all off).
- Website tracking feature flags, all off by default: `marketing.tracking` and its parts
  (external sites, identify, company, custom events, alerts).
- Engine crates for the business modules, each behind its own module switch: `attome-sales`
  (dialer, org charts, enrichment, competitors), `attome-callintel`, `attome-marketing`,
  `attome-billing`, `attome-commission`, `attome-partner`, `attome-fulfilment`,
  `attome-workforce`, `attome-contract` and `attome-offline`; modules `sales` … `offline` (ids 32-41).
- Events monitor (`/admin/events-monitor`): every change-feed consumer with unread events, how far
  behind it is and when it last read; the built-in `ChangeFeedConsumerLagging` alert fires past
  five minutes.
- `POST /api/v1/admin/change-feed/consumers/{name}/rewind` moves a change-feed consumer back to a
  sequence number or a time within retention (audited); consumers record applied events
  (`change_consumer_applied`) so a re-read event is never applied twice.
- The change-event outbox carries what changed: `changed_attributes`, `before` / `after` values
  (a sensitive field as `{"ref": true}`) and a global `seq`, written by create, update, delete and
  restore. Workflows can start on `delete`, `restore` and `merge`, and an `update` trigger may list
  `attributes` so it starts only when one of them changed.
- Workflow step payloads are cleared `jobs.workflow_payload_retention_days` (default 30) after the
  step finished, by the daily prune; the step summary stays. Erasing a record clears the inline
  step payloads that mention it.
- Workflow run control: `POST /api/v1/workflow/instances/{id}/retry` (a failed run again from its
  failed step), `/pause`, `/resume`, `/move` to a newer published version, and
  `GET .../move-preview` showing where each waiting step lands. Runs gain the `paused` status.
- Workflow node runs keep one row per node and loop round (`round`) with the node's `input` and
  `output` (a pair over 64 KiB goes to object storage, `payload_ref`); the instance detail
  returns them.
- A create or update with `Attome-Duplicate-Check: skip` bypasses the write-time duplicate
  check; it needs the new `duplicate.bypass` privilege (403 without) and leaves a
  `duplicate_check_skipped` audit event in the write's transaction.
- Workflows cannot loop: a flow started by another flow's write carries a chain depth, and a
  chain stops at depth 8 (`workflow_chain_depth_stops_total`). A flow's graph may set
  `settings.max_concurrent_runs`; extra runs wait as `queued` and start as runs finish.
- Schedule-triggered workflows now start on their own: a trigger with `trigger_type: "schedule"`
  takes `schedule: {every_minutes | daily_at + weekdays | cron}` in the deployment's time zone and
  starts once per slot (`workflow_schedule_slot`); unpublishing stops it.
- The OpenAPI document carries an `ErrorCode` enum: every `error` code the API answers with, each
  described and marked when a retry may succeed (`attome_types::error_codes`).
- `GET /api/v1/admin/security/mfa/coverage` (with `role_id` and `missing_only`) lists each active
  account's second factors and flags administrators without a phishing-resistant factor;
  `…/coverage/summary` counts per role.
- Environment variables: a new `environment_variable` metadata kind (type text, number, boolean, url
  or secret; required; default; descriptions) travels with configuration, while each deployment sets
  its own values at `/api/v1/admin/env-variables` (set, clear, history; a secret is encrypted and never
  read back). Agents edit definitions through `model.environment_variable.*` (migration `0067`).
- `GET /api/v1/admin/sbom`: the release's CycloneDX bill of materials (the release gate's, embedded at
  build time with `ATTOME_EMBED_SBOM`; other builds derive one from `Cargo.lock`) and the configuration
  packs installed.
- `GET /api/v1/admin/slo`: every SLO class with its status and 30-day error budget, computed by the
  server from its built-in metrics store (no Prometheus needed), its reference latency targets and
  any target the deployment set. `PUT /api/v1/admin/slo/targets/{class_id}` sets the deployment's own
  p95/p99 within half to three times the reference (row-version checked); `DELETE` goes back to the
  reference. Both audited (migration `0066`).
- The `ops.slo_health` agent action (administrators): each SLO class's status and budget left.
- Email test mode: `email.test_mode_catch_all` sends every email to one address instead of its
  recipients (an `X-Attome-Original-To` header names them), so a development or copied deployment
  never mails a real person; the server warns at boot while it is on.
- Built-in alerting with no Prometheus: the rules in `observability/builtin-alerts.json` (error rate,
  database pool timeouts, dead-letter jobs, job backlog, audit chain lag, file store down, changes
  paused, a node that stopped reporting) are evaluated every minute on the built-in metrics store;
  state in `ops_alert`, firings and resolutions in `ops_alert_event` (migration `0065`). Stored
  metric samples now carry a `node` label. Each firing and resolution goes to
  `observability.alert_emails` (queued email) and `observability.alert_webhooks` (`{"text": ...}`
  for Slack or Teams).
- Log a call in one step from a record's Activities tab: direction, minutes, notes and (when the crm
  pack adds it) outcome, saved as a completed call, with an optional next step created as a task.
- Kanban views take `sum_field`, `weighted_field`, `state_entered_field`, `stalled_after_days` and
  `flag_field`: columns show totals, cards past their state's day limit are marked stalled, and a
  positive flag field shows on the card. The sales pack's `Sales Pipeline` board uses them (amount
  and weighted totals, stalled deals, pushed close dates; changeset `0004-sales-board`).
- A date field can hold when another field last changed: `options.stamps_changes: {"field": ...}`
  (a deal's `stage_entered_at`).
- File check-out: `POST /api/v1/{entity}/{id}/files/{field}/checkout` locks a record's file for the
  caller; while it is held nobody else may upload or store a new version of it (409). `DELETE` checks
  it in; an administrator breaks someone else's lock with `?force=true`. All audited (migration
  `0064`).
- File share links: `POST /api/v1/{entity}/{id}/files/{field}/share-links` makes an expiring link
  (at most 30 days) to a stored file, with an optional password and download limit; `GET` lists a
  field's links and `DELETE …/share-links/{link_id}` revokes one. Anyone with the link opens it at
  `GET /api/v1/shared-files/{token}` (or `POST` with the password); every download is counted and
  audited (migration `0063`).
- The crm pack (changeset `0002-crm-customers-activities`): business and person accounts,
  communication preferences and sensitive personal-data fields on contacts, contact roles across
  accounts over time, account teams, typed addresses on any record; visits, outcomes, attendees,
  next steps and a consented check-in location on activities.
- The sales pack (changeset `0003-sales-catalogue`): Arabic product names, product families,
  units of measure with conversions, price list validity, list price and cost per unit, price
  breaks, account prices, related products, revenue recognition and return policy.
- Sales pipelines in the sales pack (changeset `0002-sales-pipeline`): stages as records with order,
  default probability and a stalled limit per pipeline (new business, renewal, upsell);
  probability, weighted amount, pipeline, won and lost reasons, main competitor and a close-date
  push counter on the opportunity; contact roles on deals; Arabic labels.
- A number field can count changes of another field: `options.counts_changes: {"field": ...,
  "when": "any" | "later" | "earlier"}` adds one on every update that makes such a change.
- `?select=a,b` on `GET /api/v1/{entity}/{id}` and on the answers of create, update and upsert:
  `data` carries only the named attributes; a name the caller cannot read is a `422`, refused
  before anything is written.
- Boot queues an index build for every lookup column that has none, and new text and JSON columns
  are compressed with lz4 when PostgreSQL offers it.
- Duplicate rules compare `phone`, `email`, `id`, `name` and `phonetic` keys (Arabic names meet their
  Latin spellings), keep each candidate's per-field scores, and scan a whole table in the background:
  `POST /api/v1/admin/data/match-rules/{id}/scan`, on save, and on `scan_schedule` (`hourly`, `daily`,
  `weekly`; migration `0062`).
- A duplicate rule's `on_save` checks a create or update before it is saved: `warn` saves it and lists
  the matches (`duplicate_warnings`), `allow_with_reason` needs an `Attome-Duplicate-Reason` header
  (kept in the audit), `block` refuses it with `409 duplicate_detected`; matches the caller cannot
  read are only counted.
- A merge is logged (both records as they were, every moved row) and its response carries
  `merge_log_id`; an entity set to keep merged records keeps the merged one live with `merged_into` on
  read instead of deleting it.
- Duplicate routes: `POST /api/v1/data/duplicates/check` (what a save would meet, without saving),
  `POST /api/v1/{entity}/{id}/merge/preview`, `POST /api/v1/{entity}/merges/{merge_id}/undo` (needs
  update and delete; refused once the survivor changed), `GET /api/v1/admin/data/duplicates/{id}/explain`
  (per-field scores and keys), `POST /api/v1/admin/data/match-rules/preview` (pairs a draft rule would
  flag in a 5,000-row sample) and `GET /api/v1/admin/data/duplicates/stats`.
- Agents get `duplicates.check`, `duplicates.list`, `duplicates.merge` (approved by a person first)
  and `duplicates.propose_rules` (a rule draft with its preview counts; never saved).
- Autonumber rules gain a `sequence_key` (`{branch}`: one counter per branch, per period), a
  `hijri_yearly` reset, `{field}` and `{lookup.field}` tokens in the format, and `assign_when`
  (`status = issued`): the number is given when a create or an update first meets it
  (migration `0056`).
- An autonumber rule may run in `fast_mode`: its number is committed on its own, so creates never
  wait on each other, and a failed create leaves a gap (for ticket ids, not invoices).
- `GET /api/v1/admin/autonumber/{entity}/{attribute}/gaps` lists each rule's counters and, per counter,
  the numbers missing or given twice among the stored records (deleted ones keep their numbers).
- A text or number field may be an external id: `options.external_id: {"system": "<name>"}` makes
  its value unique among the entity's live records (a unique index built online); an entity may hold
  ids for several systems.
- `options.unique: true` makes a text, number, date or lookup field unique among live records (an
  online unique index). A number or currency field's `min`/`max`, and a required field with
  `options.strict: true`, are also CHECK constraints in the database, validated against existing rows
  when the table is small and otherwise held for new writes.
- `POST /api/v1/{entity}/upsert?key=<attribute>` matches on an external id (or a business-key
  attribute) read from `data`; with neither `match` nor `key` it matches on the business key. A lookup
  value in a create, update or upsert may be `{"by": "<external id of the target>", "value": ...}`;
  ids no record holds are refused together with a 422 naming each.
- External ids survive a merge: the merged record's ids link to the survivor (migration `0055`), so a
  lookup by either id finds it. `options.editable_by: "integrations_only"` locks a field against
  people signed in to the app (`403`); API keys and service-to-service callers still set it.
- A bulk operation or staged import reports a row with a stale `expected_row_version` as a conflict
  (`outcome: "conflict"` and the record's `current_version` and changes) and applies the other rows
  (migration `0047`); `GET /api/v1/admin/conflicts?days=N` counts version conflicts per entity and
  source (migration `0048`).
- A user whose locale is Arabic gets text columns sorted by the ICU Arabic collation (`ar-x-icu`,
  when PostgreSQL has ICU). CSV exports and report CSVs start with a UTF-8 byte-order mark, so Excel
  shows Arabic correctly.
- `query/execute` filters take dynamic values resolved for the caller and the day: `@me`, `@my_team`,
  `@my_unit`, `@today`, `@this_month` and `@last_n_days(n)`, so one saved view such as "my open deals
  this month" works for everyone.
- A `409 version_conflict` on `PATCH /api/v1/{entity}/{id}` now says what changed since the caller's
  `If-Match`: `current_version`, and `current_state.changed_attributes` (name, the other writer's
  value, who and when) with `hidden_changes` counting changes to fields the caller cannot read.
- `POST /api/v1/{entity}/{id}/actions/{name}` invokes a record-bound action (one whose arguments
  take `entity` and `record_id`) on that record, through the same gate as `/api/v1/actions/{id}/invoke`.
- `POST /api/v1/{entity}/bulk-edit` changes the same attributes on up to 500 records, picked by id or
  by list filters: `set`, `clear`, `add`/`remove` (multi-select choices) and `increment`. Each record's
  new values are computed from its current ones and applied by the bulk engine through the normal
  update path with the record's row version, so a record changed in between is reported, not
  overwritten.
- `POST /api/v1/{entity}/bulk-edit/preview` shows what a bulk edit would do without doing it: how
  many records match, change and stay as they are, and the first 20 before and after.
- A bulk edit returns an `undo` list; `POST /api/v1/{entity}/bulk-edit/undo` puts the records back,
  skipping (and reporting) any record changed since the edit.
- `query/execute` takes `seek`: a keyset page that starts at a sort value ("jump to M"), bound and
  type-checked like a filter, with a `next_cursor`; not together with `after_id` (422).
- While the AI model is confirmed down, a conversation turn is refused up front with
  `503 capability_unavailable` (`ai_model`) before anything is written; every `capability_unavailable`
  response now carries `Retry-After: 30` and `retry_after_sec`.
- Five more capabilities are probed and reported: `ai_model`, `search_index`, `virus_scanner`,
  `cache` and `connectors`, each naming the features it affects; the status banner explains each in
  English and Arabic. Every period a capability is unavailable is kept in `degraded_period`
  (migration `0039`) and `/health/dependencies` lists the last 90 days as `degraded_history`.
- Statement classes: `attome_db::tx::begin_class` opens a transaction with the class's statement,
  lock and idle-in-transaction timeouts (fast, standard, report, admin), set transaction-locally with
  bound values; `database.statement_classes` overrides any class.
- Every DDL statement the provisioning engine runs is kept in `ddl_log` (kind, table, duration, lock
  retries, outcome; DDL text only, never values), listed per entity by
  `GET /api/v1/admin/entities/{entity_id}/ddl-log`. Migration `0038_schema_evolution_ledger` also
  adds `attribute_alias` and the `paused`/`cancelled` data-step-run states with `rows_total`.
- `GET /api/v1/admin/change-feed/consumers` lists every change-feed consumer (the platform's own and
  subscriptions) with its status, unread events, lag and last read; the governance Change Feed page
  shows them, and `change_feed_consumer_lag_seconds{consumer}` exports the lag.
- Deploy history: each node records a `start` row (process start to ready) and a `drain` row
  (shutdown signal to exit) with its version and who started it (`ATTOME_DEPLOYED_BY`);
  `GET /api/v1/admin/deploys` lists the last 100 for administrators. Migration `0037_deploy_event`.
- `database.node_count` (default 1) and `database.max_server_connections`: with more than one node,
  or the server limit stated, each pool without a `database.pools` entry is sized from 80% of the
  server's connections split across the nodes (runtime 60%, read-only 20%, read-only-primary 10%,
  migrator 2) instead of `connection_number`; the boot capacity log says which sizing applied.
- A response replayed for a repeated `Idempotency-Key` carries `Idempotency-Replayed: true` and
  `X-Original-Request-Id` (the request that ran), beside the original status, body, `Location` and
  `ETag`; both headers are readable cross-origin.
- Scanning (behind the `scan.enabled` flag, off by default): a text or number field takes
  `options.scan` (formats, GS1 batch and expiry fields, what an unknown code does), the web library
  reads GS1 element strings and checks GTIN check digits, and `GET /api/v1/scan/find?value=` returns
  the records the caller may read whose scan-enabled field holds the value (at most 50).
- A query that runs past its time limit answers `504 query_timeout` with a hint to narrow it or run
  it as an export (was a masked 500).
- `query.timeouts_ms.interactive` (default 500) and `query.timeouts_ms.report` (default 5000) set how
  long a query may run; they were fixed values.
- The web app shows any number of languages. `provideAttomeBase({ languages })` lists them with their
  direction and catalogue; a key a language lacks falls back through its chain (`ar-SA`, then `ar`,
  then English), and the profile menu offers every configured language.
- A business-rule check (`error`, `required`, `allowed_values`) can be rolled out in stages: `stage`
  `report` logs failures, `warn` saves with a warning, `enforce` refuses, from `enforce_from` when set
  (warning before then). A user holding `record.override_rules` (or an administrator) saves past a
  refusing check by sending `X-Override-Reason`; each override is a security event.
- A record form says when the record changed on the server while it was open (who and when, or that
  it was deleted), from the live channel, with a button to load the newer version.
- The web app reports page speed (LCP and INP, `POST /api/v1/telemetry/web-vitals`) to the metrics
  store as `attome_web_vital_ms`, and loads the signed-in app's code while the sign-in page is idle.
- New notifications reach the bell over the live channel (`notifications` frames on
  `GET /api/v1/live`) instead of waiting for its 30-second poll, which stays as the fallback.
- Read-only mode: while the `ops.read_only` setting is on, or the database reaches
  `deployment.read_only_at_database_bytes`, every write answers 503 `read_only`; reading, signing in and
  the switch itself still work, and `/api/v1/system/status` gives the reason.
- A production configuration refuses a secret written into the file: every password, key and
  client secret must come from a `${VAR}` placeholder (the variable or `VAR_FILE`). Preflight checks
  each `VAR_FILE` a placeholder reads, naming the variable only.
- The command palette offers a question (three words or more, or ending in a question mark) to the
  copilot, which answers it from the data through the query planner.
- Simple mode (`core.simple_mode`, a personal setting) hides advanced actions such as duplicating,
  sharing and changesets; the metadata explorer lists a menu's items nobody opened in 60 days.
- `attome release tag` writes the version's notes in English and Arabic (`release-notes/v<version>.en.md`
  and `.ar.md`), breaking changes first; Arabic entries are marked until their translation is reviewed.
- `document.extract` reads business cards (`doc_type: business_card`): name, job title, company,
  email, phone and website, a contact draft, and the email and phone to match an existing contact on.
- Reply templates (`reply_template` model kind): a folder, who sees it (everyone, a user, team, role
  or queue), a body with `{{field}}` merge fields, and short SMS and WhatsApp variants.
- The standard `Idempotency-Key` header is accepted beside `x-idempotency-key`; both with different
  keys answer 422. On signed S2S requests only `x-idempotency-key` counts.
- Record create, update and upsert honour `Prefer: return=minimal`: the answer is only `{id, row_version}`
  (plus any warnings or approval id), with `Preference-Applied: return=minimal` and the row version as `ETag`.
- Sign-in has a per-address budget beside the per-account one: 20 failed sign-ins from one address
  (an IPv6 address by its prefix) in 15 minutes, across accounts, answer 429 until the window ends.
- The OpenAPI document's `info.version` is the release version (it said 1.0.0).
- `attome migrate` and a migrate-on-boot node refuse to run migrations when connected as another role or
  database than configured; preflight reports it as `database.identity`.
- The OpenAPI document declares every accepted credential: `s2s_hmac` (the signed system-to-system
  headers and how to sign) and `portal_session` beside `session_cookie` and `api_key`.
- Security headers are chosen per surface: `/api/` responses carry no CSP (so a brand asset keeps its
  own sandbox policy) and `X-Frame-Options: DENY`; pages keep the CSP.
- The release gate refuses new hard-coded interface text: `npm run check:i18n` counts the text in each
  template that does not come from the catalogue and fails when a template holds more than its baseline.
  A pseudo-language (`pseudoCatalog`) shows text that skips the catalogue and layouts that break.
- `FeatureFlags::is_on_for_deployment` lets a background job read a feature flag without a signed-in
  user: the deployment-wide value, with a partial rollout counting as off.
- A stopping worker returns the jobs it still holds to the queue at once, so another worker picks them
  up within seconds instead of after the orphan timeout. Workers are named per process
  (`platform-job-worker@{host}:{pid}`).
- While a server drains for a restart, MCP calls answer a retryable 503 with `Retry-After: 2` and
  JSON-RPC error -32000, so an agent retries on the next process.
- On Windows, Ctrl+Break, closing the console and a system shutdown start the same graceful drain as
  SIGTERM on Linux; the log names which stop started it.
- A write that reaches a database leader the failover manager just demoted (SQLSTATE 25006) answers the
  retryable 503 `db_unavailable`, like a lost connection, instead of a 500.
- Outbound calls through the guarded client (webhooks, connectors) carry the current `traceparent` and
  the `x-request-id` of the request that caused them.
- A change-feed consumer that falls too far behind (a week for webhook subscriptions, a month for the
  platform's own) is marked expired, logged and counted (`change_feed_consumer_expired_total`), and the
  prune moves past it instead of keeping the whole feed.
- An attribute's `options.scan` (formats, GS1 batch and expiry fields, what an unknown code does) is
  validated: only on text, number and lookup fields, with known formats, else 422.
- `parseGs1` reads a GS1 code's GTIN, batch, expiry and serial, and `isValidGtinCheckDigit` checks a
  GTIN, in `@attome/base`.
- Feature flags `scan.enabled`, `scan.actions_enabled` and `scan.continuous_enabled` (off by default)
  keep scanning hidden until a deployment switches it on.
- Every password, key and client secret in the configuration is a `Secret`: it never prints, never
  serializes, and has no `Display`, so code reads it with `expose()` where it is handed on.
- Interface wording: a deployment rewords built-in text per language (`PUT`/`DELETE
  /api/v1/admin/i18n/overrides`, a `ui_text` label, migration 0034); the app lays
  `GET /api/v1/i18n/overrides` over its catalogue.
- Menus count each item's opens per day (migration 0033, `POST /api/v1/model/navigation/{id}/opened`);
  `GET /api/v1/admin/model/navigation/{id}/usage` lists each item's opens and flags the ones nobody
  opened in 60 days.
- Isolation: a deployment makes its own id on first boot (migration 0032); on the production profile
  each server claims the cache with it and refuses to start when another deployment already has
  that Redis database.
- Translations: a label keeps a hash of the text it translated and whether it is reviewed
  (migration 0031); `GET /api/v1/admin/entities/labels/workbench?locale=` lists every entity,
  attribute and choice label as untranslated, stale (its source changed), draft or reviewed.
- Metadata: an `option_set` kind, a shared list of values with stable codes, English and Arabic
  labels, colours, order and retirement, for choice fields on several entities.
  A choice field whose options name a set (`{"option_set": "<name>"}`) takes the set's published,
  not retired codes; publishing the set refreshes every entity that uses it.
- Every API response carries `Attome-Metadata-Version`, the last metadata change the answering node
  has applied (exposed to browsers through CORS), so clients notice a new model.
- Status banner: `GET /api/v1/system/status` tells any signed-in person which features are down or
  slow (as message keys) and whether changes are paused; the shell shows it in English and Arabic.
- Trees: `GET /api/v1/{entity}/{id}/move-preview?parent=` says how many records a move would carry
  and whether it would be refused (a cycle, or the depth cap).
- Record forms show where a record sits in its entity's tree (a breadcrumb of its ancestors, each a
  link), for entities with a self-referencing lookup.
- Honest totals: `query/execute` with `include_total` counts a matching set only when the planner
  expects fewer than 100,000 rows; past that it returns the planner's estimate with
  `total_estimated: true`.
- Aggregation: `POST /api/v1/search/aggregate` takes `then_by`, a second field to group by within
  each `group_by` bucket; buckets then carry `label_2`.
- Business rules: `add_tag` and `remove_tag` outcomes tag or untag the record written while the
  condition holds (migration 0030).
- Business rules: two outcomes, `required` (a field is required while the condition holds) and
  `allowed_values` (a field takes only the listed codes while it holds), enforced on every server
  write (migration 0029). A default value is the existing `set_value` with `mode: default`.
- Tags: `POST /api/v1/admin/tags/{tag_id}/merge` moves a shared tag's links into another (its
  name then finds the other tag) and `/unmerge` undoes it (migration 0028); an hourly job removes
  tag links past their expiry.
- Request trail: a job queued while serving a request stores its id (`request_id` in the job
  envelope), and `GET /api/v1/admin/ops/requests/{request_id}` lists the request's jobs and audit
  events.
- Operations overview page: every node by health from a once-a-minute heartbeat
  (`attome_node_up`, `GET /api/v1/admin/ops/nodes`), and a page of charts per area (requests,
  database, cache, jobs, storage, email, AI models) from the built-in metrics store.
- Live lists: `GET /api/v1/live?entities=` also sends `records` frames, the changes to records of
  those entities the caller can read; an open list reloads changed rows in place and offers new
  ones behind a "N new records" banner.
- Record history: each change names its change set (`group_id`: an import or bulk batch, an agent
  session, a flow run or one save), who made it (`actor`) and through what (`source`).
- Record history: `POST /api/v1/{entity}/{id}/history/restore` puts back the values one change
  (`audit_id`) or a whole change set (`group_id`) replaced, through the ordinary update with
  `If-Match`.
- Record history: `GET /api/v1/history/search` finds the changes to one field whose old and new
  values meet conditions in a period (for example, the amount went above 20 last month), among the
  live records the caller can read.
- Clone with children: `POST /api/v1/{entity}/{id}/clone` takes `children` (entity and lookup
  field) and copies each readable child record under the new record, up to 200.
- Clone: the result lists every record made (`undo`); `POST /api/v1/{entity}/{id}/clone/undo`
  moves them to the recycle bin while none has changed, and `POST /api/v1/{entity}/clone` copies
  up to 50 records with the same overrides.
- Recycle bin: every delete records who, when, why and its operation (migration 0024);
  `DELETE /api/v1/{entity}/{id}?reason=` and the `Attome-Operation-Id` header,
  `POST /api/v1/{entity}/delete-impact`, `POST /api/v1/bin/restore`,
  `POST /api/v1/bin/operations/{operation_id}/restore` and `/api/v1/admin/bin-settings`; a list
  delete offers Undo; see docs/recycle-bin.md.
- Recycle bin: a restore refused because a parent record is deleted names that record
  (`parent`), and the bin page offers to restore both; the entity metadata screen edits the
  entity's bin rules.
- Workflows: a **Restore Record** node (`restore_record`) brings a deleted record back.
- Command palette: Ctrl+K (or Shift twice) finds records, pages and commands in one box; `>`
  lists commands only and `acc:` searches one entity's records; the open record's actions come
  first, then what the person picks most.
- Backups copy the file store beside the database, `attome restore` puts files back, an erasure
  ledger in object storage re-applies erasures after a restore, and a monthly restore drill
  (`attome backup drill`) records evidence; `GET /api/v1/admin/backup` reports it all.
- Tags in lists: select records and add or remove a tag at once (`POST /api/v1/{entity}/tags/bulk`,
  up to 500 records, each checked on its own); a tag chip opens a page of every record carrying it,
  grouped by entity, and each group opens its list filtered by the tag (`?tag=`).
- Brand assets and email branding: logo, favicon and fonts per theme version
  (`/api/v1/admin/themes/{id}/assets`, public `GET /api/v1/branding/asset`); password-reset,
  verification and invitation emails show the logo or `app_name` and use the brand colour.
- `GET /api/v1/branding/me` gives a signed-in person the brand for their app and business unit;
  both branding routes send an ETag and answer `304` while no published theme changes. Admins
  roll a theme back (`POST /api/v1/admin/themes/rollback`), see what a version changes
  (`GET .../{id}/diff`) and edit the theme on the Branding page.
- Brand themes (migration 0023): `/api/v1/admin/themes` drafts, edits (If-Match) and publishes
  them behind the contrast check, `POST .../preview-check` measures colours, and the public
  `GET /api/v1/branding/public` gives the sign-in page and the app their colours.
- A Duplicate button on a saved record copies it and opens the copy.
- `POST /api/v1/{entity}/{id}/clone` copies a record through the ordinary create (system,
  autonumbered, file, formula and engine-owned fields left out; `overrides` and `preview`).
- Brand theme tokens with a WCAG 2.2 contrast check (`attome_core::theme_tokens`): text 4.5:1,
  brand and status colours 3:1, status colours kept visibly apart.
- Label translation through XLIFF 2.0: `GET /api/v1/admin/entities/labels/xliff?locale=ar-SA`
  exports every entity, attribute and choice label; `POST` the translated file back (placeholders
  checked, all or nothing).
- `GET /api/v1/{entity}/new` returns a new record's defaults, and the new-record form shows them.
- Attribute defaults: `options.default` is `{"kind": "fixed", "value": ...}`, `today`, `now` or
  `current_user`, filled on every create path when the attribute is empty.
- `GET /api/v1/{entity}/deleted` lists the deleted records the caller may see, newest first;
  agents get `record.deleted` to find them and `record.restore` to bring one back.
- `GET /api/v1/{entity}/{id}/timeline/export?kinds=` downloads a record's timeline as CSV (up
  to 2000 entries, the same permissions as the timeline).
- A `tagged` filter operator (`{"field": "id", "op": "tagged", "value": "<tag id>"}`) for
  `query/execute`: the records carrying a tag, personal tags only for their owner.
- `attome restore <archive|latest> --yes` puts the database back to a backup, after writing a
  backup of the current one, in one transaction.
- Tags under a record's title: suggestions while typing, a new tag on Enter, personal tags marked.
- Tags on any record (migration 0022): shared or personal, matched ignoring case and Arabic
  diacritics; `GET/POST /api/v1/{entity}/{id}/tags`, `DELETE .../tags/{tag_id}`,
  `GET /api/v1/tags/suggest?q=`, `GET /api/v1/tags/{tag_id}/records` (across entities, readable
  records only) and tag groups with a create policy (`/api/v1/admin/tag-groups`).
- A history clock beside each field on a saved record lists that field's past values and puts one
  back into the form (saved through the normal update, with its row version);
  `GET /api/v1/{entity}/{id}/history?field=` returns one field's changes.
- CSV and XLSX exports write date columns in the exporting person's calendar and digits
  (`core.calendar`, `core.digits`); JSON exports keep ISO dates.
- Reports and dashboards group dates by `hijri_month` and `hijri_year` (Umm al-Qura, with the
  deployment's sighting corrections), labelled `1447-09` and `1447`.
- Calendar holidays by Hijri date: `hijri_date` on a holiday (alternative to `holiday_date`, and
  returned with it), and `POST /api/v1/admin/calendars/{id}/holidays/hijri-recurring` for one holiday
  per Hijri year (up to 30), such as Eid.
- Hijri dates in the browser use the same Umm al-Qura table as the server (not the browser's
  own, which differs by a day outside 1420-1450 AH); a date field set to Hijri, or a person who chose
  Hijri, gets Hijri day, month and year entry.
- A Settings page (profile menu): language, time zone, calendar, digits, date order, start page,
  theme, text size and motion, applied at once. Dates show in Hijri (Umm al-Qura), Gregorian or both,
  with Western or Arabic-Indic digits.
- Personal settings in `/api/v1/settings/me`: `core.time_zone`, `core.calendar` (gregorian, hijri,
  both), `core.digits`, `core.date_format`, `core.start_page`, `core.theme`, `core.text_size` and
  `core.reduced_motion`, with organization and deployment defaults. A date attribute takes a
  `display_calendar` option (gregorian, hijri, both).
- Autonumber formats take Hijri tokens: `{hyyyy}`, `{hmm}` and `{hdd}` (for example
  `INV-{hyyyy}-{####}`).
- Moon-sighting corrections to the Hijri calendar: `GET /api/v1/admin/hijri-months?year=` and
  `PUT /api/v1/admin/hijri-months/{year}/{month}` (one day at most, audited); every node uses the
  corrected calendar within 20 seconds.
- The Umm al-Qura Hijri calendar, 1356 to 1500 AH: `attome_calendar::hijri` converts both ways and
  names the months in Arabic and English; migration 0021 adds the same table as `hijri_month` for
  grouping in SQL.
- A star in the header keeps pages and records at hand: lists you reorder by dragging, up to nine
  pinned items opened with Ctrl+1..9, team lists, and the records you opened lately (also shown in
  quick search before you type).
- Recent records and favourites: `GET/POST/DELETE /api/v1/me/recent`, `GET /api/v1/me/favourites`,
  personal lists under `/api/v1/me/favourites/lists` and team lists under
  `/api/v1/teams/{team_id}/favourites/lists` (audited), each saved whole with up to nine pins.
- Agents get `system.status`, and a tool call refused because a service is down says which one and
  whether to retry (`degraded`, `retryable`).
- Responses prefer Brotli, fall back to gzip, and are sent raw when under 1 KB or already
  compressed (images, video, zip, PDF, octet-stream).
- A schema change blocked by a table lock retries after 1, 2, 4 and 8 seconds; a queued one then
  waits five minutes and tries again, up to 12 times, before failing with `lock_timeout`.
- Solo backs up its database every day (`backup`, on by default; `attome backup now`); see
  `docs/backup.md`. `POST /api/v1/{entity}/validate` checks a record without saving it.
- `under` and `above` filter operators for lookups into a tree; choice-value usage counts
  (`GET .../fields/{field_id}/choice-usage`); every lookup column is indexed.
- `cache.metadata_poll_interval_secs` (default 5) and readiness that reports a node whose metadata
  lags the change log.
- Record values are normalised before validation: text trimmed, phone fields in E.164 shape,
  email fields lower-cased, Arabic digits made Western in masked fields and numbers sent as text.
- Autonumber formats take `{LUHN}` and `{MOD11}` check digits; their dates and resets follow
  `app.time_zone`. A create may no longer supply an autonumbered value (except a data migration).
- `attome doctor` (the preflight checks, with what to do about each failure) and `attome status`
  (each node's version, schema, start and readiness).
- `/health/startup` (200 once boot is done); readiness answers from a two-second cache and records
  `attome_readiness_check{check}`.
- A usage page (`/xrm/admin/license/usage`, `GET /api/v1/admin/usage`): modules on, active users and
  `app.contract_reference`.
- Knowledge retrieval fuses keyword and vector results and reranks with `inference.rerank`.

### Changed
- OpenAPI: about 100 list and filter parameter sets were described as required path parameters;
  they are now optional query parameters as the routes always read them, each with a description
  (S2-T4, S2-T5). Requests are unchanged; a client generated from the old document gains correct
  query arguments.
- Cancelling a running retype (`POST /api/v1/admin/data-step-runs/{id}/cancel`, Y12-T7) now undoes it
  at once: the shadow column, trigger and archive rows go and the column keeps its old type and values.
  A retype whose swap already committed is refused (409); go back with a reverse retype.
- A survey's response entity stores `submitted_at` as `date_time` (a moment), not `date`.
- Every `date` field the platform and the packs ship is now `date_time` (Y2-T2), so their columns stay
  `TIMESTAMPTZ` and nothing that writes a moment into them changes; `date` (a `DATE` day, only
  `YYYY-MM-DD`) is for fields builders add. A field can change between `date` and `date_time` (a moment
  becomes its UTC day, a day its UTC midnight) and from `date_time` to and from `text`.
- An email body written as HTML (D16-T2) is cleaned and sent as the HTML part with its text as the
  plain part, instead of being escaped into the text; with tracking on, its http(s) links go through the
  click route and the open pixel is placed before `</body>` (`mailto:` and in-page links are kept).
- Dates and moments are separate field types (Y2-T1): a new `date` attribute is a calendar day in a
  `DATE` column (`YYYY-MM-DD`, OData `Edm.Date`, OpenAPI `format: date`), and the new `date_time`
  type (code 19) is a moment in a `TIMESTAMPTZ` column. Date buckets, range bindings, change stamps,
  defaults (`today`/`now`) and date features accept either. Existing `date` attributes keep their
  `TIMESTAMPTZ` columns until Y2-T2 relabels them `date_time`.
- Model calls go through the outbound layer (AB6-T3): each configured model endpoint is an
  `ai_model` service with its own breaker, so a model server that keeps failing (any 5xx, a rate
  limit, a timeout) is refused at once for a while (`InferenceError::Unavailable`, outcome
  `breaker_open` in `attome_inference_requests_total`) instead of every turn waiting on it.
  Embeddings still retry twice on a transient failure, now through the outbound service, honouring
  `Retry-After` up to 60 s inside the request timeout; generation is still never replayed.
- A breaker per outside endpoint (AB6-T5): each REST connector endpoint (system and host) and each
  webhook target (subscription and host) has its own, so one failing endpoint does not slow the
  others. A REST GET is retried; a POST only when it carries an `Idempotency-Key`. A webhook whose
  target's breaker is open is queued again for when it reopens, without counting an attempt.
- Object storage and mail sends go through the outbound layer (AB6-T4): the services
  `object_storage` and `smtp` each have a breaker, bulkheads and one retry budget, so an outage fails
  fast instead of every request waiting out its timeout. A cloud store's own retries are off; a GET,
  HEAD, list page, delete or overwriting PUT is retried up to three attempts, never a create-only
  PUT, a rename or a multipart upload. A mail send is retried only when it carries its delivery row.
- A deal's amount is locked while it has lines (D6-T4): a staff write of `opportunity.amount`
  answers `field_locked`; the lines set it.
- Lists and entity schemas revalidate (AA7-T11): the web app remembers the last answer to each
  `query/execute` and `/schema` request with its ETag (in memory, 200 at most, forgotten on sign-out
  and on a language change) and sends `If-None-Match`, so returning to an unchanged list costs one
  `304`.
- Seven operations had an `operationId` another operation already used, which made the generated
  API types fail to compile; they are now `get_booking_page`, `cancel_booking`,
  `get_meeting_report`, `list_channel_messages`, `mark_channel_read`,
  `register_push_subscription` and `start_mail_connection`. Paths and payloads are unchanged.
- `GET /api/v1/openapi.json` is filtered per caller (S2-T14): only the operations of the modules
  switched on (`x-module`), none under `/api/v1/admin` for a caller who is not an administrator,
  and only the component schemas still referred to. It carries an `ETag` (the release, the module
  set and the admin flag) and answers `If-None-Match` with 304. The full document is still what
  `attome serve --print-openapi` and the committed `openapi.json` hold.
- Idempotency keys on consequential operations (custom actions, bulk jobs, billing and payment
  changes, messages sent) always use the durable Postgres tier, and on a deployment without Redis
  every key does (S9-T2); a bulk job's record is kept for `idempotency.bulk_retention_hours`
  (seven days by default) instead of the general window.
- A single-valued choice field may be part of a business key (the sales pack keys its stages by
  pipeline and stage); multi-valued fields still may not.
- The sales, commission, marketing, vendor-supplier, contract-management and finance packs install
  again: report queries that join tables are multi-entity queries, two calling-metric queries had an
  unfilled `{J}` placeholder, pay amounts are classified `personal`, and `vendor.contract_ref` moved
  to the contract-management pack, which already builds on vendors (install crm, vendor-supplier,
  then contract-management).
- A record write with bad fields answers with every failing field at once: one 422 whose `details`
  lists each field with a code (`unknown_field`, `required`, `invalid`, `too_long`). The dry run
  (`POST /api/v1/{entity}/validate`) returns the same list as `failures`.
- `/health/dependencies` needs an administrator and no longer lists the modules on.
- `document.extract`: invoice and receipt fields (VAT number, invoice number, date, total, VAT) from
  text with a confidence each, the exact fields of a ZATCA QR code, and the fields to review.
- Local OCR (`inference.ocr`, a vision model) and speech to text (`inference.speech`) in
  `attome-inference`, both inside the deployment only.
- `attome init --ai <profile>` verifies a local model pack's weights against its checksums.
- Agents and prompts publish only while their eval suites' newest runs pass every safety case;
  `PublishResponse.warnings` reports a score that fell.
- `GET /api/v1/admin/knowledge/explain`: why a question retrieves the passages it does.
- Chat answers show tool results as live tables, charts and record cards; "Do this every time" saves
  the request as a workflow draft that runs the same agent. Bulk changes above 20 records run only
  after their own preview (`preview_token`).
- Pinned AI models (platform changeset 0049): `pinned_version`, `base_model` and a drift eval suite on
  the AI Model catalogue; the nightly quality job re-runs the suite and alerts on drift.
- An evidence export on the AI governance screen: one JSON file per period and kind.
- The AI governance screen (`/ai/governance`): per-write approval policies and approval figures with
  rubber-stamp warnings.
- The outside-tools screen (`/ai/mcp`): register MCP servers, import their tools, set each tier.
- Outside MCP servers for agents (`/api/v1/admin/mcp-servers`, migration 0019): imported tools arrive
  disabled; an administrator sets each tier; agents list them with `mcp.tools` and call them with
  `mcp.call.read|reversible|consequential` through the dial guard.
- Per-task model routing: `inference.task_models` sends an action (or `agent.turn`) to an approved
  catalogue model through its provider; unlisted tasks keep `inference.generation`.
- Optional local model servers: `deploy/model-servers/docker-compose.yml` (TEI embeddings, llama.cpp
  on CPU, vLLM on GPU) and `docs/model-servers.md`.
- `GET /api/v1/admin/agents/sessions/{id}/run`: a session's run as one tree (parent, children,
  turns with model and prompt version, each tool call with the gate decision and ledger outcome).
- `GET /api/v1/admin/ai/evidence`: every agent action and model-written suggestion in a period, by
  agent or model, keyset-paged, for audits.
- Automatic trip: when an AI action's acceptance falls by 30 points or more, the nightly quality
  monitor switches it off (cause `quality`) until an administrator turns it back on.
- `GET /api/v1/admin/approvals/metrics`: per-approver decisions, approval share and median time,
  backlog by action, common rejection words, and rubber-stamp warnings.
- `POST /api/v1/admin/approvals/batch-decide`: decide up to 100 similar requests at once, each through
  the single-decision path, with each request's outcome returned.
- The agent designer runs the agent's eval suites and shows each case's result.
- The prompt editor (`/model/prompts`): each shipped prompt, your override sections after its locked
  text, a rollout share, and for record summaries a try-on showing exactly what the model receives.
- Chat modes: `POST /api/v1/ai/conversations` takes `mode` — `develop` (metadata tools and reads, so
  changes are drafts) or `run` (everything but the metadata edit tools).
- AI attributes: an attribute with `options.ai.prompt` gets suggestions from `record.ai_field`, the
  prompt as the instruction and the fields it names as data, with provenance stored.
- `GET /api/v1/admin/model/health`: broken references, duplicate-looking attributes, entities and
  attributes nobody uses, and index proposals, from the registry and PostgreSQL statistics.
- `knowledge.answer` checks each sentence against its cited passages (content words and every
  number) and returns `claims` with the unsupported sentences flagged and a checked answer.
- A local prompt-injection classifier (English, Arabic, Arabizi) marks untrusted text that reads like
  instructions with a warning before the model sees it; strict channels can withhold it.
- Per-write approval policies for agents (`/api/v1/admin/ai/write-policies`, migration 0018), off by
  default: a matching confirmed agent write waits for a second person's approval.
- Agent-to-agent: `GET /api/v1/a2a/agents` (agent cards with their contracts) and
  `POST /api/v1/a2a/agents/{agent}/tasks` (one read-only task through the contract).
- An MCP connection can run as an agent: `initialize` with `params.agent` narrows the session to
  the agent's tools and applies its daily limits.
- Eval suite runs: `POST /api/v1/admin/ai/eval-suites/{suite}/runs` runs each case as a turn of
  the suite's agent and grades it; `GET /api/v1/admin/ai/eval-runs/{id}` reads it (migration 0017).
- `POST /api/v1/model/agents/{agent}/sessions`: a session starts from a published agent object (its
  `policy`, `persona.model`, tools and daily limits), with no `ai_agent` definition (V2-D487 step 3).
- Each chat or agent turn recalls the person's matching memories (at most 5, 4,000 characters) as
  untrusted context.
- An agent's approval request records its target record's row version and the before and after of
  the fields it changes; if the record changes before the approved action runs, the approval is void.
- `article.draft` never drafts twice: an article already drafted from the same record is returned,
  and one with the same title (Arabic letter forms normalised) is reported unless `force` is set.
- `GET /api/v1/admin/ai/status` and the AI status screen (`/ai/status`): the model in use and its card,
  what is switched off, how turns ended over the last day, and the switch timeline.
- `POST /api/v1/admin/ai/eval-suites/{suite}/cases/from-message`: an answer that went wrong becomes
  a case in the suite's draft, its input taken from the question it answered.
- `POST /api/v1/admin/ai/preview/summary`: exactly what a model would receive for a record summary,
  built by the same code, without generating.
- A Translate button under notes and replies translates them into the viewer's language.
- `text.translate` with a deployment glossary (`inference.translation.glossary`) and a 30-day cache
  keyed by the text, languages, glossary and model.
- `record.transitions` and `record.transition`: agents move a record through its state model on the
  ordinary update path, approvals included.
- `agent.delegate`: a supervisor agent hands a subtask to a specialist through the specialist's
  typed `handoff` contract; the specialist runs read-only in a child session (migration 0016,
  `agent_session.parent_session_ref`).
- Agent bulk actions: `record.bulk.preview`, `record.bulk.update`, `record.bulk.delete` and
  `record.bulk.status`, over the bulk engine (`attome_records::bulk::submit_bulk`, `bulk_status`).
- `GET /api/v1/admin/ai/spend` and the AI spend screen (`/ai/spend`): this month's spend per
  deployment, feature and agent against each cap, with the month forecast.
- Money budgets for AI (`inference.spend`): prices per model and monthly caps per deployment, person,
  agent and feature; near a cap generations are shortened, at a cap refused (429) before any spend.
- `record.summarize` sees the related records and the recent timeline (within a budget, every part
  filtered by the caller's grants) and reuses a summary of identical facts from a 24-hour cache.
- `query.plan`: a question becomes a query model checked against the metadata (fields, operators,
  value types, sensitive-field grants) before `query.execute` runs it.
- The `library-core` pack: party, person (four-part Arabic name, national id, iqama, Emirates ID),
  organisation, Saudi national address, work item and agreement.
- Attome v2: one `attome` binary (`attome init`, `attome serve` and the operator commands) on
  PostgreSQL alone for a single server; Redis is optional.
- The release gate (`attome-release --check`, also `attome release --check`) writes a per-OS report
  to `target/release-gate/` and checks the API contract against the previous release.
- The metadata model: forms and other metadata kinds are stored as versioned drafts, edited with
  `add`/`remove`/`move`/`set` commands (the same for people and agents), validated in three steps
  and cooked into content-hashed artefacts; administrators reach it under `/api/v1/admin/model`.
- Metadata as files: `GET /api/v1/admin/model/export` and `POST /api/v1/admin/model/import`, with
  `attome model export --out <dir>` and `attome model import --dir <dir>`, move objects as one
  readable JSON file each; import saves drafts and never publishes.
- Agents as metadata: the `agent` kind (role, instructions, tools, identity, limits, triggers,
  channels) with an agent designer at `/model/agents`, a metadata explorer at `/model/explorer`,
  and `model.<kind>.edit|describe|list` agent tools generated from the kind registry.
- One-command install: `scripts/install.sh` (Linux, installing PostgreSQL 18 with pgvector when no
  database is given) and `scripts/install.ps1` (Windows), release archives with the web app, which
  `attome serve` now serves itself, and `attome init --admin <email> --service`.
- Form render plans carry a content ETag; the web app loads each plan once per version.
- Agent daily limits: an agent's `limits.daily` caps record changes, deletes, messages and outside
  calls per day across all its sessions; a session started with `agent` (a published agent object)
  is held to them and to the agent's tools, and `GET /api/v1/admin/ai/agents/{agent}/usage` reports
  today's use.
- MCP: `tools/list` returns a core set plus `tools.search`; `initialize` carries a playbook.
- The live channel `GET /api/v1/live` tells the web app when published metadata changes.
- Install and operations: `attome service install`, `attome bundle offline`, `attome sovereignty
  report`, a sizing check in `attome init`, and the `deployment.sovereign` preset.
- Testing and release tooling: `attome test` (tiers, a Docker test stack, flaky-test reruns,
  quarantine, coverage, the coverage map), the SLO catalogue with `attome slo generate`, and gate
  steps for waivers, `cargo deny`, npm licences, SBOMs, dependency intake, install time and a boot
  smoke test.

### Breaking
- `POST /api/v1/search/aggregate` is removed (S4-T11). Send the same measure to
  `POST /api/v1/query/run` as a QuerySpec with `group_by` (`then_by` is a second group field) and
  `aggregates` (`metric_fn`/`metric_field` become `{"func", "field", "alias"}`); the answer's
  `groups` give each group's `keys` and its `values` by alias. `@attome/xrm/report`'s
  `ReportDataService.aggregate` now takes a QuerySpec, and the `AggregateRequest`,
  `AggregateResponse` and `AggregateBucket` types are replaced by `QueryRunRequest`,
  `QueryRunResponse` and `AggregateResult`. Dashboard widgets are unchanged.
- A sign-in provider added on screen signs in only people whose email domain is verified for it
  (Q1-T6): add the domain under `/api/v1/admin/security/oidc-domains`, publish its TXT record and
  check it. Until then its sign-ins end on the login page with `domain_not_verified`. Configured
  providers are unchanged. A provider's `tenant_allowlist` is now enforced: a token whose `tid` is
  missing or not listed ends with `tenant_not_allowed`.
- Password and provider sign-in apply each person's role second-factor policy (Q5-T3).
  `auth.mfa_policy` is now only what a role set to `inherit` means, and a `system.admin`
  holder without a factor must enrol at their next password sign-in. A provider sign-in
  that a required policy covers ends with `mfa_required` unless the provider reported MFA
  or the person is within the grace period. New route: `POST /api/v1/auth/mfa/postpone`.
- `POST /api/v1/auth/logout` answers a JSON body, `{"redirect": ...}` for a session from an OIDC
  provider with an end-session endpoint, `{}` otherwise (Q1-T10).
- `POST /api/v1/sales/orders/{id}/confirm`: `invoice_request_id` is null when the order's
  `billing_rule` is `on_shipment` or `on_delivery` (F6-T13); fulfilment asks billing per shipment line.
- `contact.reports_to` and `contact.dotted_line_ref` are engine-managed (D23-T4): a create or
  `PATCH /api/v1/contact/{id}` naming them is refused; set them with
  `PUT /api/v1/sales/contacts/{id}/manager`.
- `GET /api/v1/cobrowse/sessions/{id}/messages` and `GET /api/v1/cobrowse/visitor/messages` answer a
  `CursorPage` (`items`, `next_cursor`) instead of a bare array, and `GET /api/v1/me/mail-connections`
  a `PaginatedResponse`; the co-browse embed reads `items`.
- `POST /api/v1/admin/content/pages/{id}/publish` (K5-T1): in a space with `require_approval` it
  answers 202 with `status: "pending_approval"`, `published_at: null` and `approval_request_id`;
  every publish result also carries `version_number`.
- Document templates (K3-T1): a docgen template is compiled before it renders, so `{% endif %}`
  must become `{% end %}`, and a field the entity does not have is refused at render (422 naming the
  line and column) instead of rendering empty. A field the user may not read still renders empty.
- `GET /api/v1/{entity}/bulk/{id}?include_items=true` reports its items in the standard batch shape
  (Z14-T6, `attome_types::BatchResult`): each item is `{index, ok?, problem?}`, where `ok` is
  `{record_id, attempts}` for an applied item and `problem` is `{code, message, detail?}` for one that
  did not (`version_conflict`, with the record's current version and state in `detail`, or
  `item_failed`); a pending item has neither. The previous per-item `item_index`, `status`,
  `outcome`, `error`, `conflict` and `attempts` fields are gone. List responses
  (`PaginatedResponse`) gain an optional `warnings: [{code, message}]`, sent only when there is one.
- Stored secrets are write-only (Q18-T6): `POST /api/v1/admin/ai/providers/{id}/credential` and
  `POST /api/v1/admin/integrations/systems/{id}/credential` answer `is_set` and `updated_at`
  instead of `secret_last4`; no part of a user-supplied secret is returned. The AI provider form
  says the key is stored. A test now refuses any secret-looking response property without a listed
  reason (generated secrets shown once at creation, presence flags, references).
- Error bodies are RFC 9457 problem details (Z14-T1): served as `application/problem+json`, with
  `type`, `title`, `status`, `detail`, `code`, `retryable`, `instance` and, for field failures,
  `errors` beside the existing `error`, `message`, `request_id` and `details`, which keep their
  values. A client that checked for exactly `application/json` on an error must accept
  `application/problem+json`; the SDK does.
- `GET /api/v1/billing/disputes/{id}/evidence` answers a `PaginatedResponse` (`items`, page 1 holds
  every document) and `POST /api/v1/billing/accounts/{id}/apply-credit` answers
  `{account_id, payments}` instead of bare arrays (the contract shape guard).
- A request past a limit answers `limit_exceeded` naming the `limit`, its `value` and the `next` step
  (`split`, `run_as_job`, `export`, `retry_after` with `Retry-After`, `contact_admin`): a bulk request
  of more than 500 records and an upload past a storage quota are now `413 limit_exceeded` instead of
  `422 validation_error`.
- A write that sets an attribute the caller may not write (no field-security write grant, a field
  locked to integrations, or a new `options.create_only: true` field on update) answers
  `403 attribute_not_writable` with the attribute in `field`, instead of `403 forbidden` or, for
  create-only, being saved.
- `POST /api/v1/{entity}/{id}/clone` now needs the create privilege on the entity (and on every
  child entity it copies); it used to need only read access.
- `DELETE /api/v1/{entity}/{id}/hard-delete` needs the new `{entity}.hard_delete` privilege besides
  `delete`; an entity whose bin setting requires a reason answers `422` to a delete without one.
- Boot refuses an `inference.generation.base_url` outside the deployment unless
  `inference.allow_external_provider` is true (it used to fail at the first request).
- v2 renames every table, entity and API path segment that carried v1's `xrm_` or `core_` prefix
  (`/api/v1/xrm_service_ticket` is `/api/v1/service_ticket`); see `docs/roadmap-paths.md`.
- Licences are gone: `/api/v1/admin/system-health` reports `modules` instead of `license`.
