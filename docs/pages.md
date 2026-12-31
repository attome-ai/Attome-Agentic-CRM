# Pages

A page (the `page` model kind) is a tree of parts: a custom page for a team, a page of a web portal, or
the page of a record. Each part is bound to the data it shows and runs under the signed-in person's own
rights. The web app shows a published page at `/xrm/pages/{id}`, with `?entity=&record=` for a record page.

**Administration > Custom pages** (`/xrm/admin/pages`) lists them and starts a new one. The designer
(`/xrm/admin/pages/{id}/design`) draws the page as people see it, with real records in it: parts come from
the list at the side, move by pointer or by key (Alt with the arrows), and say what they show in the
settings beside them. **Preview** shows it for one record or one language and starts nothing. A page an app
ships opens read-only there; make a copy to change it.

## Bindings

A component's `binding` names one source:

- `view` or `query`: a view or stored query, by id.
- `entity`: a record type's records, by logical name, as its default list shows them.
- `record`: `current` (the page's record) or a lookup attribute of it, by id.

On a record page, a `view` or `entity` binding may add `related_by`, a lookup field of the listed
records that must name the page's record. An `entity` binding may also add `where`, up to ten
`{ "field", "op", "value" }` conditions with the operators of a list's own filters: `eq`, `neq`, `gt`,
`gte`, `lt`, `lte`, `contains`, `starts_with`, `ends_with`, `under` and `above` with one value (also a word
such as `@this_month` or `@me`), `in`, `contains_any` and `contains_all` with up to 50 texts, and `is_null`
and `is_not_null` without one:

```json
{ "id": "deals", "type": "list",
  "binding": { "entity": "opportunity", "related_by": "account_ref",
               "where": [{ "field": "stage", "op": "in", "value": ["proposal", "negotiation"] }] } }
```

A `metric` bound to a record type shows how many records match. A part bound to a record type that is not
installed on the deployment, or that the person may not read, hides itself.

## Record pages

A record page with `"default": true` is its record type's record page. `GET
/api/v1/model/entities/{entity}/record-page` returns it: the customer's own first, then an
installed app's. The customer 360 panel on a record's form links to it.

The crm pack ships `account-360` (`packs/crm/model/page/crm/account-360.json`): counts of open
opportunities, unpaid invoices, cases and contacts, the account's summary, and tabs for its
contacts, open opportunities, cases, invoices and timeline. Cases and invoices show when the
customer-service and finance packs are installed.

## Portal pages

A page with `"audience": "portal"` is shown to a web portal's signed-in users at
`/p/{keyword}/{page name}`, the page named `portal-home` at `/p/{keyword}`, and a record page at
`/p/{keyword}/{page name}/{record id}`. A page with `"audience": "public"` also opens for a guest who has
not signed in, so publish as public only what anybody may see; for every other name a guest is asked to
sign in and is led back afterwards, whether there is such a page or not. The portal app reads them with
`GET /{keyword}/api/v1/pages` and `GET /{keyword}/api/v1/pages/{name}`. The first leaves out a page of which
the person's role may use nothing, and names the portal's two places that are no pages of their own:
`shop` for a member whose company may buy, and `community` for whoever may read the forum.

Every part reads its data through that portal's record API under the portal user's own role plan: an
`entity` binding with `related_by` and `eq` conditions becomes the record list's equality filters, a view
or query binding shows nothing, and flows and actions are not offered. The page's editor says which parts a
visitor will not see. A navigate target names the portal as `-` (`/p/-/portal-case/{id}`). A record page whose root has
`props.reply = {"entity", "lookup", "body"}` gets a reply box: the reply is a record of that entity
whose lookup names the page's record, written through the portal's plan like any portal write.
A page whose root has `props.create = {"entity", "fields": [...]}` gets a create form (AC11-T2):
it asks for the listed fields the portal user's plan lets them write, as
`GET /{keyword}/api/v1/metadata/{entity}` describes them (a choice as a list, a lookup as the
records of its target the user can read), and creates the record through the portal's record API.

A `custom` component renders the block kind registered under its `component` name. A feature entry
point registers its blocks with `providePageBlocks([{component, load}])` on the injector that shows
the pages, where `load` imports the block's component only when a page shows one. Each block
receives the page node as its `node` input and reads the page (its record, language and
`site`, the portal's keyword) through `PageContext`. An unregistered name shows its id. Portal pages
register the store's blocks (`store.*`, `docs/portal-shop.md`).

The customer-service pack ships `portal-home`, `portal-cases`, `portal-case` (with replies as
`case_message` records, pack changeset 0004), `portal-knowledge` and `portal-catalog`. What each
shows depends on the portal role's grants on `service_ticket`, `case_message`,
`knowledge_data_item` and `service_offering`.

The portal has pages of its own as well: `login` (with the portal's sign-in providers), `two-step`,
`forgot-password`, `reset-password`, `accept-invitation`, `verify-email`, `verify-signup`, `profile`,
`consent`, `privacy`, `shop` and `community`. A page with one of these names would never open, so give it
another. The emails the portal sends (new password, invitation, confirm the address) lead to them.

The partner pack ships `portal-home` (leads offered, deal registrations, resources),
`portal-deals` (a partner registers a deal through the create form), `portal-deal` (its status and
protection end), `portal-resources` (published `partner_resource` records, pack changeset 0002),
`portal-leads`, `portal-opportunities`, `portal-mdf` (funds, requests and claims),
`portal-certifications` and `portal-performance` (the partner's scorecard snapshots). Each shows what
the member's partner role reads (`attome partner portal-roles`): their own partner's records only.
MDF requests and claims are made through the partner routes, not a create form.

### A portal on its own domain

A user administrator gives a portal its own domain with
`PUT /api/v1/admin/webportals/{id}/domain` (`{"domain": "support.example.com"}`, `null` clears it;
one portal per domain; audited). Point the domain's DNS at the server: on that host, `/` asks
`GET /api/v1/portal-host` and opens the portal, and every portal call is same-origin there. With
ACME on (see [edge.md](edge.md)), the certificate covers every portal domain found at boot, so
restart after adding one. Behind a proxy that terminates TLS, add the domain to its certificate
instead.

On **My data** (`/p/{keyword}/privacy`, R1-T2) the person asks for a copy of their data, a portable file, a correction, a restriction, an
objection or erasure, giving their password again to prove it is them
(`POST /{keyword}/api/v1/me/privacy-requests`), and follows each request's status and deadline
(`GET` there). A request is a [personal data request](personal-data-requests.md) about their verified
email address, worked by staff with the others under the deployment's law.

## Metadata forms on record pages

A record page opens the entity's metadata form in the plan form (A12-T5): the shared base form every
hand-written form uses (header actions, live rules, field security, conflicts, duplicates, the
record tabs, form hooks), laid out by the form's plan (tabs, sections, columns, fields).
`GET /api/v1/model/entities/{entity}/runtime-form` answers which form, and where it comes from:

- `source: setting`: the deployment names it in `forms.runtime_entities`, a map of entity logical
  names to form ids (`{"deal": "<form id>"}`). It replaces any hand-written form; removing the
  entity from the setting brings that form back.
- `source: published`: the entity's own published main form, named after the entity and with no
  targeting, as a pack ships it. The web app shows it only when the entity has no hand-written form.

The page shows once the record and the form's plan are both there. When the plan cannot be read, it says
so and offers to try again; when the form is not there any more, the record opens with the form that took
its place, or with the default form.

The answer is 404 when the entity has neither. Its hand-written form, if any, is shown; without one the
record opens in the **default form**: every field the person may see, the name first, then the
required fields, then the rest in the entity's order, with long content (rich text, files, JSON) in a
section of its own. So a new entity's records can be created and edited at once; publish a form when
the layout matters.

A form section can be shown only when it has something to show (D24-T11): `"visible_when":
"any_filled"` on the section hides it while all of its fields are empty, and shows it once one has a
value, in the stored record or the values being edited. Use it for data that arrives filled (company
enrichment, an integration) rather than typed in; the default is `"always"`. The CRM pack's account
form shows **Company details** this way, and its contact and lead forms **Profile**.

`"folded": true` shows a section by its name and what is in it until somebody opens it, for what is rarely
needed: the numbers and settings of a quote stand under **More details**.

A section can hold the records that point at the one on the form (`related`), such as the lines of a quote:

```json
{ "label": "xrmForm.tabs.lines",
  "related": [ { "entity": "<quote_line>", "via": "<quote_line.quote_ref>", "editable": true,
                 "fields": ["<quote_line.product_ref>", "<quote_line.quantity>", "<quote_line.unit_price>"],
                 "totals": ["<quote.subtotal>", "<quote.vat_estimate>", "<quote.grand_total>"] } ] }
```

- `via` is the lookup that holds the record on the form; it may be left out when the entity has only one.
- `fields` are the columns, fields of the listed records. Without them the list has the columns its entity's
  own list has.
- With `"editable": true` the rows are typed in the form and saved together with it, all of them or none.
- `totals` are fields of the record on the form, shown under the rows; the last one is the sum.

A field the server works out (`line_total`, `grand_total`) is shown and not asked for, on every screen.
