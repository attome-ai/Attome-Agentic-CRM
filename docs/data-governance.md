# Data governance

Who is accountable for which data, and how that accountability is worked: domains, governance roles,
policies and their exceptions, the steward inbox, governed change at publish, certification, and the
coverage report. Governance is off until the first domain is created.

## Domains

A data domain (Customer, Product, Finance, HR) can sit under a parent domain (`parent_ref`). Each entity
belongs to at most one domain (`entity_info.domain_ref`). Compliance administrators manage them:

- `GET`/`POST /api/v1/admin/governance/domains`, `GET`/`PATCH`/`DELETE .../domains/{id}`. Each answer
  names the domain's owners and stewards and counts its entities. No two domains share a name. In a
  `PATCH`, a field left out stays as it is and a `null` `parent_ref` takes the domain out from under its
  parent; a domain cannot sit under itself or one of its own sub-domains. A domain is deleted once no
  entity, sub-domain or policy belongs to it;
- `POST .../domains/{id}/entities` moves the entities named into the domain, and
  `DELETE .../domains/{id}/entities/{entity_logicalname}` releases one;
- `GET .../domains/{id}/report`: its entities with the personal attributes each has, the [legal holds](legal-holds.md)
  on them, and the [personal data requests](personal-data-requests.md) that touched them.

Domains (with the domain they sit under) and assignments are recorded in changesets, so they can be
compared and promoted. A deletion is not: another environment keeps its own domain. The people of a domain
belong to one deployment and do not travel either.

In the product: **Administration > Compliance > Data governance > Governance domains**.

## Roles

`GET`/`PUT`/`DELETE /api/v1/admin/governance/domains/{id}/roles` assign people to a domain as **owner**
(accountable), **steward** (does the work), **deputy** (stands in for the steward), **custodian**
(changes the model) or **consumer**. These are role assignments, not new kinds of user, and the only
place that says who looks after a domain. A domain's owner or steward edits its roles and policies and
certifies its entities, and a compliance administrator does so in every domain; anyone holding a role in
the domain reads its roles, policies and exceptions. Everyone else gets 403, or 404 for a policy they
cannot see. A user who still holds governance roles cannot be disabled: the request answers
`409 governance_roles_held` with the roles to reassign first.

## Policies and exceptions

A policy (`/api/v1/admin/governance/policies`) is a statement in Arabic and English, linked to what
enforces it: a write check, a label, attribute security, retention or residency, each naming its
target. A policy with no enforcement is reported as not enforced; there is no second enforcement
engine. Every edit raises the policy's `version`.

`POST .../policies/{id}/exceptions` asks for a time-limited exception with a reason. It goes to the
domain's owners and stewards as an approval request (the requester excluded) and shows as
`requested`, `approved`, `rejected` or `expired`.

Policies are deployment governance records and do not travel in changesets. Every role, policy,
exception and certification change writes a Configuration security event.

## The steward inbox

`GET /api/v1/governance/inbox` is one queue of the work waiting on a steward in their domains: open
duplicates, open quality issues and [requests for access](data-catalog.md), the first due first, then the
active [legal holds](legal-holds.md), each with a link to the screen that owns it. Nothing is edited from the
inbox. An entity's items are listed only when the steward may read every record of it, so the inbox never names
a record they cannot read. In the application it is **Administration > Compliance > Data governance >
Stewards' inbox**.

Owners and stewards see a domain's items. A deputy sees them while every steward of the domain is out of
office, or while it has none. Once a day, items past their due date (two days for a duplicate and for a
request for access, the issue's own date for a quality issue) are escalated to the domain's owners, once
each.

## Governed change at publish

With `PUT /api/v1/admin/governance/domains/{id}/governed-change` switched on, a changeset apply that
changes the domain's entities waits for approval by its owners or stewards, with the lineage impact of
every deleted, retyped or renamed field attached. Approved, it goes on as before. Applies that touch no
governed domain are unchanged.

## Certification

`POST /api/v1/admin/governance/certifications` certifies an entity as the trusted source for its
subject, storing a hash of its definition (its columns and active attributes). Once the definition
changes the certification reads back as `stale`; after each changeset apply, certified entities whose
definition changed are marked stale.

## Coverage, scorecards and evidence

For compliance administrators, read only, each list capped and marked `truncated` when cut:

- `GET /api/v1/admin/governance/coverage`: entities in no domain, domains with no owner, personal
  attributes in domains with no policy, policies with nothing enforcing them, and stewards with overdue
  inbox items.
- `GET /api/v1/admin/governance/domains/{id}/scorecard`: the domain's data quality, open and overdue
  inbox items, exceptions and policy coverage.
- `GET /api/v1/admin/governance/evidence`: roles, policies with their enforcements, exceptions and
  governed-change approvals as one JSON document for an audit.

## Agent tools

`governance.list_overdue` reads overdue exceptions, stale certifications and unowned entities.
`governance.propose_domains` and `governance.draft_policy` are consequential: an agent's call waits for a
person's approval and then runs as that person, through the same functions as the routes above.
