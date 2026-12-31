# Consent

What people allow you to send them, and what decides whether a message goes out.

## Purposes

A person agrees to a **purpose** (`audit_consent_purpose`): a short key such as `marketing`, a description they
can read, and the lawful basis. Purposes are ordinary records; make one for each thing you ask people about. A
sender names the purpose it needs: a campaign and a journey step the one you choose, the dialer `sales_calls`,
order updates `order_updates`, the buyer survey `surveys`.

A consent is for one channel (`email`, `sms`, `whatsapp`, `phone`, `ads`) or for all of them (`any`).

## The rule

One rule answers for every sender: campaigns, journeys, order updates, abandoned carts, surveys, the dialer and
the assistants.

1. For the channel the message uses, the **newest** word counts: the one said about that channel, or the one said
   about every channel. A reply of STOP ends text messages only; a yes to everything after it opens them again.
2. Nobody asked means no.
3. When the company a contact belongs to has opted out, nothing goes to anybody there, whatever they said
   themselves. A company that agreed does not speak for its people.
4. Somebody who asked that their data not be used ([a restriction](personal-data-requests.md)) gets nothing until
   that is lifted. What they allowed before then counts again.

Messages that need no consent, such as an invoice or a new password, do not ask.

## How a consent gets there

| Where from | `source` |
|---|---|
| Staff write it down on the person's **Consent** tab, or `POST /api/v1/consents/grant` and `/withdraw` | `staff` |
| A box ticked on a [marketing form](marketing-forms.md) | `web_form` |
| Your own web form, through `POST /api/v1/consents/capture` | `form` |
| The person confirms it by email, where `compliance.double_opt_in_countries` asks for that | `double_opt_in` |
| Their own preference page, `POST /api/v1/consents/preference-links` | `preference_centre` |
| A reply of STOP | `sms_stop`, `whatsapp_stop` |
| They mark an email as spam | `complaint` |
| It is older than `compliance.consent_expiry_days` | `expiry` |
| The person is [erased](personal-data-requests.md) | `erasure` |
| An import, or a consent record saved like any other | what the record says: `import`, `api`, `form` |

Writing one down takes the purpose and whom it is about:

```
POST /api/v1/consents/grant
{ "purpose_key": "marketing", "regarding_entity": "contact", "regarding_id": "…",
  "channel": "email", "occurred_at": "2026-10-12T09:00:00Z", "evidence": "Signed the form at the stand" }
```

- Without `channel` it is for every channel, without `occurred_at` from now on.
- Written down later, it counts from the day it was given: a withdrawal since then stands.
- `subject_reference` is what the person is known by. Left out, it is the one last used for that record, else the
  record's own email address or phone number.
- Without a record the consent is kept, but no message goes out because of it.
- It takes the right to create consents (`audit_consent.create`), and the caller must be able to read the record.

A withdrawal is always a new entry; the one that kept the consent stays as it was, as the proof that sending was
allowed when it happened.

An import into `audit_consent` counts too, for every channel, from the day in `granted_at` or `withdrawn_at`. That
happens right after each record is saved; a job that runs once a day finds any that were missed.

## What a person allows today

The **Consent** tab of a contact, a lead or an account shows it for every purpose and channel, with the changes that led
there. `GET /api/v1/consents/status?entity=contact&id=…` answers the same with the right `audit_consent.read`;
`restricted` says that their data may not be used at the moment.
