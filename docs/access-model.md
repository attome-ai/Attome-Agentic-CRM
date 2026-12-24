# The access model

Who can see and change a record, field by field. One filter decides record access
(`attome_security::rls`), one gate decides field visibility (`attome_security::field_gate`), and every
grant path checks conflict rules. This page is the model; the admin routes are in `openapi.json` under
`admin-security`.

## Privileges and levels

A person gets access through **roles** (held directly or through a **team**), **permission sets**, and
privileges granted to them directly. A per-entity privilege `{entity}.{action}` says *whether* they may do
something to an entity; a **level** per role and entity says *how far*:

| Level | Value | Records |
| --- | --- | --- |
| None | 0 | Only those shared with them |
| Team | 1 | Through shares to their teams |
| Business unit | 2 | Those in their units (and, by default, the units under them) |
| Global | 3 | All |

Levels are kept per operation in `role_mm_entity_access` (and `permission_set_entity_access`):

| Operation | Gated by the privilege | Level when not set |
| --- | --- | --- |
| read, update, delete | `{entity}.read` / `.update` / `.delete` | Global (no access row) |
| create | `{entity}.create` | the write level |
| assign | `{entity}.update` | the write level |
| share | `{entity}.share` | the write level |
| export | `{entity}.read` | none |
| bulk | `{entity}.bulk` | none |

Export and bulk are denied unless granted. A role in the D-589 **legacy** bulk mode (every role created
before it) keeps today's reach: export at its read level, bulk at its write level. A person's level is the
highest any of their roles, sets or direct grants gives (direct grants are Global).

**Child units.** Each business-unit level has a flag, `{operation}_bu_children`, on by default. Off, the
level reaches only the person's own units (memberships and home unit), not the units under them. Where
several roles give business-unit level, child units count when any of them includes them.

**Ownership.** A role can let owners see the records they own (`{operation}_owner_visible`), whatever
its level.

**My records and everything under me.** A role can also reach, per operation, the records owned by the
person and by everyone under them in the position hierarchy (`{operation}_owner_subtree` for read, write
and delete), whatever its level: a manager with no level of their own sees their team's records. The
subtree is resolved with the rest of the person's access and is separate from the position-hierarchy
switch that widens shares.

**Conditional grants.** A role's privilege may carry up to three conditions that narrow which records it
reaches (D-369): a field compared with a value, or (operator 7) a rule expression such as
`amount > 100 and status == "open"` over the entity's filterable, ungated fields. An expression runs in the
database as part of the filter; one the SQL translation cannot express (the clock, lookups, lists,
functions without a SQL meaning) is refused at save with 422 `untranslatable_condition`, and one that stops
translating later (a field removed) denies rather than opens.

A condition may name the caller: the value `@me` (operator `eq`) is the user making the request and
`@my_teams` (`eq` or `in`) their teams, both on a lookup field, so `owner_ref eq @me` reaches the records
someone owns without a role per person. It may also follow one lookup, written `lookup.field`: the record's
`lookup` points at a row of another entity whose `field`, itself a lookup, matches the value, so
`partner_account_ref.partner_manager_ref eq @me` on a deal registration reaches the registrations of the
partners the caller manages. Both ends must be filterable, ungated lookups, checked at save; the far end is
resolved from live metadata when the grant loads, and a hop that no longer resolves denies rather than
opens. A hop compares with `eq`, `ne` or `in`, with an id, a list of ids, `@me` or `@my_teams`.

