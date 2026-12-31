# Agents

How agents are defined, what they may do, and how they are held to it. Decisions: V2-D486, V2-D487.

## Defining an agent

An agent is an `agent` metadata object (`crates/engine/attome-model/src/kinds/agent.rs`), edited like
any other kind: as a draft through `POST /api/v1/admin/model/agent/{id}/commands`, published through
`.../publish`, or in the agent designer (`/xrm/model/agents`).

```json
{ "role": "Support triage",
  "instructions": "Read new cases and propose the queue and priority.",
  "tools": ["record.get", "record.schema", "record.update"],
  "limits": { "daily": { "record_changes": 200, "deletes": 0 } },
  "persona": { "language": "ar" } }
```

To run sessions from the agent itself, give it `"policy": "<ai_agent_policy id>"` (its organisation
ceiling) and `"persona": { "model": "<ai_model id>" }`, publish it, and start one with
`POST /api/v1/model/agents/{agent}/sessions` (`{ "risk_ceiling": "reversible" }`).

Saving checks the tools exist, the limits are within the platform ceilings and each trigger's entity
exists at publish. A definition may also hold `identity.run_as`, `channels`, `triggers`, `knowledge`,
`limits.max_steps`, `limits.max_tool_calls`, `limits.max_tokens` and `persona.temperature`: they are
checked and kept, but nothing reads them yet, so the designer does not offer them.

## Agent principals

An agent can have an identity of its own: an account of kind agent (`principal_kind` 2) with a
person who sponsors it. Administrators with the users area manage them at
`/api/v1/admin/agents`:

- `POST` makes one (`name`, optional `sponsor` (the caller by default; an active person),
  `entity_scope`, `policy_ref`, `persona_ref`); `GET` lists them (`state` filters) and
  `GET .../{id}` shows one.
- `POST .../{id}/pause`, `/suspend`, `/resume` and `/revoke` (body `{"reason": ...}`, optional)
  move it: pause from active; suspend from active or paused; resume back to active; revoke from
  any state, finally, ending its keys, sessions and account. `PUT .../{id}/sponsor` names another
  sponsor. Each takes `If-Match: "<row_version>"` and moves the agent's auth epoch.
- `POST .../{id}/keys` issues an API key for an active agent; its secret is in that answer only.
  `DELETE .../{id}/keys/{key_id}` ends one.

*Agent identities* in the web app (`/xrm/ai/principals`) does the same: make an agent, see its state and
the reason, move it, change its sponsor, and issue a key whose secret shows once, until the dialog
closes.

An agent account never signs in interactively (no password, federated, refresh, reset or MFA
step accepts it) and is never granted `system.admin`, directly or through a role.

## Digital workers

A digital worker is an agent principal that works service queues. Give it a profile with
`PUT /api/v1/admin/ai/digital-workers/{agent_id}` (`agent_definition_ref`: an agent definition
whose `principal_ref` is this agent; `supervisor_ref`: the person its items escalate to;
optional `working_days` (ISO weekdays), `start_minute`, `end_minute` and `time_zone`), then add
its account to queues as a member with per-channel capacity, as for a person
(`GET /api/v1/admin/ai/digital-workers` lists them). The queue router offers it items while it is
on duty, instead of by presence. Every minute it accepts its offers (at most five a run) and runs
one turn of its definition on each item's record, as itself within its sponsor's grants. An item
it does not finish is assigned to its supervisor, recorded on the item, and the supervisor is
told in the app.

## What an agent may do

Effective authority is a conjunction, and nothing in a definition widens it: the person's own
privileges, the session's ceiling and allow-list, the organisation's agent policy, and the agent's
own tools. A session started with `agent` (`POST /api/v1/agents/{id}/sessions`) takes the published
agent's tools as one more allow-list and its `limits.daily` as per-day caps.

- **Writes need a person, unless an administrator says otherwise.** With no autonomy level set,
  every write action stops at confirmation for an agent and consequential ones need a second
  person's approval.
