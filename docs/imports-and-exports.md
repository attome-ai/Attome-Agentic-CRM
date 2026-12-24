# Imports and exports

Records come into an entity from a CSV or XLSX file as an **import job**, and leave as an
**export**. Both run in the background, both apply the person's own record and field
security, and both can be read back: an exported file starts with `id` and `row_version`,
and importing it again updates exactly the records it came from, refusing any that changed
in between. People import under **Administration > Data > Import** (`/xrm/admin/migration`), in three steps:
choose the file, match its columns, check and import. Records of another CRM come over with their links, files
and owners as [a move](moving-from-another-system.md).

Throughput is not measured yet. The import batch sizes (2,000 rows validated and 500 applied
per transaction) and the export cap (200,000 rows) are design values; nothing here states how
many rows per second either path handles until the AA5 load measurement runs.

## An import, step by step

1. **Upload.** `POST /api/v1/{entity}/imports` with a `multipart/form-data` body: a `file`
   part (`.csv` or `.xlsx`) and an optional `options` part (JSON). The file is stored and the
   job is `uploaded`; uploading the same file to the same entity again answers the job made
   for it (200) instead of starting a second one. The upload is held to the deployment's
   request body limit (`http.max_body_bytes`, 10 MiB by default); a bigger file comes in as a
   recurring import's storage source.
2. **Stage.** The file is read (encoding detection, Excel quirks, Arabic digits, Hijri dates)
   and copied into `import_stage`, 10,000 rows per transaction, resumable from its cursor.
   With `stage_only` the job stops here (`staged`), so that its columns can be matched:
   `GET .../imports/{id}/columns` names each column with a few of its values and the field it
   seems to fill, from earlier imports and from the names the fields have here in any language.
   `PATCH .../imports/{id}` sets the mapping and `POST .../dry-run` goes on.
3. **Validate (the dry run).** Each row is mapped, its cells converted to the fields' types
   and checked with the same validator the record API uses; lookups are resolved, existing
   records matched, duplicate rules run. Nothing is written to the entity. The job gets
   `counts {create, update, skip, invalid, duplicates, ignored_columns}` and becomes
   `validated`. `ignored_columns` lists the file's columns whose values go nowhere: with no
   column rules, those that name no field (a `telephone1` column when the field is `phone`);
   with rules, those no rule reads or skips. Check it is empty, or holds only what you meant
   to leave out, before you apply.
   A row repeated in the file is noted only when `match_columns` is set, and a duplicate of a
   stored record only when the entity has a match rule (`POST /api/v1/admin/data/match-rules`,
   [duplicates](duplicates.md)); a new install has none.
4. **Apply.** Valid rows are written 500 per transaction through the same create and update
   the bulk API uses. A stopped run resumes and applies every row once.
5. **Undo.** Created records are soft-deleted and updated ones restored, each only when it is
   unchanged since the import; the rest are listed in `counts.undo`.

