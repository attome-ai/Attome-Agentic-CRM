# Moving from another system

A move brings the records of Salesforce, Microsoft Dynamics 365, HubSpot, Zoho CRM or Odoo over, with their
links, files and owners. It reads the other system and never writes to it. Administrators of the data model make
one under **Administration > Data > Import > From another system**; the routes are under
`/api/v1/admin/migration-projects`.

## 1. Connect the other system

Create a connected system (**Administration > Connections > Connected systems**, or the record
`integration_system`):

- `base_url`: the other system's address.
- `auth_type` and its credential: an access token or API key, or an OAuth sign-in. The person it belongs to must
  be allowed to read every record type that moves. The credential is stored encrypted
  (`POST /api/v1/admin/integrations/systems/{id}/credential`).
- `config.migration`: which product it is. Only systems that have it are offered as a source.

```json
{ "migration": { "kind": "salesforce", "objects": ["Account", "Contact", "Opportunity"] } }
```

| Key | Values |
|---|---|
| `kind` | `salesforce`, `dynamics`, `hubspot`, `zoho` or `odoo`. |
| `objects` | The record types to read; without it the usual ones of that product are read. |
| `database`, `username` | Odoo only, where the credential is this person's API key. |

`GET /api/v1/admin/migration-sources` lists the systems a move can read.

## 2. Say where everything goes

**Read it** describes the other system (`POST .../{id}/model-mapping/draft`): its record types, their fields and
its people, each with a proposal. Nothing is brought over yet. For each record type choose a type here, a new
type, or to leave it out; for each field a field here, a new field, or nothing. Choices are matched value by
value. Under **People**, say who the people there are here, so that records keep their owner; the others go to
whoever starts the load.

`GET .../{id}/model-mapping` answers the choices with `problems`: what cannot work as it stands, each a `code`
with the record type and field it concerns (a type that is not here any more, two new fields of one name).
Choices with a problem can be saved, and a load starts once none is left.

## 3. Load, compare, load again

- **Load everything** (`POST .../{id}/waves`) makes the new types and fields first, in one
  [changeset](metadata-versions.md), then brings one record type over after the other, so that a link finds its
  record. Links that go in a circle are set at the end. Records already here from an earlier load are updated.
- **Compare** (`GET .../{id}/waves/{wave_id}/compare`) says how many rows were sent, added, updated and refused
  for each record type, and compares a few records value by value with what was sent.
- **Take back** (`POST .../{id}/waves/{wave_id}/rollback`) deletes what the load added and gives what it updated
  the old values back. Records that somebody changed since stay as they are.
- **Load what has changed** brings over what changed there since the last load, as often as needed.
- **Make the final load** does the same once nobody works in the other system any more, and marks it as the last.

The rows of a load are [import jobs](imports-and-exports.md), so refused rows are listed there with their
reasons. A load that stops writes nothing it had only read; the next one goes on with it.
