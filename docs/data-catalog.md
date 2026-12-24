# Data catalogue

The data catalogue answers "which data do we have, what does it mean, who looks after it, who uses it
and how do I get to it". It is built from the metadata itself, with no crawler, and stays current
because it is rebuilt whenever the model is published. The page is
**Administration > Compliance > Data catalog** (`/xrm/admin/data/catalog`).

## Assets

`catalog_asset` holds one row per asset, keyed by `(kind, ref)`:

| Kind | Ref | From |
|---|---|---|
| `entity` | logical name | `entity_info` |
| `attribute` | `entity.field` (its parent is the entity) | `attribute_info` |
| `option_set` | `entity.field` of a choice attribute | `attribute_info` |
| `view` | id | `view` |
| `saved_query` | id | `sql_query` |
| `report` | id | `attome_report` |
| `dashboard` | id | `attome_dashboard` |
| `metric` | id | `dashboard_metric_definition` |
| `flow` | id | `workflow_definition` |
| `agent_tool` | action id | the AI action registry |

The index is rebuilt after every model publish and by the `catalog_asset_rebuild` job (every 15
minutes, and once at boot), so changes made through the admin routes are picked up too. Only what
changed is written, and an asset that is gone, inactive or deleted drops out. An entity's data domain
and an attribute's label (`personal`, `financial`, `health`, `secret`, `public`) come along. An
attribute without a confirmed label takes the one its data classification implies.

Names and descriptions in English and Arabic feed one search vector with Arabic normalisation: alef
forms, taa marbuta and diacritics are folded. The search finds words while they are typed, and lists
what is called by them before what is only described by them. A description someone has written is never
overwritten by the metadata; an emptied one gives way to the metadata's own again.

## Who sees what

Reading the catalogue needs the `metadata.read` privilege. A person sees only the entities they may
read, and within them only the attributes they may read: one that is sensitive, or whose label
(personal, financial, health or secret) was confirmed, also needs its field read grant. A hidden
attribute is never named anywhere: not in the list, the fields, the profile, the lineage or the
personal data map.

Administrators of the compliance area look after the catalogue and see all of it, without
`metadata.read`. A profile sums up the values of all records, so everybody, they included, sees it only
for the attributes they may read in bulk.

With `catalog.show_hidden_existence` on (it is off by default), a hidden attribute is listed by name
only, marked `hidden`, so the person can ask for access to it.

## Routes

| Route | What it does |
|---|---|
| `GET /api/v1/catalog/assets?q=&kind=&domain=&label=&ref=` | Search, with counts per kind, domain (with its name) and label. Each count applies the other choices, so a choice never hides its alternatives. `ref` finds one asset by its reference. |
| `GET /api/v1/catalog/assets/{id}` | The asset page: description, domain and stewards, label, terms, quality, profile, lineage, usage, certification, history, and the caller's own waiting request. An entity's page lists its `fields`. A fact that does not go with the kind is `null`. |
| `PATCH /api/v1/catalog/assets/{id}/description` | Edits the description in both languages, with `If-Match`. The new text is a draft. |
| `POST /api/v1/catalog/assets/{id}/description/approve` | A compliance administrator approves the draft with `If-Match`, and its status becomes `reviewed`. |
| `POST /api/v1/catalog/assets/{id}/access-requests` | Asks for access with a reason, to something the catalogue shows the person. Only one request per person and asset can be pending. |
| `GET /api/v1/catalog/access-requests?status=` | The requests the caller may decide, the longest waiting first. |
| `GET /api/v1/catalog/access-requests/{id}/roles` | The roles that give the access asked for and that the caller may hand out, the smallest first. |
| `POST /api/v1/catalog/access-requests/{id}/decide` | Grants a role, for as long as wanted, or refuses. |
| `GET /api/v1/catalog/personal-data-map` | Every attribute labelled personal, financial or health, with what uses it. |
| `GET /api/v1/catalog/export` | Every asset's metadata, paged, for a harvester such as Purview or Collibra. It never includes record values. It answers only when `catalog.export_enabled` is on; otherwise it returns 404. |

Pass `locale` (such as `ar-SA`) to read names in that language.

## Requests for access

A request goes to the stewards of the asset's data domain, else to its owners, else to the compliance
administrators. They get a notification, and the request waits in the catalogue's list of requests
and in the [stewards' inbox](data-governance.md). The person who asked is told how it was decided.

Compliance administrators and the owners, stewards and deputies of the data domain may decide. The
domain is the asset's own, or its entity's. Anyone else gets 404, so they cannot learn that the
request exists.

Whoever decides chooses among the roles that let someone read the asset's entity (and the attribute
itself, where that takes a field grant), that carry nothing beyond their own privileges, and that the
person does not hold yet. A role with full administration is never offered.

A grant goes through the role-grant path that `/api/v1/admin/security` uses: step-up, the
granter's ceiling and the approval gate. If the grant needs an approval, the request records it.
If the grant is refused, the request returns to pending and nothing is given.

## Usage

The nightly rollup (`catalog_usage_rollup`) records for each entity:

- the record count;
- the last write;
- search impressions over 30 days;
- what uses it, counted per kind and taken from the [lineage](lineage.md).

An entity is flagged `unused` when it has had no write for 90 days, no search impression for 30
days, and nothing uses it.

## Agents

Four AI actions reach the catalogue through the `CatalogTools` seam. Each acts as the person, with
the same privilege and visibility rules:

- `catalog.search`: finds assets by words and kind.
- `catalog.describe_asset`: returns an asset's page.
- `catalog.ask`: answers a question in plain words, citing the assets a search found (judged like
  `knowledge.answer`).
- `catalog.draft_descriptions`: proposes descriptions. They stay drafts until a compliance
  administrator approves them, and an agent's call waits for a person to confirm it.

## Audit

The following are audited:

- description edits and approvals (Configuration category, in the edit's own transaction);
- access requests (`catalog.access_requested`);
- refusals (`catalog.access_refused`);
- grants, through the role-grant path's own events.

Exports are not audited yet.

## Not built yet

- Semantic search.
- Outside systems as assets.
- Questions on assets.
- An export in an open metadata standard: which standard to follow is still undecided.