`POST .../imports/{id}/dry-run`, `/apply`, `/undo` and `/cancel` queue each step;
`GET /api/v1/{entity}/imports` lists the jobs (an administrator's are all of them, anyone
else's their own), `GET .../imports/{id}` shows one, and `GET /api/v1/admin/imports` lists them
for every entity, for administrators of the data model.

A job that failed says why in `counts.fault`: `unclosed_quote` (with its `line`),
`not_a_workbook`, `no_such_sheet`, `too_large` (`rows`, `columns`), `no_header`,
`too_many_rows` (`rows`, and the `most` the policy allows), `row_refused` (with the `reason`,
when all or nothing was asked for) or `gone` (the file or the entity is not there any more).
`counts.waits_until` is when an import that is held by the quiet hours starts.

### Options

| Option | Meaning |
|---|---|
| `mapping` | `columns`: rules of `source` → `target`, `skip`, `split` (`separator`, `targets`) or `constant`. No rules maps each column to the field of the same name. `lookups`: per lookup field, `by` (`id`, `name`, `code`, `key`) and `field`. `ignore_missing_links`: a link that leads to no record is left empty instead of being an error. When two columns fill one field, the last one that says something counts. |
| `match_mode` | `create` (skip rows that exist), `update` (skip rows that do not), `upsert` (the default). |
| `match_columns` | The fields a row is matched on; without them a mapped `id` names the record. A field stored encrypted is found by equal values when its encryption is `deterministic`, and refused otherwise. |
| `all_or_nothing` | Refuse to apply while any row is invalid (the job stays `validated`); undo everything if a row fails. |
| `encoding` | The text encoding of a CSV file, such as `windows-1256`; found out when left out. A byte-order mark in the file decides over it. |
| `sheet` | The sheet of an Excel file; the first when left out. |
| `stage_only` | Stop once the file is read, to match its columns first. |
| `triggers_on` | Run workflow triggers and notifications for the imported rows (off by default: the change feed still records them). |
| `dry_run` | Stop after validation. |
| `schedule` | Make the job a recurring import (below). Administrators only. |
| `source_job_id` | This file fixes another job's error file. |

### Errors and the error file

A row's problems are `{field, code, message_key}`. `GET .../imports/{id}/errors` downloads the
invalid rows as CSV (UTF-8 with a byte order mark, so Excel reads Arabic): `attome_row`, the
file's columns in their original order, `error` in the reader's language (`Accept-Language`
`ar` or `en`), and an empty `fix` column. A `ui_text` label of `import.error.<code>` rewords a
message. Fix the rows and upload the file with `source_job_id`.

`GET .../imports/{id}/preview?limit=50` shows the first staged rows as mapped; every sensitive
attribute's value is masked. `status=invalid` shows only rows with a problem, with what the file
says for each such field in `given`, and `duplicates=true` only those that seem to be here
already or repeat another row.

### Exported files read back

An update matched by `id` uses the file's `row_version` (when it has one) as the version it
expects. A record someone changed after the export is refused with `changed_since_validation`
instead of being overwritten.

## The import policy

`GET`/`PUT /api/v1/admin/imports/policy/{entity}` (administrators; `PUT` takes `If-Match`, `0`
for a first policy):

| Field | Meaning |
|---|---|
| `max_rows` | The largest file, in rows; a bigger one fails at staging. |
| `approval_over_rows` | More staged rows than this need a second person's approval (`records.import_apply`) before applying. |
| `sensitive_needs_approval` | Mapping a sensitive attribute needs approval too (on by default). |
| `allowed_roles` | Role ids that may import; empty lets anyone who may create the entity's records. |
| `quiet_hours` | `[{"start": "22:00", "end": "06:00"}]` in the deployment's time: an apply due inside waits for the window's end. |

## Recurring imports

A job whose `options.schedule` holds `{cron, time_zone?, source}` is a template. Every minute
the server checks the templates that are due, fetches the file (`{"kind": "storage",
"location": "<object key>"}` or `{"kind": "https", "location": "<public URL>"}`, fetched through
the SSRF guard with a 60-second limit and a 50 MiB cap) and starts a new job with the
template's mapping and options. A file identical to one imported before starts nothing.

An SFTP source is `{"kind": "sftp", "connection": "<integration connection>", "host": "...",
"port": 22, "user": "...", "location": "/outbox/customers.csv", "host_key": "ssh-ed25519 AAAA..."}`.
The private key (OpenSSH format) is the named integration connection's credential, kept in the
encrypted credential store, never in the job. The server runs the machine's OpenSSH `sftp` client
(Linux, macOS and Windows 10+ ship it) with that key and a `known_hosts` holding exactly
`host_key`, so a server presenting any other key is refused; the fetch has the same 60-second
limit and 50 MiB cap, and the temporary key file is removed after each fetch. Paths, hosts and
users with quotes, control characters or a leading dash are refused.

An email source is `{"kind": "email", "address": "imports@example.com", "senders": ["@partner.sa"]}`
(no `cron`: mail starts it). `senders` is required: the addresses, or `@domain` for any address
there, whose mail may start the import; mail from anyone else starts nothing. A sender address can
be forged, so use an import address only your partners know. When a mailbox integration (`kind = "mailbox"`, read every two minutes) reads a message sent
or copied to that address, the message's first CSV or Excel attachment (by name or content type)
is fetched from the mail provider (IMAP, Microsoft 365 or Gmail) and starts a job with the
template's mapping and options, as a due schedule does; the same file twice starts nothing. The
message is also routed by the mailbox's own rules, so give imports an address of their own.

## Agents

`import.propose_mapping` proposes a field, transform and confidence for each column from five
sample values per column (never those of a column named after a sensitive field) and never
names a field the entity lacks. `import.status`, `import.error_rows` and `import.start` read
and apply jobs the agent's person could; `import.start` keeps within the agent session's daily
write limit.

## Exports

`POST /api/v1/{entity}/export` queues an export of the records the person may read, with the
columns they may read: `format` `csv`, `xlsx`, `json` or `parquet`, `columns`, `filter`,
`labels` and `split_rows`. `GET /api/v1/{entity}/export/{id}` answers its status and, when
done, a link per file part.

- Every file starts with `id` and `row_version`.
- `labels`: CSV and XLSX headers in the person's language (the attribute labels).
- Parquet: row groups of 50,000 rows, Snappy compression, every column as text.
- `split_rows` (Parquet, 1,000,000 by default): a new file part each time one fills.
- CSV and XLSX dates follow the person's calendar and digits settings; formula-like text is
  written as text.

## Warehouse export

For a data warehouse, the setting `integration.warehouse_entities` names the entities whose
record changes are exported (none by default). Every five minutes the server reads the change
feed after its own cursor (`attome-integration/warehouse-export`) and writes one Parquet file per
entity and hour of change, `warehouse/{entity}/{yyyy}/{mm}/{dd}/{HH}/{first}-{last}.parquet`:

- columns `_op` (`upsert` or `delete`), `_event_id`, `_changed_at`, `id`, `row_version` and the
  entity's attributes, every value as text; sensitive attributes are never exported;
- a record changed several times in one file appears once, as it is now; a deleted record is a
  tombstone with only its id;
- each file carries `attome.schema_version` (a hash of its columns) in its metadata.

The manifest is the table `warehouse_export_file` and its copy `warehouse/{entity}/manifest.json`.
The cursor moves only after the files are stored, and a repeated run writes the same object keys,
so a loader never sees an event twice under two names.

### Loading the export into Snowflake or BigQuery

`GET /api/v1/admin/integrations/warehouse/{entity}/load-script` writes the script that loads one
entity's files into a warehouse; schedule it there (a Snowflake task, a BigQuery scheduled query).
Attome holds no warehouse credentials.

- `warehouse=snowflake&stage=DB.SCHEMA.STAGE`: an external stage you created over the export's
  bucket. Each run copies the files not loaded yet into `"{entity}__stage"` (Snowflake skips files
  it already loaded), merges into `"{entity}"` and empties the stage.
- `warehouse=bigquery&dataset=project.dataset&bucket=gs://bucket`: an external table over
  `gs://bucket/warehouse/{entity}/*`; `{entity}__loaded` keeps the newest change merged, and each
  run merges the changes after it.

Both keep each record's newest change and merge by `id`: an upsert inserts or updates, a
tombstone deletes, and a change older than the row already loaded is ignored, so running the
script again changes nothing. Every column is text. When the export's `schema_version` changes
(an attribute was added), fetch the script again: it adds the new columns.
