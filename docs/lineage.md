# Data lineage

Lineage is the graph of what uses what: which forms, views, queries, reports, dashboards, metrics,
flows and agents read, write or derive which entities and attributes, and which outside systems feed
or read them. It answers "what breaks if I change this field" before the change is published, shows
where a value comes from and where it goes, and exports the graph for an outside data catalogue. The
page is **Administration > Compliance > Lineage** (`/xrm/admin/lineage`).

## The graph

A node is a definition (`<kind>:<id>`, such as `workflow:...` or `metric:...`), data
(`entity:<entity>` or `entity:<entity>.<attribute>`) or an outside system (`system:<id>`).
A link has a kind and a confidence:

| Kind | Meaning |
|---|---|
| `triggers` | the definition starts on changes of the data |
| `reads` | it reads the data |
| `derives` | it computes something from the data |
| `writes` | it writes the data |

| Confidence | Meaning |
|---|---|
| `parsed` | read from the definition itself, down to the attribute |
| `entity_only` | the definition uses the entity, but which attributes is only known when it runs (raw SQL, values supplied when a flow runs, a rule that does not parse) |
| `hand` | documented by a person (below) |

Links are written when a definition is published, in the publish's own transaction. Publishing again
replaces the links that changed, keeps the ones that did not, and never touches a link documented by
hand. A replaced link stays in `lineage_edge_history` with the time it was written and the time it was
replaced, so the graph can be read as it stood at any moment.

What is parsed: rule-language expressions (attributes, lookup hops), stored queries (selected, sorted,
grouped and filtered attributes), views and forms (the attributes they show), dashboards and metrics
(through the query they run), flows (the entity they start on, their conditions, the attributes they
write) and agents (their triggers).

## Impact before a change

Deleting, retyping or renaming an attribute first asks what would be hit. The engine walks the graph
downstream up to 5 hops (at most 10) and reports each definition once, at its shortest distance:

- **breaking**: a dashboard or a metric that uses the attribute directly;
- **affected**: everything else reached. Forms, views, stored queries and flows adjust themselves when
  an attribute goes, and a definition that only uses the entity as a whole never breaks;
- **hidden**: how many reached definitions the caller may not see, never their names.

A breaking item stops the change: delete and type change answer 409 `field_in_use` with the
definitions listed, dry runs included. The change dialog of a field shows the same report before
anything is applied.

## Walking the graph

`GET /api/v1/lineage/{kind}/{ref}` walks downstream (what uses this) or upstream (what this uses, or
what writes this data), 1 to 10 hops (3 by default) and at most 2,000 nodes. `kinds` keeps only some
kinds of definition, and `at` (a moment such as `2026-12-01T00:00:00Z`) reads the graph as it stood
then. Every node says what it is called, what it is part of (a widget's dashboard, a form's entity),
how many hops away it is, and whether it is or uses `personal` data.

Any signed-in person may call it. Administrators of the compliance area see every node; anyone else
sees the data they may read, and everything else is counted in `hidden` and not walked through.

- `GET /api/v1/lineage/compare?since=&until=` lists the links that began and ended between two
  moments, the latest first. Without `until` it compares with now.
- `GET /api/v1/lineage/cleanup` lists the links to things that are gone, definitions that depend on
  themselves through others, and the attributes this deployment added that nothing uses.

Names come in the reader's language: pass `locale` (such as `ar-SA`).

## Links documented by hand

Systems Attome cannot parse (a warehouse that reads an export, an ERP that feeds an import) are
documented by hand: `POST /api/v1/lineage/manual-links` links an outside system (name, kind,
direction) or a definition to an entity or attribute, with a link kind and a required note;
`DELETE /api/v1/lineage/manual-links/{id}` removes one and keeps it in the history. Administrators of
the compliance area and the owners and stewards of the entity's data domain may do both, and each
change writes a configuration security event. A parsed link between the same two cannot be overwritten
by hand (409). Connector definitions do not write their links by themselves yet.

## Export

When the deployment setting `lineage.export_enabled` is on (off by default),
`GET /api/v1/lineage/export/openlineage?namespace=` gives administrators one OpenLineage `RunEvent`
per definition: its inputs are what it reads or derives from, its outputs what it writes, with the
attributes as each dataset's schema. Only names from the graph leave, never record values. Nothing is
pushed; the outside catalogue pulls, and each pull is a security event.

## Agent tools

`lineage.downstream`, `lineage.upstream` and `lineage.impact` run the same walk and impact engine as
the person the agent acts for. Agents are told to run `lineage.impact` before proposing any schema
change.

## Routes

| Route | Who | Does |
|---|---|---|
| `GET /api/v1/lineage/{kind}/{ref}` | signed in | Walks the graph. |
| `GET /api/v1/lineage/compare`, `GET /api/v1/lineage/cleanup` | compliance administrators | What changed between two moments, and what needs tidying. |
| `GET /api/v1/admin/lineage/impact?entity=&attribute=&change=&depth=` | compliance administrators | The impact of a change (`delete`, `retype`, `rename` or `other`). |
| `POST /api/v1/lineage/manual-links`, `DELETE /api/v1/lineage/manual-links/{id}` | compliance administrators, domain owners and stewards | Links documented by hand. |
| `GET /api/v1/lineage/export/openlineage` | compliance administrators, when enabled | OpenLineage export. |