- **Autonomy levels (AH8, V2-D693).** Per agent and per action, an administrator sets how much the
  agent may do alone: `suggest` (a person does it), `ask_first`, `act_on_review` (it is staged
  with the session's other staged actions until the person applies or discards them, V2-D702),
  `act_with_undo` (it waits in an undo window, then runs), `act_and_report` (it runs and tells the
  person) or `automatic`.
  `GET /api/v1/admin/ai/agents/{agent}/autonomy` lists every action with its level;
  `PUT .../autonomy/{action_id}` (`{ "level": "act_with_undo", "undo_seconds": 300,
  "daily_limit": 50 }`, with optional `money_cap_minor` and `currency`, `owned_records_only`,
  `hours_start`/`hours_end`/`time_zone`) sets one and `DELETE` returns it to the built-in rule
  (screen: the tab *On its own* of the agent's form). Going over a limit asks first. Untrusted text the agent
  read (an inbound email, a document) always lowers the level by one, and `memory.remember` takes no
  level at all.
- **Review a batch.** At `act_on_review` a call answers `awaiting_review`: nothing ran, and the
  agent cannot build on the result. The person applies the staged actions with
  `POST /api/v1/ai/deferred-actions/apply` (`{ "agent_session_id": "…" }` for the whole session, or
  `{ "ids": [...] }`, optionally `"undo_window_seconds"`) or drops them with `.../discard` (screen:
  the review section of *Actions waiting*, `/xrm/ai/pending-actions`). Applied actions run in the order they were staged,
  each re-checked like an approved one; each ends with its own result.
- **Trial before going live (AH6).** A definition in status `testing` starts sessions on its real
  triggers, but every write or outside call it is allowed to make is recorded in
  `ai_trial_decision` instead of run (the agent is told it was recorded); reads run for real, and
  the public web chat refuses a testing agent. Hourly, each decision older than a day is compared
  with what a person did to the same record in that day (`same`, `different` or `none`, from the
  audit trail). `GET /api/v1/admin/ai/agents/{agent}/trial-report` shows the agreement, per action
  and with the steps a person did differently; `POST .../go-live` (`{ "row_version": 3,
  "min_agreement": 0.9 }`) sets the definition `active`, refused below the threshold or with fewer
  than 30 compared steps (screen: the tab *Trial* of the agent's form).
- **Earned autonomy (AH8-T9).** When an action's trial agreement over the last 28 days reaches 98%
  over at least 200 compared steps, the hourly job proposes raising its level by one step; a
  consequential action is never proposed past `act_on_review`. An administrator accepts or rejects
  it (`GET .../autonomy/proposals`, `POST /api/v1/admin/ai/autonomy/proposals/{id}/accept|reject`;
  screen: the tab *On its own*). A proposal expires after 14 days, and one whose level changed since is
  refused.
- **Daily summary (AH8-T8).** Once a day each person gets one in-app note counting what their
  agents ran on their own at `automatic`; `act_and_report` steps were reported as they ran.
- **The undo window.** Any write can be held before it runs, including one that cannot be undone
  afterwards (an email, a payment, a call to another system): an agent at `act_with_undo`, an agent
  that passes `_undo_window_seconds` in a tool call, or a person through
  `POST /api/v1/actions/{id}/invoke` with `undo_window_seconds`. The call answers `scheduled` with
  `run_at`; the person cancels it until then with `POST /api/v1/ai/deferred-actions/{id}/cancel`
  (screen: `/xrm/ai/pending-actions`). Just before it runs it is checked again like an approved action,
  and an agent's is put through the gate with today's level, so a level lowered during the window
  asks for approval instead.
- **Per-write approval (off by default).** `POST /api/v1/admin/ai/write-policies`
  (`{ "action_id": "record.update", "entity": "invoice" }`) makes that agent write wait for a second
  person after it is confirmed; `DELETE .../{id}` turns it off. Adding `"field": "total", "above":
  1000` limits it to writes that set that field above the amount: a customer's order of 500 runs once
  they confirm it, one of 5000 waits for staff, and the customer is told so. A value that is not a
  number waits too. On WhatsApp and SMS the customer is messaged again once staff approve or decline
  it (on WhatsApp only within 24 hours of their last message).
- **Daily limits** count an agent's steps by class (record changes, deletes, messages, outside
  calls) across all its sessions; at the cap the step is refused.
  `GET /api/v1/admin/ai/agents/{agent}/usage` shows today's use.
- **Switches.** `PUT /api/v1/admin/ai/switches/{kind}/{key}` turns an agent, model, provider, tool or
  channel off at once (screen: `/xrm/ai/switches`, which offers agents and tools: nothing checks a switch
  of a model, provider or channel yet). Turning it back on takes a different administrator.

## Tools agents get

- Records: `record.get`, `search.records`, `query.execute`, `record.schema` (an entity's typed input),
  `record.validate` (a dry run of a create), `record.create|update|delete|restore`, `record.deleted`
  (the deleted records you may see, to restore), `record.assign`,
  `record.transitions` and `record.transition` (move a stage or status through the state model; a
  move that needs approval goes to its pending state and asks for it).
- Searching: `search.records` is the one search tool a model is offered. It finds records by their own
  text, their files, and the notes, emails, calls and tasks about them (`docs/search-builder.md`), and
  returns the passages that matched, each with where it is from. Published knowledge articles that
  speak of the question come beside them, in `articles`, where the session may read articles at all.
  Everything is checked against what the person may open, and for an outside agent also against the
  entities it is limited to. `note` says when the results are only close to what was asked, or when
  the question needs a count (`query.execute`).
- Many records: `record.bulk.preview` (count, a sample of what changes, problems), then
  `record.bulk.update|delete` (up to 500, run by the bulk engine, approved by a second person) and
  `record.bulk.status` (each record's result). A replayed call never applies twice.
- Every record a filter selects: `record.mass.estimate` (how many the agent may change, how long,
  whether a person must confirm), then `record.mass.start` (update, delete or restore; undoable).
  Above `limits.heavy_op.agent_confirm_rows` (100) the start refuses and the agent calls
  `record.mass.start_confirmed` with the estimate as `confirm_rows`; a person confirms that, no
  autonomy level lifts it, and it refuses to run if the filter now selects more than was confirmed.
- Sign-in setup, for administrators only:
  - `identity.propose_oidc_provider` reads a provider's discovery document from its issuer
    URL (public addresses only, 5 seconds). It drafts the provider settings: the preset,
    scopes, claim names and the groups claim to map, with warnings.
  - The draft never holds a secret and is never saved. A person adds the provider from it.
- Upgrade conflicts: `metadata.propose_conflict_resolution` proposes, for an administrator who
  asks, how to resolve a conflict an upgrade recorded (keep this system's value, take the
  platform's, or combine them), with its reasoning. It sees only the setting's three values and
  what the setting means, and never resolves anything; the administrator decides.
- Questions: `query.plan` turns a question into a checked query (entity, filters, order, limit) and
  returns the issues to fix, or a description for the person and the `query.execute` arguments that
  run it. The model never writes SQL. `query.run` runs a query in the text form (`SELECT … FROM …
  WHERE … GROUP BY … ORDER BY … LIMIT n`) as the caller and returns at most 50 rows, or the groups;
  a query estimated over 5,000 rows returns its plan instead, to be narrowed.
- Dashboards (P7-T10): `dashboard.explain_number` explains a widget's number in words from its
  explanation, read as the caller: what is measured, over which records, each filter and where it
  comes from, the grouping and when it was computed. It changes nothing.
- Metrics (P9-T13): `metric.draft_definition` turns a sentence into a metric builder spec, checked
  against the deployment's entities, and saves nothing; `metric.draft_commentary` drafts a period's
  commentary from the metric's stored values and returns the `record.create` call that would save
  it as a comment, so the save goes through the ordinary guarded write. Neither can certify, set a
  target or name a steward.
- Browser automation (M16-T3): `rpa.draft_steps` drafts the step list of an `integration.rpa` flow
  step from a description and the allowed hosts. Credentials are written as `{{secret:<name>}}`
  placeholders; the draft is checked like a saved step (kinds, fields, placeholders, every `goto` on
  an allowed host) and returned with any problem. It saves nothing; the flow editor shows it for
  review.
- Views (A13-T5): `view.plan` turns a sentence ("deals closing this month over 50k") into a
  personal view to save: its name, columns and filters, which may use `@me`, `@my_team`, `@my_unit`,
  `@today`, `@this_month`, `@last_n_days(n)` or `@next_n_days(n)`. It saves nothing. It returns the description and the
  `POST /api/v1/views` body, which is sent only after the person agrees.
- Narrower searches (A25-T7): `search.knowledge` finds passages of articles only,
  `search.parse_filter` turns words into a checked filter over one entity, and `search.answer_records`
  answers from the records found, citing only records the person may read. They run for whoever calls
  them by name, and the tool list leaves them out for a caller who has `search.records`.
- Timeline (B1-T3): `timeline.summarize` and `timeline.ask` read a record's timeline as the person
  (an MCP agent sees the record's own entries only) and cite the entries they used.
- Catching up (L7-T8): `changes.since` returns the records created, updated and deleted in an
  entity's list since a delta token (`docs/delta-tokens.md`), up to 500 per call.
- Data catalogue (L4-T7): `catalog.search`, `catalog.describe_asset` and `catalog.ask` read the
  catalogue as the person; `catalog.draft_descriptions` proposes descriptions that stay drafts until
  a builder approves them, and waits for a person's confirmation.
- Configuration and help: `builder.explain` (AD6-T1) explains how something is configured from the
  catalogue and the lineage, citing the flows, rules and entities involved; `help.answer` (B14-T2)
  answers how-to questions from the built-in documentation and the configuration, citing both.
- Custom actions (AE1-T1): a builder publishes a `custom_action` metadata object (descriptions in
  English and Arabic, an input schema, a risk tier, a retry class, required privileges and the flow
  it runs). It then appears as the tool `custom.<name>` beside the built-in actions, under the same
  gate, confirmations and approvals; a consequential one needs approval when an agent proposes it.
  Running it starts the flow as the person, with the arguments as the flow's context.
  MCP clients see it in `tools/list` with its schema and description, and a flow runs it with the
  `custom_action` node (`config.action`, the wired `args`), once per run, through the same gate; a
  custom action that needs a person's confirmation or approval fails the node instead of waiting.
  Each is also a route, `POST /api/v1/actions/{name}`, with its arguments checked against the schema
  and an `Idempotency-Key` required when it is consequential, and it is listed in the deployment's
  OpenAPI document.
- Risk tiers on every surface (AE1-T4): a read runs; a reversible write runs and offers its undo; a
  consequential action needs the person's confirmation when a person invokes it, and approval when
  an agent proposes it (chat, MCP or a scheduled agent), unless an administrator's autonomy level for
  that agent allows more. A person confirms by calling again with `"confirm": true` in the body
  (`/api/v1/actions/{id}/invoke`, `/api/v1/{entity}/{id}/actions/{name}`, a macro's `/run`) or with
  the header `X-Confirm: true` (`/api/v1/actions/{name}`); until then the answer is
  `confirmation_required`. Accepting a suggestion and confirming meeting notes are confirmations
  themselves. A flow or job acting as a user is not asked: its author decided when it was published.
- Action buttons (AE1-T5): the menu at the end of a record's header lists the custom actions
  whose input schema requires exactly `entity` and `record_id`; a list with chosen records offers
  those requiring exactly `entity` and `record_ids`, and sends the whole choice in one call. An
  `enum` or `const` on the schema's `entity` limits which entities show the action. A consequential
  action asks the person to confirm first; one that goes to approval says so.
- Macros (G6-T2): a `macro` metadata object lists actions (such as `record.update` and
  `record.transition`) to run on records of one entity, with `{{entity}}` and `{{record_id}}` filled
  in per record. Preview it with `POST /api/v1/macros/{name}/preview`, run it on up to 200 records
  with `POST /api/v1/macros/{name}/run`; each step is held for the macro's undo window (10 minutes by
  default) and can be cancelled like any deferred action.
- Branding (B13-T11): `brand.draft_from_document` reads a theme's brand guidelines PDF and saves the
  colours, fonts and density it finds as a new draft theme; it never publishes, and only an
  administrator may run it.
- AI attributes: an attribute whose options carry `"ai": { "prompt": "Summarise {{description}}..." }`
  is filled by `record.ai_field` as a suggestion a person accepts or rejects.
- Communication: `email.draft` files a draft for a person to send; `email.send` sends now, or after
  an undo window. It is consequential: an agent's send needs approval unless its level allows more. `text.translate`
  translates text keeping names, numbers and the deployment's terms (`inference.translation.glossary`).
- Building: `model.<kind>.describe|list|edit` for every metadata kind, found over MCP with
  `tools.search`; edits are drafts a person confirms. `model.entity.create` and
  `model.attribute.create` make an entity or a field (its table or column) through the admin API's
  own create path; they are consequential, so a person confirms each. Called in a Develop workspace
  (`X-Attome-Workspace`), they land in the workspace and its changeset, not in live.
  `model.draft` drafts a data model from a description or a spreadsheet's CSV text (entities, typed
  fields, relationships, Arabic and English labels, up to 20 sample rows; a spreadsheet's cells never
  reach the model, only its headers) and returns the build-tool calls that would make it. Its
  `plan` searches the entity library first: a drafted entity reuses one of the same name, extends
  `party` (a person) or a base already holding most of its fields, or waits on a question when its
  English name or Arabic label is near an existing one; a near-duplicate field is asked about too.
  `model.form.draft` lays out an entity's form from a description (tabs, sections, related lists,
  visibility rules to propose) and returns the `model.form.edit` call that saves it as a draft.
  `extension.hook.draft` writes a record hook extension and its unit tests from a description
  (AD9-T1): the Rust project `attome new extension --kind hook` makes, with a manifest asking only for
  the attributes the code reads and writes, and refused when the code reaches files, the network,
  processes or `unsafe`. Nothing is built or saved on the server: `attome dev` in the person's
  Develop workspace runs the tests, the dependency check and the build, and uploads a draft version.
  `model.import_config` maps a source CRM's model (as the migration connector describes it) into a
  draft planned against the existing entities, reports what cannot be moved, and names the Attome
  equivalent (a flow, a rule or an extension) of each automation; nothing is migrated.
  `model.flow.draft` drafts a flow with at least two test cases (the happy path and an edge case),
  runs each through the flow simulation, and returns the results and the requests that save it.
  `model.app.plan` plans a whole app: its entities (through `model.draft`), the processes to
  automate and its roles, written out first; called again with `confirmed: true` it returns the
  ordered building steps (entities, each new entity's starting set and form, then the flows).
  `model.review` checks a draft against the existing model and returns findings. Both save nothing.
  `model.from_files` drafts a model from several sheets (CSV text each): one entity per sheet,
  types from the cells (Hijri dates, amounts with a currency such as `SAR` or `ر.س` become
  `currency`), each sheet's key (a column filled and distinct in every row), and a lookup
  (`<target>_ref`) wherever nine in ten of a column's values are another sheet's keys. Only names
  reach the model, for Arabic labels. It returns the build-tool calls and, per sheet, the
  `POST /api/v1/{entity}/imports` options (columns to attributes, lookups matched on the target's
  key, a dry run first) in load order, targets before the sheets that look them up. A lookup's
  `model.attribute.create` call names its target as `lookup_entity` (a logical name or id).
  `model.score` scores a built entity from 100 with evidence: slow statements filtering on an
  attribute without an index, attributes filled in under 5% of profiled rows, repeated values in an
  identifier (code, number, email, phone), text holding a handful of values, attributes on no form
  or view. Each issue carries a draft fix (the route and body to send in a Develop workspace:
  make it filterable, a match rule, the option-set preview, a form draft); it applies none.
  Once an entity's fields are in, `POST /api/v1/admin/entities/{entity_id}/scaffold` gives it its
  starting set: a draft main form, a kanban view over its status choice, the import template's
  columns and its digest entry.
- Outages: `system.status` lists the services (object storage, email, the job queues) and which are
  down. A call refused because one is down names it under `degraded` with `retryable`: `true` for a
  short outage, `false` once it has lasted five minutes, so the agent stops and tells the person.
- Follow-ups: `followup.remind_owner` (an in-app reminder to the owner of a stalled record, marking
  the follow-up item reminded) and `followup.send_message` (the drafted message by email or as an
  internal message, marking the item sent; consequential, so a person approves an agent's call).
  Both act only on the caller's own open items and under the rule's `daily_cap`, counted per rule
  since midnight UTC.
- Competitors: `sales.competitors.on_deal` (the competitors on a deal with their battle card),
  `sales.battlecard.get` (a competitor's card and its knowledge article),
  `sales.winloss.draft_review` (a deal's win-loss review drafted from the deal and its notes, emails
  and call findings) and `sales.battlecard.draft_update` (a card update drafted from the last 20 loss
  reviews). All read as the person; the drafts are never saved or published.
- Billing: `billing.find_invoices` (invoices the person may read, by account, status, payment status
  or number), `billing.account_balance` (what an account owes per currency), `billing.explain_tax`
  (a line's VAT facts and the tax engine's decision, in Arabic and English) and the draft-only
  `billing.draft_invoice` and `billing.draft_credit_note`, which an agent's call files only after a
  person confirms. Issuing, cancelling, issuing a credit note and writing off stay with people.
- Subscriptions (reads only): `billing.subscription.read` (a subscription as of a date, each line's
  quantity and price that day), `billing.usage.read` (metered usage per line and metric between two
  dates), `billing.amendment.draft` (what an amendment would do, with its proration) and
  `billing.renewal.draft` (the next term's dates and lines). The drafts change nothing: amending,
  cancelling, renewing and changing a price stay with people.
- Deliverability (reads only, marketing): `deliverability.explain` compares a date range of the daily
  deliverability rollup with the range before it and lists the biggest changes in delivery, bounce,
  open and complaint rates by mailbox provider and send; `deliverability.propose_segment` drafts a
  segment of people engaged recently and not sunset, saving nothing. Neither lifts a suppression or
  changes DNS or the policy.
- Segments (reads only, marketing): `segment.explain_change` explains why a marketing list's size
  changed between two dates, with the people who entered and left grouped by reason (a refresh, a
  manual change, an import, a form or a flow); counts only, for a list the caller may read.
  `segment.lookalike` suggests conditions for a look-alike segment: choice values clearly more common
  among the list's members (those the caller may read) than among all records, saving nothing.
  `segment.draft` (administrators) drafts a segment's query over contacts, leads or accounts from a
  description, checks it as a stored-query publish would (one table, returning ids), and returns it
  with the planner's estimate and the two calls that save it; nothing is saved.
- Journeys (marketing): `journey.draft` drafts a journey's steps from a description and returns the
  graph, a diff against the current draft, any problems (one trigger, known steps, only waits,
  branches and registered marketing steps, never a record write or an outside call) and the
  workflow call that saves it as a draft; nothing is saved and nothing publishes.
  `journey.explain_person` says where one person went, where and why they were blocked and how
  each run ended (a person the caller may not read is not found); `journey.suggest` names the step
  most people leave at and the most common block reasons. There is no agent action to publish a
  journey or enrol anyone.
- Nurture (marketing, only where a programme has `agent_suggestions_enabled`): `nurture.suggest_content`
  names up to three pieces of content people with the same interest most often saw before a hand-off,
  `nurture.draft_summary` writes a hand-off's summary in the person's language (saving nothing), and
  `nurture.find_stalls` names tracks waiting more than twice the programme's median. No tool creates,
  accepts or returns a hand-off.
- Calls (call analysis): `callintel.search_calls` finds calls where a tracker was heard, `callintel.deal_highlights`
  lists a deal's questions, objections, next steps and competitor and price mentions, each with a link to its
  moment, and `callintel.coaching_brief` gives one person's talk patterns and scorecards, only to that person
  or their manager.
- Revenue (ledger): `revrec.explain_period` explains why an amount of revenue falls in a period (the
  line, its obligation's pattern and dates, the standalone selling price method and version, and the
  product's revenue rule); `revrec.propose_revenue_rule` drafts a rule for a product and
  `revrec.draft_disclosure` a period's revenue note from its figures, saving nothing. No tool closes a
  month, changes a contract or creates a rule.
- Commerce (sales): `commerce.product_answer` finds orderable products by name or SKU, read with the
  caller's own access; `commerce.order_track` tells a shopper an order's status only when the phone or
  email they give is the order's contact's (the caller also needs `order.read`; a mismatch answers like
  an unknown number); `commerce.draft_product_description` drafts an Arabic and an English description
  for a person to review, saving nothing. No tool changes a price, an offer, a refund or an order.
- Org charts (sales; no manager is set): `sales.orgchart.read` reads an account's chart,
  `sales.committee.read` a deal's buying committee (influence and attitude only through the Deal
  Attitude profile) and `sales.coverage.gaps` just its gaps; `sales.orgchart.propose` queues
  proposals for an account's unplaced people, from their titles and departments, written as open
  drafts a person accepts or rejects (confirmed first).
- Dialer (sales; nothing dials): `sales.call_list.build` creates a draft call list from a description
  (and a saved view) for a person to fill and activate; `sales.call_list.order` reorders a list's
  waiting members by points score or deal risk, saying which data is missing rather than guessing;
  both are confirmed first. `sales.call.draft_notes` drafts notes for a call attempt from its
  recording's transcript (summary and next steps, extracted locally) and saves nothing.
- Service levels (administrators): `ops.slo_health` lists each SLO class with its status and the share
  of its 30-day error budget left, from the server's own metrics store.
- Status page (with the ops module): `ops.status` reads each component's state, open incidents and
  maintenance as the caller may see them; `ops.draft_incident_update` (`ops.read`) suggests the next
  update of an open incident in English and Arabic. Neither publishes: a person with
  `ops.incident.publish` does, through the incidents route.
- Database cluster (with the ops module): `ops.cluster_status` (`ops.read`) reads the members, lag,
  synchronous standby and last failover; `ops.propose_switchover` (`ops.cluster.switchover`) only
  creates the switchover approval request. A second person in the Operations role approves it, never
  an agent, and only then does the server ask Patroni to move the leader.
- Recovery drills (with the ops module, `ops.read`, reads only): `ops.drill_freshness` says whether each
  drill kind is fresh, stale, failed or never run, with the checks the last run failed;
  `ops.drill_evidence` reads one drill's numbers and check results; `ops.chaos_results` reads the
  latest chaos drills with the fault each injected and whether it passed. No tool uploads or changes
  evidence, and none asks for or starts a chaos run.
- File imports (the caller's own imports, or any for an administrator): `import.propose_mapping` proposes
  each column's field, transform and confidence from five sample values per column (none for a column
  named after a sensitive field) and never names a field the entity lacks; `import.status` and
  `import.error_rows` (row numbers and errors, no cell values) read; `import.start` (consequential)
  applies a validated import, within the agent session's daily write limit.
- Upgrades (with the ops module, `ops.read`, read only): `ops.upgrade_status` reads the latest upgrade, its
  check report and how it ended; starting or rolling back an upgrade stays with people.
- Recovery (with the ops module, `ops.read`, read only): `ops.recovery_readiness` reads the recovery targets and
  whether a fresh drill proved each; `ops.live_rpo` reads the live recovery point per source. No tool declares a
  disaster or asks for or approves a recovery.
- Secrets (administrators, reads only): `secrets.list` names every configured secret with the
  features that use it, whether it is set and how many days its active key has been in use. It never
  returns a value or a key id, and there is no tool that writes or rotates a secret.
- Tables (administrators, reads only): `table.health` reads an entity table's size, dead rows,
  unused indexes and unindexed lookups; `table.index_proposals` lists the indexes slow statements
  suggest; `table.change_plan` previews how structure changes would run, with estimates. None
  applies anything: an agent proposes, and a builder makes the change.

## Delegating to a specialist

An agent object may declare a typed contract other agents hand it work through:

```json
"handoff": {
  "input":  { "type": "object", "required": ["account_id"], "properties": { "account_id": { "type": "string" } } },
  "output": { "type": "object", "required": ["risk"], "properties": { "risk": { "enum": ["low", "medium", "high"] } } }
}
```

A supervisor calls `agent.delegate` with the specialist's id and an input that matches. The
specialist runs in a child session of the supervisor's (one run tree: `parent_session_ref`), with
only its read tools and at most ten steps, and its answer comes back as a JSON object checked against
the output contract. Specialists never write and never delegate again; the supervisor composes the
answers and proposes any change through its own gate.

## Running

- From a trusted partner: `GET /api/v1/a2a/agents` lists the agents with a handoff contract;
  `POST /api/v1/a2a/agents/{agent}/tasks` with `{ "input": ... }` runs one read-only task.

- Over MCP: `initialize` with `"params": { "agent": "<agent object id>" }` runs the connection as
  that agent (its tools and daily limits, under the connecting person's own privileges).

- In chat: `POST /api/v1/ai/conversations/{id}/messages`. Start the conversation with
  `"mode": "develop"` to build (metadata drafts only) or `"run"` to act on records.
- In the background: `POST /api/v1/ai/conversations/{id}/runs` returns at once; follow
  `GET /api/v1/ai/conversations/{id}/stream`.
- What a session did: `GET /api/v1/admin/agents/sessions/{id}/trace` (*Live sessions* in the web app).

## Follow-up agent

Finds records that went quiet and follows them up for their owner. Nothing happens until an
administrator adds a rule (an `ai_followup_rule` record, under AI in the admin area); there is
none by default.

- **What a rule finds** (`reason`, on the rule's `target_entity`, after `idle_days`):
  `stalled_deal` is an open record (a `stage` other than `closed_won`/`closed_lost`, or
  `is_closed` false) untouched for `idle_days` (its `last_activity_at`, else its last change);
  `overdue_task` is an open record past its `due_at` or `due_date`; `unanswered_customer` is a
  conversation whose newest message is inbound, older than `idle_days`, with no reply after it.
  Each record is recorded at most once a week (`ai_followup_item`).
- **When:** every hour. `POST /api/v1/admin/ai/follow-up-rules/{id}/run` runs one rule now.
- **What it does** (`mode`): `remind_owner` sends the owner an in-app reminder.
  `draft_message` has the `followup_agent` draft a message, filed as an email draft on the record,
  and reminds the owner. `send_message` has it draft the message and send it with
  `followup.send_message`, which always waits for a person's approval; there is no auto-send.
  The agent ships as a draft: until an administrator activates `followup_agent`, both modes only
  remind the owner. The agent acts as the record's owner and its drafts and reminders wait for
  the owner's confirmation in that conversation.
- **Daily cap:** `daily_cap` limits the items of a rule reminded or sent per day (UTC); past it the
  rest wait for the next run.
- **Switched off:** while AI chat is switched off (`/xrm/ai/switches`), nothing runs and items stay open.
- **Owners** see their open follow-ups at `/xrm/ai/follow-ups` (`GET /api/v1/ai/follow-ups`) and dismiss
  them (`POST /api/v1/ai/follow-ups/{id}/dismiss`, `If-Match`).

## Hand-offs between agents and people

A ticket can move between an agent and people with a reason attached, so neither side starts cold.

- **The ledger.** Each hand-off (`service_handoff`) records who handed the ticket (an agent or a
  person) to whom (a person, a queue or an agent), a summary, the reasoning and its status:
  `pending`, `accepted`, `returned` or `cancelled`. A ticket has at most one hand-off waiting. Every
  step is written to the ticket's timeline with the summary, reasoning or note.
- **An agent hands off** with `handoff.to_person` (`ticket_id`, `to_kind`, `to_ref`, `summary`,
  `reasoning`). The reasoning is required, and the ticket and the person or queue must be ones the
  agent's owner can see. To a person the ticket is assigned to them at once; to a queue it moves there
  unassigned for the queue to hand out. Web chat keeps `bot.handoff`, which opens a work request.
- **A person hands off** from the ticket (`POST /api/v1/service/tickets/{id}/handoff`) the same way.
- **Accepting.** Only the person it was handed to, or an active member of the queue, accepts it
  (`POST /api/v1/service/handoffs/{id}/accept`, `If-Match`); the ticket is then theirs. My hand-offs
  (`/service/handoffs`, `GET /api/v1/service/handoffs`) lists what waits for me and my queues; the
  ticket's card shows its newest hand-off.
- **Handing back.** The ticket's assignee hands an agent's hand-off back with a note
  (`POST /api/v1/service/handoffs/{id}/return`, `If-Match`). If the agent's session is still live, the
  note becomes its next turn. Otherwise a new session of the same agent starts for the person who handed
  it back, and its first turn carries the ticket, the original summary and reasoning, and the note. A
  revoked or paused session is never resumed.
- **What it does not do.** Queues, membership and claiming stay with the queue engine (V7, G4), and live
  routing stays with J10; hand-offs only add the hand-off, the hand-back and their record. Each agent
  hand-off counts in the agent's hand-off rate (Agent performance).

## Bots on web chat, WhatsApp and SMS

One bot runtime (`attome_ai::bot`, N18-T1) answers on every conversation channel. A bot is an
agent definition: the web-chat widget's is `webchat.agent_definition_id`; a WhatsApp or SMS
system's is its config's `bot` object:

```json
{ "bot": { "agent_definition_id": "<agent definition id>", "session_token_cap": 20000 } }
```

(`"enabled": false` turns it off). Every channel gets the same session: the definition's policy
with an explicit knowledge scope, knowledge search, `bot.handoff` and the customer actions below,
`Reversible` at most, and the lower of the policy's and the channel's token limit. A definition still in testing never
answers the public.

- **Web chat** works as before (`webchat.enabled`); the widget's session now starts through the
  same runtime.
- **WhatsApp and SMS.** With a bot, a message from a known person (a contact, lead or account
  matched by number) is answered by a `bot_reply` job, in that person's own session (one per
  system and record), and the answer is sent on the channel and written on their timeline. A
  reply is cut to what the channel carries (4,096 characters on WhatsApp, 670 on SMS). WhatsApp
  sends free-form text only within 24 hours of the person's last message, through the system's
  `phone_number_id` and its `access_token` secret.
- **Hand-off.** A person asking for a person (in English or Arabic) is handed off before any
  model call; otherwise the turn decides (step limit, refusal, nothing found). The conversation
  is routed to the system's `queue_id` as it is without a bot, the person is told in English and
  Arabic, and the bot stays silent on that thread. When the assistant cannot answer (switched
  off, no model, a fault) the message is routed to people as well.
- A stop word is never sent to the bot; a number no record holds is not answered by it.

### What a bot may do for a customer

A bot answers from its knowledge until an administrator lets it do more. The setting belongs to the
agent definition and is changed while the server runs; it applies to the next message, in open chats
too. Set it on the agent's tab **For customers**, or through the API:

```http
PUT /api/v1/admin/ai/agents/{id}/customer-access
{
  "webportal_id": "<a web portal with accounts>",
  "visitor_level": "read",
  "signed_in_level": "full",
  "blocked_entities": ["contract"],
  "blocked_actions": ["customer.record.delete"],
  "channel_sign_in": true,
  "signed_in_idle_minutes": 30
}
```

| Level | The bot may |
|---|---|
| `knowledge` (default) | answer from its knowledge scope only |
| `read` | also read the records the person's portal role can read (`customer.record.types`, `.list`, `.get`, and `.lookup` where a grant names lookup fields); a signed-in customer's open invoices, subscriptions, saved payment methods, orders and their tracking, the shop and cart; and list the services their role was given |
| `full` | also create, change and remove records as that role allows (`customer.record.create`, `.update`, `.delete`; a visitor changes or removes only what the same chat created); for a signed-in customer pay an invoice by link, change or cancel a subscription, remove a saved payment method, change the cart, check out and review a product; and start the services their role was given |

- **A signed-in customer.** The bot has exactly that customer's portal role: the same rows, the same
  fields, and changes recorded under the customer's name. Nothing the bot is told can widen it, and a
  level or a blocked entity or action only narrows it. The agent policy's allowed actions do not
  decide about these six; this setting alone does. Signing out, disabling the account or changing
  its role applies to the next message. A chat's sign-in also ends after `signed_in_idle_minutes`
  without a message from the customer (30 by default, 5 to 1440); they are then a visitor until they
  sign in again.
- **A visitor.** A person who is not signed in gets the portal's *visitor role*: create a role with
  `"is_visitor": true` (one per portal; on the portal screen, *For visitors who are not signed in*)
  and grant it entities as usual. Its row conditions must be
  fixed values, such as "published is true", and it can read and create, never change or remove.
  To let a visitor find one record they know, such as an order by its number and the phone it was
  placed with, give the grant `"lookup_fields": ["order_number", "phone"]` (2 to 4 fields, none
  sensitive or a file, and at least one readable field to answer with). `customer.record.lookup`
  then answers the one record whose fields all match, within the grant's conditions, or not found;
  a grant may allow the lookup without `can_read`, so nothing can be listed. Failed lookups are
  limited to 10 an hour per chat and 5 an hour per value of the first field. At the `full`
  level a visitor may also change or remove a record, but only one the same chat created, and still
  only within the grant's conditions and writable fields; anything else is refused. Every chat is
  held to 10 changes a minute and 50 a day, and all visitors together to 30 changes a minute per
  portal, so opening more chats does not multiply what visitors can write. A
  portal with no visitor role, or one open only to listed addresses, gives visitors nothing. An
  account can never hold this role.
- **Signing a chat in.** A signed-in portal page asks `POST /{keyword}/api/v1/assistant/code` for a
  code (single use, two minutes) and the chat sends it as `customer_code` with its next message. With
  the embedded widget, call `AttomeWebchat.signIn(code)`, or give it a function that fetches one. A
  chat that belongs to one customer is never handed to another (409); start a new one.
- **Confirmation.** Before a change the chat shows what will be saved and waits for a plain yes or no,
  in English or Arabic; in web chat and on WhatsApp the question carries Yes and No buttons. Any other message drops
  the change, and so does waiting more than ten minutes. A yes counts only while the sign-in the
  change was proposed under lasts: after an idle sign-out or a portal sign-out it is refused, and
  signing out of the chat drops whatever was waiting. To let one action run without asking, set
  its autonomy level for the agent.
- **What else a customer can do (N18-T4).** The bot does what the customer can do on the portal
  with the same code the portal's routes run (`attome_portal::customer_tasks`):
  `customer.invoice.open` and `.pay`, `customer.subscription.list`, `.change_quantity` and `.cancel`,
  `customer.payment_method.list` and `.remove`, `customer.order.list` and `.track`, and
  `customer.shop.catalogue`, `.cart`, `.set_cart_line`, `.checkout` and `.review`. The account is
  always the signed-in customer's own; an argument names an invoice, order or product, never a
  person, and another customer's item answers as if it did not exist. Each is off while its module
  or portal setting is off. A payment is a payment link the customer opens: the chat never takes a
  card detail. A visitor has no account, so none of these. Which portal routes have no bot action,
  and why (sign-in and passwords, sessions, profile and consents, privacy requests, a partner's back
  office, guest checkout, files, public pages), is listed in
  `attome_ai::actions::customer_tasks::PORTAL_PARITY`; a test fails when a new portal route is in
  neither list.
- **Services a role may start.** An administrator gives a portal role published flows and custom
  actions one by one; none by default:

  ```http
  PUT    /api/v1/admin/webportals/{id}/roles/{role_id}/flows/flow/book_visit
  PUT    /api/v1/admin/webportals/{id}/roles/{role_id}/flows/custom_action/custom.request_quote
  DELETE /api/v1/admin/webportals/{id}/roles/{role_id}/flows/flow/book_visit
  GET    /api/v1/admin/webportals/{id}/roles/{role_id}/flows
  ```

  `customer.flow.list` shows the person what their role was given (a custom action with its
  description and input schema), and `customer.flow.run` starts one after they confirm. It runs as
  the portal's service user, and the server writes who is asking into the flow's context under
  `_portal` (`webportal_id`, `signed_in`, `portal_user_id`, `account_id`, `agent_session_id`),
  replacing anything the model put there. Give the visitor role a service to let people who are not
  signed in start it.
- Special-category fields (health, religion and the like) are never given to the model. One chat makes
  at most 50 changes of each kind a day and 10 a minute.
- **Signing in on WhatsApp and SMS.** With `"channel_sign_in": true` (off by default; on the tab *For
  customers*, *Customers can sign in on WhatsApp and by text message*), a person who sends `sign in` (or `log in`,
  `تسجيل الدخول`) gets a six-digit code on the same number, and replying with just the code signs the
  chat in. The code goes only to the one portal account linked to the contact the number belongs to
  (`webportal_user.contact_ref`, from the crm pack): the number is a hint for whom to ask, never proof.
  The person is told the same whether or not an account was found. A code works once, for one minute
  and five tries; a thread is sent three codes an hour at most. An account with two-step sign-in, or
  on a portal that requires it, never signs in this way: the channel cannot ask for the second step,
  so those customers sign in on the website. The code is read before the message is stored: the
  timeline shows `[sign-in code, not stored]`, and the model, the job queue and the logs never see it.
  A sign-in made this way lasts 24 hours at most and ends with `sign out` (`تسجيل الخروج`), a sign-out
  of all portal sessions, a password change or a disabled account. Off, or with no linked account,
  the person there has the visitor's access. The first reply of a new conversation ends with a
  one-line tip in English and Arabic saying they can send `sign in`.
- **Trial with customers.** An agent in testing (trial mode) answers nobody on its chats unless its
  setting has `"trial_with_customers": true` (the tab *For customers*, *Try it with real
  customers*). Then it answers, reads for real, and records every change it would make
  in the trial decisions instead of making it, without asking the customer to confirm; the model is
  told to say plainly that the request went to the team and nothing has changed yet. The trial report
  compares those decisions with what staff then did, as for any trial.
- **Signed in by the website hosting the chat.** A website that embeds the web chat and signs its
  customers in through the portal's trusted server login (D-779) hands the chat its customer with a
  signed server-to-server call: `POST /api/v1/s2s/ai/chats/{session_id}/sign-in` with
  `{"webportal_user_id": "..."}`, the `user_id` its trusted login answered. The browser passes the
  chat's session id to its own server; only that server, an S2S client holding
  `webportal.trusted_login` on a portal with `trusted_server_login` on, can make the call, and a staff
  session is refused. The account must belong to the portal the chat's agent serves and have no
  two-step sign-in. The sign-in is the chat's own: it lasts 24 hours at most and ends as a code
  sign-in does, and a chat that already speaks for one customer is never handed to another (`409`).

## Agent performance

`/xrm/ai/agents/performance` (administrators; `GET /api/v1/admin/ai/agents/performance?from&to`) shows how
each agent did over a date range. The figures come from a nightly rollup (`ai_agent_daily_stat`).
Shortly after 02:00 UTC each night it computes the day before from the outcome ledger, the agent's
messages and the model prices, and it can be rebuilt for a range
(`POST /api/v1/admin/ai/agents/performance/backfill`, up to 400 days). A rerun gives the same figures.

- **Tasks done:** the agent's recorded tasks (`agent_task` outcomes: reminders, drafts, messages,
  promises, notes confirmed into tasks, hand-offs) on that day.
- **Resolution:** resolved ÷ done, where a task is resolved when its measured outcome says it succeeded.
- **Accuracy:** the summed effectiveness of the measured tasks ÷ the tasks measured.
- **Hand-off rate:** hand-offs ÷ tasks done.
- **Time saved:** an **estimate**. Each task counts a fixed time for its kind of work (follow-up 2 min,
  collections 3 min, meeting 15 min, hand-off 5 min), not a measurement.
- **Tokens and cost:** the tokens of the agent's sessions, priced from `inference.spend.prices`, else
  the approved model catalogue (`ai_model` input and output cost per token). Cost is in the price list's
  own currency. When any tokens had no price, the screen says "no price set" instead of showing a cost.
- **The runs behind a number:** choose an agent to see its days; every number of a day opens the
  outcome rows or sessions behind it (`GET /api/v1/admin/ai/agents/{id}/runs?day&metric`), with ids,
  times and tokens only, never message text or record values.
- **Asking an agent:** the read-only `agent.performance` action gives administrators the same figures
  through the operations agent or MCP.

## Work done by agents

`/xrm/ai/agents/work-share` (administrators; `GET /api/v1/admin/ai/work-share?from&to`, the last 30 days by
default) shows, for each process, how many tasks agents and people completed, the hand-offs between them,
and the agents' share (agents ÷ (agents + people)), with a bar per day.

- **A process is a work measure.** Each `ai_work_measure` record names an entity, an attribute and the
  values that mean a task of the process is done, comma-separated (`service.ticket_resolved`:
  `service_ticket`, `status`, `resolved,closed`). Add one through the generic entity API
  (`POST /api/v1/ai_work_measure`) and set `is_active` to false to stop counting it. Values are trimmed
  and compared exactly, case included.
- **Counting.** Every minute a change-feed consumer (`attome-ai/work_share`) counts each create or update
  that sets a measure's attribute to one of its values. It attributes the completion by the change event's
  initiator: an agent acting for a person counts as the agent's, anything else as the person's. Counts and
  the consumer's cursor move together, so each event is counted exactly once. Results are kept per
  process and UTC day in `ai_work_share_daily`.
- **Only completions after this release are attributed.** Change events written before events carried
  their initiator count as a person's.
- **Hand-offs** are the day's ticket hand-offs (`service_handoff`), shown for measures on `service_ticket`.
- **The records behind a number:** every count of a day opens the change events behind it
  (`GET /api/v1/admin/ai/work-share/{process_key}/events?day&by=agent|person`), each linked to its
  record, while the change feed still keeps them.
- **Rebuilding.** `POST /api/v1/admin/ai/work-share/rebuild` (`{ "from", "to" }`, up to a year) clears the
  range and counts it again from the change events still kept. The table is derived and can always be
  rebuilt; days older than the feed's retention cannot.

## Collections and renewals

Collections reuse the follow-up ledger. Nothing happens until an administrator adds an
`ai_collection_rule` (under AI in the admin area); there is none by default.

- **Rule kinds** (`kind`, with `offset_days`): `invoice_due` finds unpaid invoices (`issued`,
  `sent` or `overdue` with something still open) due `offset_days` from today; `invoice_overdue`
  finds those due `offset_days` ago; `renewal_due` finds active or trial subscriptions ending within
  `offset_days`. A record is recorded at most once a day, and not at all once it has had
  `max_reminders` reminders under the rule. An invoice with an open payment promise for today or later
  is skipped, unless a person rejected that promise.
- **When:** the hourly follow-up scan finds collections from 08:00 in the deployment's time zone
  (`core.time_zone`), with that local date as the day.
- **Sending.** For an active rule with reminders left, the run sends each reminder as the record's
  owner (`collections.send_reminder`). An agent calling `collections.send_reminder` itself always
  waits for a person's approval. The message is the rule's English or Arabic template
  (`template_text_en`, `template_text_ar`), or a built-in one, in the customer's language (the
  contact's `preferred_language`, then the invoice's `language`, then the deployment's). Its values
  are `{invoice_number}`, `{amount}`, `{currency}`, `{due_date}`, `{customer_name}`,
  `{subscription_name}` and `{end_date}`, always taken from the invoice or subscription, never written
  by the model. The rule's `channel` must be `email` today: `whatsapp` and `sms` rules are refused,
  and the owner is reminded instead, as when the customer has no email or asked not to be emailed.
- **Promises.** Every five minutes new inbound replies on those invoices are read for a promise to pay
  (amount and date, Arabic or English). A promise found is recorded as an `ai_payment_promise`
  waiting for review. On the invoice, under *Promised payments*, staff confirm or reject it
  (`POST /api/v1/ai/collections/promises/{id}/confirm`, `.../reject`) and later mark it kept or
  broken (`.../status`), each with `If-Match` and update access to the invoice. The invoice lists the
  promises and reminders (`GET /api/v1/ai/collections/invoices/{id}/promises`, `.../reminders`).
- **Switched off:** while AI chat is switched off, nothing is sent or read.

## Lead qualifier

The `lead_qualifier` agent ships as a draft with its Lead Qualifier policy; an administrator
activates it and gives it a model. It reads the lead, looks for what Attome already knows about the
company (`search.records`), asks the questions that decide fit (need, budget, timing, who decides)
in the lead's language, records the answers on the lead (`record.update`), offers a meeting and hands
a qualified lead to its owner (`record.assign`).

- **Reaching the lead.** Only two actions contact the lead, and both are Consequential, so each
  call waits for a person's approval: `lead.send_message` emails the lead (a `communication` on the
  lead), and `lead.book_meeting` books a meeting on a booking page (`page` is its slug, `start` one
  of its offered times). The booking goes to a free team member round robin, and the lead gets the
  confirmation with the reschedule and cancel link.
- **Consent.** Both refuse unless the lead holds a grant in force for the `sales_outreach` consent
  purpose on email (or `any`) in the consent ledger. No grant, a withdrawal or an account opt-out
  refuses; nothing is sent. Record the grant from the lead's form or by hand.
- **Limits.** The policy caps a session at 40 tool calls, 30 minutes and 60,000 tokens, and the
  agent at 100 writes a day; each contact action also stops after 10 a minute and 100 a day in one
  session. Each completed action records an `agent_task` outcome under rule `ai.lead`.
- **Not yet:** WhatsApp (the compose writer sends email only) and company enrichment (L9).

## Inbox to record

The `inbox_to_record` agent ships as a draft with its Inbox to Record policy; an administrator
activates it and gives it a model. Inbound mail is first routed by the mailbox's rule (a case, a lead
or the sender's contact). The agent then works on one inbound email at a time:

- **Intent.** It classifies the email (`record.classify`): a new enquiry is a lead, a problem is a
  case, a purchase order is an order; anything else stays where the routing put it.
- **Fields.** It reads attachments with `document.extract` and fills only values the email or its
  attachments state. It looks for the existing record first (`search.records`, `duplicates.check`)
  and updates it rather than make a second one.
- **Filing.** `inbox.file_message` places the email on every record it created or updated. The
  email stays where it was too, and shows with its attachments on each record's timeline. Only
  inbound email is filed, and only on a record the caller may update; filing twice is a no-op.
- **Acknowledgement.** It answers the sender with `email.send`, in the sender's language, naming
  the record's reference. `email.send` is Consequential, so it waits for approval, or for its undo
  window at the `act_with_undo` autonomy level.
- **Limits.** The policy caps a session at 30 tool calls, 15 minutes and 40,000 tokens, and the
  agent at 500 writes a day. Each filing records an `agent_task` outcome under rule `ai.inbox`.

## Operations agent

`ops.report` (administrators only; reads, changes nothing) answers "how is this deployment doing":

- the nodes seen in the last day, the version each runs, and whether each reported in the last
  three minutes;
- the services this node depends on, as `system.status` reads them, and whether writes are paused;
- the backups in `backup.dir`: how many, their size, the newest archive's time, and the last restore
  drill and whether it passed;
- the database's size and each SLO class's status.

It also lists the routine actions these call for, urgent ones first, each naming its fix: no backup
in 26 hours or none at all (`attome backup now`), backups switched off (`backup.enabled`), no
passing restore drill in 35 days (`attome backup drill`), a service down, writes paused, a node
that stopped reporting, nodes on different versions, and an SLO class over its error budget.

Every Monday from 06:00 UTC the report and its proposals go to every administrator as the weekly
operations digest, in the app and by email (job `ai_ops_weekly_digest`, checked hourly, sent once a
week). The `ops_agent` ships as a draft with its Operations policy: it may call `ops.report`,
`ops.slo_health`, `system.status` and `table.health`, all reads, so a person runs whatever it
proposes. Certificates and free disk space are not reported: the server holds no certificate
while TLS ends at the proxy, and free space needs a platform call it does not make.

## Meeting briefs and notes

A meeting is an `activity` whose `activity_type` is `meeting`. It is about a record through
`entity_name` and `record_id`, and it starts at its `due_at`.

- **Briefs before a meeting.** Every 15 minutes the `ai_meeting_brief_scan` job finds meetings
  starting 60 to 75 minutes ahead that are not cancelled and have no brief. For each it runs
  `meeting.brief` as the meeting's owner, through the gate, so the AI switch, the licence, the
  owner's grants and their budget apply. The brief covers the meeting; its account (the record it
  is about, or that record's lookup to `account`); up to 10 open deals and 10 open cases on the
  account; the 5 latest activities; and up to 10 open tasks. It is written in the meeting's
  language, else the owner's locale (`core.locale`).
- **Briefs respect record access.** Every record is read as the meeting's owner and, when someone
  else asks, as that person too. A record either cannot read is left out, and only the fields both
  may see are used. Records whose subject restricted processing are left out. The brief is the
  meeting's one `ai_meeting_brief` row, owned by the meeting owner; it is refreshed when made again,
  and marked `failed` with no text when generation fails. The owner gets an in-app notice.
  People turn unasked briefs off with the `ai.meeting_briefs` setting (their own, or the
  deployment's); it is on by default.
- **Reading and remaking a brief.** `GET /api/v1/ai/meetings/{id}/brief` returns it to anyone who
  may read the meeting. `POST /api/v1/ai/meetings/{id}/brief/regenerate` makes it again now, as
  the caller.
- **Notes from a recording.** `POST /api/v1/ai/meetings/{id}/notes` with `{ "transcript_ref":
  "<recording document id>" }` queues `meeting.notes` (202). The transcript is the recording's
  transcript (`GET /api/v1/documents/{id}/transcript`), read under the document's own access. A long
  transcript is summarised in parts and the parts merged. The notes hold a summary, decisions,
  action items with any owner or date the meeting named, and proposed record updates. Each proposed
  update names the record, the field, the new value and the transcript words behind it. An update
  is kept only for the meeting's record or its account, a real field, words that are in the
  transcript, and a record the caller may change. Nothing is applied: the notes are an
  `ai_meeting_notes` row in `draft`, written in the transcript's language.
- **Confirming notes.** `POST /api/v1/ai/meetings/{id}/notes/confirm` with `If-Match` (the notes'
  `row_version`) and the chosen `action_item_indexes` and `record_update_indexes` confirms the
  notes once. Each chosen action item becomes an open task on the meeting. Each chosen record update
  is only proposed: it goes through `record.update_field`, so the field allow-list, the write
  approval policy and the daily cap decide whether it applies, waits for a person's approval or is
  refused. Confirmed notes are never rewritten.

## Safety around the model

- Untrusted text (records, documents, tool results) is cleaned of hidden characters and hidden HTML
  before the model sees it, and wrapped as data.
- Untrusted text that reads like instructions ("ignore previous instructions", «تجاهل التعليمات»,
  role markers, tool-call or exfiltration requests) is marked with a warning naming the signals; it
  stays visible as data, so a summary still contains its record.
- An answer never carries record data to another host: outside images and data-carrying links are
  removed before it is stored.
- Data whose owner asked that it not be used ([a restriction](personal-data-requests.md)) is left
  alone: an action that names the record is refused (422), one that reads leaves it out of its
  answer, and a call about it is not put to a model. Customers go on with their own records.
- Prompt overrides (`prompt_override` kind) change editable sections only; the locked safety text
  stays as shipped, and text that tells the model to ignore its rules or looks like a secret is
  refused.
- Eval suites (`eval_suite` kind) hold test cases per agent; a failed safety case fails the suite.
- A fine-tuned or adapter model is pinned on its AI Model row: `pinned_version`, `base_model`, the
  eval suite that judges it (`drift_suite_ref`), its expected score (`drift_baseline`) and how far it
  may fall (`drift_tolerance`, default 0.05). Each night the suite re-runs, as the administrator who
  last ran it by hand, and administrators are alerted when the score drifts below the baseline.
- Masked personal values come back in an answer only for a viewer who may read the field they came
  from; anyone else sees the token, and a forbidden value the answer repeats verbatim is replaced.
