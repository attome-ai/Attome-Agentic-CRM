# Personal data requests

Privacy laws (PDPL in Saudi Arabia and the Emirates, the GDPR) let a person ask what is held about them,
and ask for it to be corrected, limited or erased. A request is recorded, answered and kept on record under
**Administration > Compliance > Personal data requests**. Compliance administrators do that; the routes are
under `/api/v1/admin/dsr/requests`.

## A request

`POST /api/v1/admin/dsr/requests` with `{"subject_reference": "...", "request_type": "..."}` records one. The
reference is what the person is known by: an email address, a phone number or an identity number. People with a
portal account can also ask on **My data** in their portal; those requests stand in the same list.

| `request_type` | What the person asks | How it is answered |
|---|---|---|
| `access` | to see their data | `POST .../{id}/fulfill-access` makes a copy |
| `portability` | a copy to take along | `POST .../{id}/fulfill-portability` makes the same copy |
| `erasure` | to erase it | `POST .../{id}/fulfill-erasure` |
| `restriction` | to keep it, but not use it | `POST .../{id}/restrict`, and `POST .../{id}/lift` to allow it again |
| `rectification` | to correct it | correct the record itself, then `POST .../{id}/close` |
| `objection` | to stop a use of it | stop that use, then `POST .../{id}/close` |

Every request gets the day it has to be answered by: as many days as the setting
`compliance.dsr_response_days` says, else what the law of the country in `core.country` says, else 30. The list (`status=open`, `pending`, `blocked`, `fulfilled` or
`rejected`, and `request_type`) puts the one due first on top.

`POST .../{id}/close` ends any request by hand: `{"outcome": "fulfilled", "resolution": "what was done"}`, or
`"outcome": "rejected"` with the reason it is turned down.

## Where the person's data is

`GET /api/v1/admin/dsr/requests/{id}` looks for the reference in every field that may hold it and answers with
`places`: the record type, the field, how many records, how many of them a legal hold keeps, and the newest
five. Letter case does not matter, a phone number is found with and without its country code, and an encrypted
field is found when it can be searched for equal values.

A copy, an erasure and a restriction each take `scopes`, the places they cover:
`{"scopes": [{"entity_logicalname": "contact", "match_attribute": "email"}]}`. The page proposes the places it
found; add one for a field that names the person in another way.

## What each answer does

**A copy** is one file for each record type, one record on each line, as JSON. Encrypted fields are readable in
it, because it is for the person. It always includes their consents and what the assistant remembers about them.
Records under a legal hold are left out, and the answer says how many. `GET .../{id}/files/{name}` downloads a
file; each download is on record. When copies would be stored outside `deployment.data_region`, the copy is made
only with `"admin_override": true`, which is recorded too.

**An erasure** empties every field of the records it covers, in use or in the recycle bin, and takes them off
all lists; their change history, archived values and copies go with them. Nobody can bring them back: a restored
backup erases them again ([backup](backup.md)). So leave out what the law makes you keep, such as orders and
invoices. The person's consents are withdrawn and the assistant's memories of them are deleted in any case.

- When a record it covers is under a [legal hold](legal-holds.md), nothing is erased and the request is
  `blocked`, naming the matter. Send it again without that place, or once the hold has ended.
- When `approval.required_actions` contains `dsr.fulfill_erasure`, somebody else approves the erasure first
  (`202`, `approval_pending`).
- The accounts people sign in with (`user_account`, `webportal_user`) are not erased here. Close them where
  accounts are managed, which also ends their sessions.

**A restriction** leaves the records out of AI answers, bulk exports and marketing email. Whoever may read them
still can.

Every step writes an audit event.
