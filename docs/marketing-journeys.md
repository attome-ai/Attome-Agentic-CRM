# Marketing journeys

A journey is a workflow of kind `journey` that takes people (contacts or leads) through messages,
waits and decisions, one run per person. Its marketing settings live on a `marketing_journey` record
that names the workflow (`workflow_definition_logicalname`); its status (`draft`, `live`, `paused`)
moves only through the journey engine.

## How people enter

A live journey takes people from its `entry_sources`, a list of:

- `{"type": "segment_entered", "list_id"}`: someone joins a marketing list;
- `{"type": "event", "event_name", "entity"?, "filter"?}`: a named event (`form.submitted`,
  `email.clicked`, `record.created`, `record.changed`, ...), optionally on one entity, whose record
  passes a rule `filter`;
- `{"type": "date", "entity", "attribute", "offset_days", "calendar", "time"?}`: people whose date plus
  the offset is today, in the Gregorian or the Hijri calendar;
- `{"type": "list_at", "list_id", "at"}`: a list's members, once, at a set time;
- `{"type": "api"}`: enrolled through the API.

`POST /api/v1/marketing/journeys/{id}/enrolments` enrols up to 1,000 people by hand (only people the
caller may read; `is_test` for test runs, which a draft journey also takes).

Every entry goes through the same admission: never someone already in the journey; then the journey's
re-entry rule (`never`, `after_exit`, or `after_cool_off` with `cool_off_days`); then the daily entry
cap. Test runs never count toward the cap and never block a real run.

## While a person is in a journey

Before every step the person's record is checked against the journey's `exit_condition` (the run ends,
the enrolment is `exited`) and `goal_condition` (the goal is recorded once; the run ends there only
when `goal_exits` is set).

Steps the marketing engine adds to the workflow:

- **Messages:** `marketing.send_email` sends a saved email design for a consent purpose, optionally at
  the person's best hour. Before any message the rules are read in order: consent for the purpose and
  channel, the suppression list, the sunset policy, quiet hours and weekend days
  (`marketing.journey_quiet_hours`), the working calendar (`marketing.journey_calendar_ref`) and the
  weekly cap (`marketing.weekly_message_cap`, 3 by default, shared with campaigns). A blocked step is
  recorded with its reason and either skipped or retried a day later (`on_blocked`). A replayed step
  never sends twice.
- **Control:** wait for working time or a Hijri month, check engagement with an earlier send, split the
  audience. Waiting for a duration, a date or an event uses the workflow's own wait nodes.
- **Actions:** add to or remove from a static list, add to a campaign.
- **Nurture:** `marketing.nurture_run` (`purpose`, optionally `program_id`; otherwise the nurture
  programme whose journey this is) puts the person in the programme on the track that fits them and
  waits there. Every minute the drip sends each person the next email of their track, by position,
  that they have neither seen (opened or clicked from another send of the same saved design) nor been
  sent by the programme, through the same rules, one per the programme's `cadence_days`. When the
  person leaves the programme (handed to sales, a customer leaving an acquisition programme, a retired
  programme), the step completes and the journey goes on. Only email content is sent.
  A programme hands a person to sales when their score on its points model (`handoff_score_model`)
  rises to `handoff_threshold`: once per rise, with a summary of what they saw, their
  `lifecycle_stage` set to `sales_qualified`, a lead assigned by the assignment rules, a due time
  from `sla_business_hours` on the working calendar, and the owner notified.

Every step a module contributes, with the JSON Schema of its settings, is listed by
`GET /api/v1/workflow/step-handlers`; an engine adds one through `WorkflowStepHandler`
(`config_schema` and `available` describe it to the editor).

## Publishing a new version

`GET /api/v1/marketing/journeys/{id}/versions/{version_id}/preview` shows, before publishing, how many
people wait at each node, whether the new version keeps it and how many a move would move. When a new
version is published, people already in the journey either finish on the version they
started (`finish_on_old`) or move to the new one where they wait (`move_matching`). Only a waiting run
whose waiting nodes exist in the new version, and which has already passed every node the new version
puts before them, moves; everyone else finishes on the old version.

## Watching a journey

- `GET /api/v1/marketing/journeys/{id}/counts`: per node, how many entered, wait there, passed, were
  blocked and left there, with the goal conversion. Counts are recomputed every 30 seconds for versions
  with recent runs.
- `GET /api/v1/marketing/journeys/{id}/people/{person_id}/path`: one person's runs, the nodes in order,
  the blocks with their reasons and how each run ended.
- `DELETE /api/v1/marketing/journeys/{id}/enrolments/{enrolment_id}` takes a person out: the enrolment
  ends as `removed` and the run is cancelled.

- `POST /api/v1/marketing/journeys/{id}/pause` stops a live journey: it takes no one new and every run
  in it pauses where it is, whatever its next step; `POST .../resume` makes it live again and the runs go
  on where they stopped.

