# Develop workspaces

A workspace is a place to change the model away from live: entities, fields, views, rules, roles
and the other configuration a changeset carries. It lives inside the deployment as its own
PostgreSQL schema, so making one is a single call and needs no second server.

## What a workspace holds

- **The metadata, with its rows:** every configuration table a changeset can change, and the model
  store (forms, pages, flows and the other model objects), copied from live when the workspace is
  made.
- **Every entity table:** the same columns and indexes as live, holding the records chosen when the
  workspace is made (see below).
- **Nothing about people:** users, teams, organisations, units, positions and API keys stay shared
  with live, as do sessions, the audit trail and background jobs.

## Using it

| Call | What it does |
|---|---|
| `POST /api/v1/admin/workspaces` | Makes one: `{"name": "Sales rework", "purpose": "...", "data": {...}}` (name 1 to 100 characters). The answer adds `data`: what was copied or generated. |
| `GET /api/v1/admin/workspaces` | Lists the workspaces not discarded, newest first (paged). |
| `GET /api/v1/admin/workspaces/{id}` | Shows one: its status, owner and how many tables it copied. |
| `DELETE /api/v1/admin/workspaces/{id}` | Discards an open workspace and drops its schema. |
| `GET /api/v1/admin/workspaces/{id}/publish` | Previews publishing: the plan against live and any conflicts. Writes nothing. |
| `POST /api/v1/admin/workspaces/{id}/publish` | Publishes it to live: `{}`, or `{"backup_ref": "..."}` on the production profile. |
| `POST /api/v1/admin/workspaces/{id}/refresh` | Brings in what live changed that the workspace has not made its own. |

Every call needs the data-model administration area, except publish, which needs the metadata
rollout privilege, as any changeset apply does. Making, discarding, refreshing and publishing a
workspace are audited as configuration changes.

## Records

`data` chooses the records a workspace starts with:

| `data` | Records |
|---|---|
| `{"mode": "sample", "per_entity": 20}` (the default) | Up to `per_entity` records (1 to 200) generated for every entity from its columns. An email, phone, national id or name field gets a realistic fake. Other text gets the field's name and a number. Numbers, dates and flags come from the row number. A lookup points at a generated record of its target. An entity whose columns cannot all be filled is listed under `skipped`. |
| `{"mode": "masked", "percent": 10}` | `percent` of every entity's live records (1 to 100), chosen by a hash of the id. Every record those point at through a lookup is copied too, until nothing more is added. |
| `{"mode": "none"}` | No records. |

In every mode:

- Reference data is copied whole from live.
- Credential tables (API keys, tokens, sessions) stay empty.
- Every labelled field is masked with a key made for this workspace and never stored, so no live
  personal value reaches it. Personal text is faked. Financial values are shuffled between records.
  Health and secret values are cleared. A required column that cannot take a fake is shuffled.

The storage the records need is estimated from live's tables before anything is copied. Past
`metadata.workspace_data_max_mb` (1,024 MB unset), the workspace is refused with `422`.

## Working inside one

Send any request with the header `X-Attome-Workspace: <workspace id>` and it runs inside that
workspace instead of live: entity, field and view changes, and records written, stay in the
workspace.

- Each open workspace is served by a process of its own (`attome serve --workspace <id>`),
  started by the live server on first use (ready within 30 seconds) and stopped after 15 idle
  minutes. Its database connections look in the workspace's schema first, then live's for the
  shared tables.
- The process listens on 127.0.0.1 only, runs no background jobs and accepts requests only from
  the live server that started it.
- The caller needs the data-model administration area or to own the workspace; anyone else gets
  `403`. An unknown or discarded workspace is `404`, and a header that is not a workspace id is
  `422`.

## Publishing

Making a workspace opens a changeset for it. Every metadata change made inside the workspace records
into that changeset, whatever changeset the request names.

Publishing does this:

1. It checks the live changes made since the workspace was made. A live change to an object the
   workspace also changes is a conflict, and publish is refused with `409 workspace_conflicts`.
   Retiring an entity counts as changing everything on it. The preview lists each conflict: the
   workspace's operation, the object, and the live changeset that changed it.
2. It closes the workspace's changeset.
3. It plans the changeset against live. A blocked plan is refused with `422`.
4. It queues the apply behind the same customer-test, governance and approval gates as any
   changeset apply.
5. It marks the workspace published.

If publish is refused before the close, the workspace is open again. If publish stops after the
close, call it again to resume.

Removals (the contract phase) are returned as `contract_apply_ids`. Apply them with
`POST /api/v1/admin/metadata/changesets/apply` once the rest has applied.

Discarding a workspace also abandons its changeset if it is empty.

## Refresh and expiry

A refresh brings in what live changed since the workspace was made, except what the workspace
changed itself:

- Metadata rows live added are copied in. Rows live changed are copied over, unless an operation
  of the workspace's changeset names them (its own changes and removals stay).
- Entity tables live added are created, empty.
- A column live added is added to the workspace's table once the workspace's metadata has its
  field.

The workspace's process restarts on its next request, so it reads the refreshed metadata.

A workspace nobody uses for `metadata.workspace_idle_days` (30 unset) is discarded by a daily job.
Its owner is told in the app a week before, or at once when the idle time is shorter. A workspace is
discarded only a day or more after that warning, and using it clears the warning.

## Builders and owner review

Two privileges let people build without administering the data model:

- `develop.build`: make workspaces and work in one's own and in those shared with one's team (make a
  workspace with `"team": "<team id>"`, one of your own teams). Inside a workspace a builder changes
  entities, fields and views as the data-model area would, there only.
- `develop.publish`: publish a workspace one owns at once.

A builder's publish of a workspace someone else owns (or any publish without `develop.publish`)
waits for the owner's review: the answer is `202` with the review request, and the workspace is
`in_review`, taking no more changes. When the owner approves the request, the workspace publishes
as the owner, through the same checks. `metadata.workspace_owner_review: false` turns the review
off; a builder then publishes only with `develop.publish`. The metadata rollout privilege (or
system administration) always publishes at once.

## Before publishing: the app checklist

`GET /api/v1/admin/apps/{id}/checklist` reads, for each entity an app names, what it still needs:

| Area | Done when | Required |
|---|---|---|
| data | the entity exists and has fields of its own | yes |
| screens | a form and a list view | yes |
| rules | an active rule | no |
| access | a role holds its read privilege | yes |
| tests | customer tests name it and none failed its last run | yes |
| docs | an Arabic label | yes |

Each item carries the screen that fixes it. The app is `ready` when every entity's required items
are done. Inside a workspace the checklist reads the workspace's model, so it shows the work before
it is published. *Changes in progress* (`/xrm/admin/develop`) shows it for each installed app.

A draft app has no app record until it is installed, so its review screen asks
`GET /api/v1/admin/checklist?entities=a,b` inside the workspace instead: the same items for the
entities its changes touch.

The review screen (`/xrm/admin/develop/review/{workspace}`, linked from *Changes in progress*)
shows on one page the workspace's changes against live grouped by kind (entities,
fields, screens, access, processes, labels), any live changes that conflict, the checklist, and the
publish button. Open checklist items warn but do not stop the publish; conflicts and a blocked plan
do. A builder's publish answers that it waits for the owner's review.

## In the web app

Builders see a workspace picker in the header. It lists the open workspaces, makes a new one
(with sample records) and leaves for live. While a tab works inside a workspace, a coloured band on
every page names it and offers a way back to live. Every request from that tab names the workspace,
except the workspace and sign-in routes, which always run on live. The choice lasts for the tab: a
reload keeps it, and a new tab starts on live.