Where the sales pack's territories are installed, `@my_territories` (`eq` or `in`) names the accounts in
the caller's territories: those an `account_territory` row places in a territory the caller is a live,
current member of (`territory_member`, inside its `starts_on`/`ends_on` window). On `account` it compares
the record's own `id` (`id eq @my_territories`); elsewhere a lookup to account, so `account_ref eq
@my_territories` on `opportunity`, `contact` or `case` reaches the deals, people and cases of those
accounts, as does an entity controlled by its account. Membership is direct: a parent territory's
members do not reach its children's accounts through the hierarchy (D13-T2, V2-D1813).

A condition narrows every path that reads records, at every access level: the record itself, lists and
`query/execute` (a custom multi-entity query through each mapped id column), reports, exports, lookups and
related columns, the change feed and live stream, and the engines' own lists (`attome_security::read_scope`
binds the tier, owner visibility and conditions together). Search holds no record fields, so search,
similar passages, image search and the record graph check their hits against the records and leave out
those a condition hides; search does so before it counts, so its total and facets agree with what is shown.
Knowledge retrieval narrows the collections it searches by the condition on the collection entity's read.

## Suggested roles

Modules suggest roles (`GET /api/v1/admin/security/role-templates`, for the licensed modules): a sales
rep and a sales manager, and an auditor. Installing one (`POST .../role-templates/{key}/install`)
creates an ordinary role with the template's privileges and levels, which administrators then own;
upgrades never change it. A privilege or entity the deployment does not have is skipped and named.

## Permission sets

A permission set is an additive bundle of privileges and entity levels, assigned to a user or a team,
optionally until an end date (`ends_at`). A live assignment counts exactly like one more role; an ended one
gives nothing. A set never takes access away and never carries `system.admin` (refused with 422
`set_cannot_grant_admin`).

- Sets: `/api/v1/admin/security/permission-sets` (with `/entity-access` and `/privileges`). They travel in
  bundles and changesets and, on the production profile, change only through a promoted changeset.
- Assignments: `/api/v1/admin/security/permission-set-assignments/{set}`. They are environment data, like
  a user's roles, and do not travel.

## Sharing

- **Record shares** give one user or team `view` or `action` on one record; a `deny` share wins over
  everything but administration.
- **Default shares** give a user or team every record of an entity.
- **Sharing rules** (the `sharing_rule` metadata kind) share an entity's records owned by a unit, a team or
  a role's holders with another unit, team or role, to read or to read and change. A rule is a condition in
  the filter, not share rows, so it stops applying the moment it is unpublished; a deny still wins. A rule
  that would pick records by a condition is refused at save. Search and audit lists, which filter many
  entities at once, do not apply rules yet: they show less, never more.

## Controlled by parent

An entity's settings can make its records follow a parent record:
`"access": { "mode": "controlled_by_parent", "lookup": "<attribute id>" }` names one of the entity's
many-to-one lookups. A person then sees and changes a child record exactly when they may see or change its
parent record: their level is their level on the parent entity (through the parent's privilege), and the
filter checks the parent record's unit, owner, shares, sharing rules and deny. A deny share on the child
record still wins, and a child whose lookup is empty is visible only at Global level.

It is one hop: the parent's own roles decide, and a parent that is itself controlled by its parent is not
followed further. The lookup is checked when the settings are saved and again when the version is loaded;
one that no longer resolves is left out (the entity keeps its own access) and named in the log. Search and
audit lists, which filter many entities at once, apply the child's own levels: they show less, never more.

## Ownership models

An entity's settings pick who its records belong to for access:
`"access": { "mode": "own", "ownership": "organisation" }`.

| Model | A record belongs to | What the levels reach |
|---|---|---|
| `user_or_team` (default) | its owner | User/Team: the person's own and their teams' records; Business unit: the units' records; Global: all. |
| `organisation` | the organisation | Any level a role grants: every record. With no role, only what is shared. |
| `unit` | its unit (`organization_ref`) | User/Team: records of the person's own units; Business unit: those units and the units below; Global: all. Owning a record grants nothing by itself. |

Shares, sharing rules and deny shares still apply to `unit` entities; an `organisation` entity reached
through a role is not filtered at all, as at Global level. Only the record filter of the entity's own
lists and records follows the model: search and audit lists keep the default rules, so for an
`organisation` entity they show less, and for a `unit` entity they still show the records a person owns.
Ownership applies to an entity with its own access, not one controlled by its parent. A change takes
effect when the metadata version is published; a person's access resolved before an entity became
`unit` reaches none of its records at User/Team level until it is resolved again.

Before switching an entity, `GET /api/v1/admin/security/ownership/{entity}/preview?target=unit` (or
`organisation`) counts its records and owners and, for `unit`, the records with no unit, how many their
owner's home unit can fill and the records whose unit is not their owner's. `POST
.../ownership/{entity}/prepare` fills those units in the background, 1,000 records at a time. The model
itself changes when the entity settings are published, all at once; until then the old one applies.

## When someone leaves

An entity's settings can name where a disabled person's records go:
`"access": { "mode": "own", "leaver": "manager" }`, or `"team"`, or `"user:<email>"`. Disabling a person
queues a job that, for each entity with a rule, moves the records they own: to someone holding the
position above theirs (`manager`), to their first team by name (`team`), or to the named person. It runs
as the administrator who disabled them, through the mass reassign, so each record goes through its
normal path and audit; past the inline size it runs in the background. An entity whose new owner cannot
be found is skipped and named in the log. Records an agent creates are owned by the person the agent
acts for.

## Fields

A sensitive field needs a **field-security** grant: a profile, assigned to roles, that grants `can_read`
and `can_update` per field. A field is sensitive when it is marked `is_sensitive` (read as Secret) or its
sensitivity label is Personal, Financial, Health or Secret and a builder confirmed the label (setting it
through the admin field routes confirms it). Labels the A1-T1 migration mapped from `data_classification`
stay unconfirmed and gate nothing until confirmed, so no field disappears on upgrade. A grant may instead **mask** the field (`mask_format`:
`last4`, `email`, `phone` or `full`): the database computes the mask, so the value never reaches the
client in full; record reads and lists show the mask, export and other bulk surfaces hide the field, and a
masked field cannot be changed. A grant in full from any profile wins over a mask.

A grant may also carry a **read condition** (`read_condition`, Q15-T3): a rule expression over the
record's own fields, in the language and with the fields a record grant condition may use, such as
`region == "gcc"`. Its holder sees the field in full on a record read or in a list only on the records
that meet it (a list's default columns: naming the field in `select`, a filter or a sort is refused as
for any hidden field); on the others the field stays hidden, or masked when another profile masks it. Such a grant
reads only (no `can_update`, no `mask_format` on the same row), a grant in full from any profile wins over
it, and every other surface (export, query, reports, AI context, search) keeps the field hidden. A list
leaves an encrypted field hidden, since it decrypts nothing. An expression that no longer translates (a
field it reads was deleted) shows nothing. An agent keeps a read condition only where its sponsor reads
the field in full, and takes the sponsor's condition where it reads the field in full itself.

Bulk surfaces (export, query, reports, AI context) also need the field listed for the role, unless the
role is still in D-589 legacy mode.

**Who saw a Financial or Health value.** Every read that shows a confirmed Financial or Health value in
full (record reads, lists, `query/execute`, reports, AI context and document generation) is logged in
`field_view_log`: who, which entity, record and field, and when. A masked value is not logged. Each node
buffers up to 10,000 entries and writes them every ten seconds; a read that finds the buffer full writes
it before answering, and fails if it cannot, so no entry is dropped. A node that stops between writes
loses at most ten seconds of entries.

## Conflicting access

A **conflict rule** names two roles, privileges or permission sets one person must not hold together
(`/api/v1/admin/security/role-conflicts/rules`). Every grant that adds access checks the rules in its own
transaction: a direct role grant, joining a team, a team's new role, and a set assignment. A rule fires
when the grant would complete the pair:

- `refuse`: 409 `role_conflict`.
- `approval`: a direct role grant goes to a second administrator, with a reason required; the other paths
  refuse with `role_conflict_needs_approval`.

`GET /api/v1/admin/security/role-conflicts/current` lists who holds a pair today.

## Seeing and acting as someone

An administrator can start a session as another person (`POST /api/v1/admin/security/impersonation`
with the person, `view` or `act`, and a reason), after a fresh step-up (`impersonation`). The session lasts
30 minutes, is never refreshed, and is ended early with `DELETE .../impersonation/{id}`; an administrator
holds one at a time. Nobody is impersonated who is an administrator or a machine identity.

The administrator then sends the session id in the `x-attome-impersonation` header from their own signed-in
browser (never an API key or a machine), and each request runs with the person's access:

- **View as** changes nothing: every request but a read (and running a query or a search) is refused with
  `impersonation_read_only`.
- **Act as** needs the person's consent: the person allows one administrator, for 1 to 72 hours
  (`POST /api/v1/me/impersonation-consents`), and can withdraw it at any time, which also ends the session.
  Their credentials, second factors, keys, sessions and consents, approval decisions and administration are
  never done as them (`impersonation_refused`).

Every request in a session is logged before it runs (`impersonation_request`), and refused if it cannot be.
A request naming an unknown, ended or expired session is refused with 422 `impersonation_ended` (not 401, so
the browser does not take it for an expired sign-in), and the banner closes.
Every audit row it writes names both people: the person's access was used (`acting_user_id`), by whom
(initiator `impersonation`, the session, and `impersonator:<administrator id>`), all in the v2 hash. The
person sees every session about them at `GET /api/v1/me/impersonation-sessions`.

## An agent acting for a person

An agent session token may name the person the agent acts for (`sub`) and the agent (`act`, as in
RFC 8693); a staff or portal session that carries `act` is refused. Such a request gets only what
both may do: the records are reached through the person's own teams, units, subordinates and
ownership; privileges and field read and write grants are those both hold; a field masked for either
stays masked, and a grant condition of either must hold; each entity's access level is the lower of
the two; and it is never an administrator, even when both are (Z4-T8, V2-D1812,
`attome_security::acting_for`).

## Second factors by role

Each role can set what it asks of a person signing in: a second factor `required`, `optional` or
`off`, or `inherit`, which takes the deployment's `auth.mfa_policy`. The deployment value is the
default under the roles: it applies to a role set to `inherit` and to a person whose roles set
nothing. A role may set its own mode instead, stricter or not.

- **The strictest role wins.** A person with one `required` role and one `off` role needs a
  factor. The factors their roles allow are the ones every role allows.
- **Administrators always need one.** A `system.admin` holder needs a passkey or TOTP (or a
  recovery code) at every password sign-in, with no grace period, whatever the roles say. An
  administrator without a factor is asked to enrol at their next sign-in.
- **Grace period.** When a role requires a factor a person has not set up, the role's
  `mfa_grace_days` lets them sign in and put enrolment off a day at a time
  (`POST /api/v1/auth/mfa/postpone` with the pending sign-in token) until the grace period ends.
  After that, sign-in continues only through enrolment.
- **Provider sign-in.** A sign-in through a provider meets a required policy when the provider
  reports that it checked a second factor; otherwise it is refused with `mfa_required`.
- **Emailed codes.** A role may list `email` among its factors (`mfa_factors`). When every role of
  a person does, and their email address is verified, a one-time code sent by email
  (`POST /api/v1/auth/mfa/code/send`, then `POST /api/v1/auth/mfa/code/verify`) can be their second
  factor, with or without an authenticator app. It is the weaker factor: it works once, for a
  minute, and no step-up counts it as phishing-resistant. Never for an administrator. SMS and
  WhatsApp codes come with those channels.
- **Remembered browsers.** After entering a second factor, a person may ask for the browser to
  be remembered (`"remember": true` on `POST /api/v1/auth/mfa/verify`). Their next password
  sign-ins from it skip the second factor for the role's `remember_device_days` (30 by default;
  the strictest role's shortest), until a password change, reset or disable, or a sign-out of
  every session. An administrator's browser is never remembered. The browser holds only an
  opaque token; the server keeps its hash.
- **Risky sign-ins ask again.** A remembered browser still gets the second factor when the
  sign-in is risky: a browser family (browser and operating system, not its version) or a country
  not seen for that person in 90 days, or three wrong passwords in a row just before. The country
  comes from the offline database `auth.geoip_database` names; without one, only the device and
  the failures count. What was seen is kept per person without the address; a person with no
  history yet is not judged.

- **Directory accounts (LDAP).** With `auth.ldap` set, a person signs in with their directory
  username and password (`POST /api/v1/auth/ldap/login`): Attome's service account finds their
  entry and the directory itself checks the password, over LDAPS or StartTLS only. Their Attome
  account is the entry's email address. Each sign-in gives the roles `auth.ldap.group_roles` maps
  their groups to and takes back the roles the directory gave earlier that no group gives now;
  a role an administrator gave is never touched, and a role carrying system administration is
  never given by a group. A directory password counts as a password: SSO-only rules refuse it and
  a role that requires a second factor asks for one.
  Every night the `ldap_sync` job lists everyone `user_filter` finds (its `{username}` read as any
  value, paged, all or nothing), links each person with an email address to their account as a
  sign-in would (creating it only with `create_users`), applies their groups' roles, and disables
  the active directory-linked accounts the directory no longer lists, as an administrator's
  disable does. An empty listing disables no one, and neither does one that would disable more
  than half the linked accounts (beyond five); the sync logs an error instead. Break-glass and
  reserved accounts are never disabled, and a disabled account is never re-enabled by the sync.
- **Passkeys.** A person adds passkeys on Settings > Security after a fresh step-up
  (`passkey_manage`); a passkey is then a second factor like an authenticator app
  (`POST /api/v1/auth/mfa/passkey/start` and `/verify` with the pending sign-in token), and a
  step-up factor. Signing in with a passkey alone, with no password
  (`POST /api/v1/auth/passkey/start` and `/verify`), works only for a person holding a role whose
  sign-in policy sets `passkey_sign_in`, and never past a single sign-on rule. Passkeys are bound
  to `auth.passkey_rp_id` (the frontend URL's host when unset); one registered under a host never
  works under another. An administrator's MFA reset removes the person's passkeys.

A role's mode is stored with its sign-in policy (`role_auth_policy`) and edited on the role form's
Sign-in tab, through `GET` and `PUT /api/v1/admin/security/roles/{id}/auth-policy`: single sign-on
only, the second-factor mode (a role that grants administration requires a factor until its own mode says
`off` or `optional`, which only a full administrator may set; an administrator who has a factor is asked for
it either way), the allowed factors (codes sent by email or message are never used,
nor offered, for a role that grants administration), grace days (0 to 90), remember-browser days
(0 to 365), phishing-resistant only and passkey sign-in. Each field of the `PUT` is optional; the ones given change.
The page "Two-step sign-in" of the Administration area lists who has which factor, by role. While a person's grace period runs, the
sign-in page offers "Set up now" or "Later (N days left)"; a code may be typed in Arabic-Indic
digits.

## Explaining access

- `GET /api/v1/{entity}/{id}/access/explain?user=&action=` explains one record: every source the filter
  applies (administrator, privilege, role level, business unit, ownership, user and team shares, default
  share, sharing rule, deny), with the deciding one marked. Asking about someone else needs the Security
  administration area; asking about yourself needs read access to the record.
- `GET /api/v1/admin/security/users/{id}/effective-access?entity=&action=` lists every path to a
  person's level on an entity: roles direct and through teams, permission sets, conditional grants, the
  position for hierarchy roles, and direct grants.

## Screens

The Administration area has a page for each part. "Access levels" shows what one role may do with
every record type; "Permission sets", "Role conflicts" and "Role templates" are what they say; "Users"
leads to "User access", which lists what one person may do and where each role comes from. What needs a
feature switch (`/api/v1/admin/features`, all off by default) says so on its page and offers to switch it
on to whoever may:

| Switch | Turns on |
| --- | --- |
| `security.permission_sets` | Permission sets |
| `security.role_conflicts` | Role conflicts |
| `security.grant_end_dates` | End dates and reasons when a role or a permission set is given |
| `security.child_units` | The choice whether the organizations below count, beside each level |

The switches hide screens only. The routes stay open to administrators whatever the switches say, and a
hidden child-unit choice is saved as included.

## Unused privileges

Each node counts privilege use per person and day (the four central privilege checks; a few engine
routes that read privileges directly are not counted). A daily job drafts a removal proposal for each
role privilege none of the role's holders used in 90 days
(`GET /api/v1/admin/security/privilege-removal-proposals`). A proposal is only a draft for a person to
review; a dismissed one is not proposed again for 90 days.