Reading needs `marketing_journey.read`; enrolling, removing, pausing and resuming need
`marketing_journey.update`.

## Erasure

Erasing a person (a data subject request, a direct erasure, or a replayed one) also deletes their
journey enrolments, blocks and message log, and cancels their running journeys, in the same transaction.

## Simulating and publishing

`POST /api/v1/marketing/journeys/{id}/simulate` runs the newest published version for up to 20 sample
people, each person's record as the trigger, and returns every step of each run without waiting,
sending or writing anything. `POST /api/v1/marketing/journeys/{id}/publish` with `{"version_id", "version_mode"}` publishes a draft
(the workflow's own publish checks run), places the people already in the journey (`finish_on_old` or
`move_matching`, as above) and makes a draft journey live. When the journey names a `publish_role`, only
its holders (and administrators) may publish.

## Starter journeys

The marketing pack ships seven starter journeys as flow templates (`flow_template` objects of app
`marketing`): welcome, onboarding, event reminder, abandoned form, re-engagement, renewal reminder and
post-purchase feedback. Each asks for its email designs and consent purpose (and has default waits),
and becomes a draft through `POST /api/v1/admin/model/flow_template/{id}/instantiate`, saved as the
journey's draft version. Nothing is live until someone publishes it.

It also ships five nurture programme journeys (new subscriber, content download, webinar attendee, lost
deal, recycled lead): a trigger and the nurture step, for a programme whose `journey_ref` is the journey
made from one. The pack's changeset 0016 adds two stored queries, leads and contacts per lifecycle stage.

## Email designs

The emails that campaigns and journeys send are `marketing_email_design` records: `name`, `subject`,
`locale` (`en` or `ar`) and `design`, the JSON the server renders. **Marketing > Email designs**
(`/xrm/marketing/email-designer`) lists them, says which could be sent as they are, and starts a new one
empty, from one of five ready designs or as a copy. The designer (`/xrm/marketing/email-designer/{id}`)
draws the email as the server writes it and lists what is left to do before it can be sent. An email can be
saved unfinished; it only needs a name.

```json
{
  "dir": "ltr", "width": 600, "primary_colour": "#1a56db",
  "blocks": [
    { "type": "heading", "text": "Hello {{ full_name }}", "level": 1 },
    { "type": "text", "text": "One paragraph.\n\nAnother one." },
    { "type": "image", "src": "https://example.com/sofa.png", "alt": "A grey sofa", "href": "https://example.com", "width": 280 },
    { "type": "columns", "columns": [[{ "type": "text", "text": "Left" }], [{ "type": "text", "text": "Right" }]] },
    { "type": "button", "label": "See the offer", "href": "https://example.com/offer" },
    { "type": "divider" }, { "type": "spacer", "height": 16 },
    { "type": "button", "label": "Stop these emails", "href": "{{ unsubscribe_url }}", "plain": true }
  ]
}
```

- `width` is held between 320 and 800 pixels. A button is filled with `primary_colour`, with white words on
  it; `"plain": true` makes it an underlined link in that colour.
- Links start with `https:`, `http:`, `mailto:` or `tel:`, or are a value. A picture needs its `alt` words.
  Columns stand in the email itself, never in one another.
- `{{ field }}` is filled in for each reader from their own contact or lead record, and `{{ unsubscribe_url }}`
  with their own link to stop these emails. A value the record has no field for fails that reader's message,
  so the designer says when one is known about contacts only, about leads only, or about nobody. The
  subject is sent as it is written, without values.
- A `dynamic` block chooses its content for each reader by a condition on their record or by a list they are
  in. It is set through the API; the designer shows what everybody else gets and keeps the rest.

`POST /api/v1/marketing/emails/preview` with `{"design", "entity": "contact" | "lead", "person_id"}` answers
the `html` and the `text` that person would get, with their own values in it, and the variant each dynamic
block chose. It needs `marketing_list.read` and a person the caller may read; nothing is sent.

## In the flow designer

A journey is drawn in the [flow designer](flow-designer.md), with the marketing steps under **Steps of your
apps**. For a journey the drawing also shows how many people came to each step, wait there, were held back or
left (read again every ten seconds). **One person's way** in the menu shows the steps one person went through,
and why a step held them back. **Publish** first lists who waits at which step and asks whether they finish the
version they started or go on in the new one from the same step.

## Agent tools

`journey.draft` drafts a journey's graph from a description and returns it with a diff against the
current draft and the call that saves it as a draft; nothing is saved or published, and a draft may use
only waits, branches and registered marketing steps. `journey.explain_person` explains one person's path;
`journey.suggest` names the step most people leave at and the most common block reasons. No agent tool
publishes a journey or enrols anyone.

