# Legal holds

A legal hold keeps records from being deleted while a court case, an investigation or an audit runs. Nothing
deletes, purges, archives or erases a held record, whoever asks for it; nor does it go along with another record that is
deleted: that delete is refused (409 `legal_hold_below`). Compliance administrators place and end
holds under **Administration > Compliance > Legal holds**; the routes are under `/api/v1/admin/legal-holds`.

`POST /api/v1/admin/legal-holds` places one:

```json
{
  "entity_logicalname": "contract",
  "record_id": "0197...",
  "matter_reference": "Case 42",
  "user_ids": ["0196..."]
}
```

- Without `record_id` the hold covers every record of the type, new ones included.
- `matter_reference` names the case. Use the same name for every hold that belongs to it.
- `user_ids` are the people to ask to keep what they have about the matter, at most 200. More can be asked
  later with `POST .../{id}/custodians`.

`GET /api/v1/admin/legal-holds` lists the holds in force, or the ended ones with `status=released`. `matter`
finds part of a matter's name, `entity_logicalname` narrows the list to one record type. Each hold says how many
people were told (`people_told`) and how many confirmed it (`people_confirmed`); `GET .../{id}/custodians` names
them. The [stewards' inbox](data-governance.md) shows a hold to whoever looks after the data it covers.

## The people who are asked

Each of them gets an email with a link to the notice (`/xrm/legal-holds/{id}`), which only they can open, and
confirms there that they will keep everything about the matter. Nobody is told twice about the same hold.

`POST .../{id}/release` ends a hold: what it covered can be deleted again, unless another hold covers it too.
Its people get an email as soon as no hold of that matter names them any more, one email for the whole matter.

A matter that needs many records held at once is a record of its own (`audit_legal_matter`) with a query:
`POST /api/v1/admin/legal/matters/{id}/collect` places a hold on every record the query finds and exports them,
and `POST .../{id}/release` ends those holds and tells their people the same way.
