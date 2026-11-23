# Recovery drill, 2026-11-23, on the load-test stack (AB3-T3, AB3-T4, AB3-T9)

`attome drill recover` run end to end on this development machine, from the load-test deployment's
backup (`attome-20261123-1734.dump`, about 1.9 GB, schema `attome_loadtest`). The "new host" is a
database that did not exist (`attome_recovered_full`) on the load-test PostgreSQL and an empty local
file store: what a recovery onto replacement hardware looks like. Not a production deployment.

Signed evidence: [`recovery-drill-2026-11-23-loadtest.json`](recovery-drill-2026-11-23-loadtest.json),
key id `51f59a3aa260957a`, public key `V8sbRxMGPEuL7V/QwDFbR4vLtY+mtK5s5voHOt2EH9A=` (the drill key of
[the restore drill](restore-drill-2026-11-23-loadtest.md)). `attome drill verify` reports
`signature ok`, and the recovered deployment accepted it (`/api/v1/ops/drills/evidence`).

## Part 1 and part 2: every check passes

`drill recover --offline-two-person "Drill Operator A,Drill Operator B"`, then `--continue`:

| Check | Result | Detail |
|---|---|---|
| secrets_restored | Pass | the configuration loads with every secret resolved |
| database_restore | Pass | restored in 32.9 s |
| provenance | Pass | the server binary is the pinned one |
| files_reconciled | Pass | 0 put back, 0 missing, 0 orphan (no uploads in this data set) |
| files_byte_identical | Pass | 0 compared |
| encrypted_values_decrypt | Pass | 0 sealed values (none in this data set) |
| search_index_restored | Pass | 5,500 documents, each with its record |
| readiness | Pass | answered ready |
| audit_chain_verify | Pass | intact |
| sample_api_reads | Pass | 5 entities read |
| erasure_replayed | Pass | the ledger was applied before the server served |

RTO 37.4 s; RPO 9,891 s (the archive's age when the recovery started, as designed: the archive is
the recovery point).

Without a second person it refuses before touching anything: no approval flag, the same name
twice, or one name each exit 1 and create no database.

## Side copy, compare and copy-back (AB3-T9)

`drill recover --side-copy attome_recover_side` restored the same archive beside live. A record
was then changed on live through the API (title `bulk-row-1` to `damaged after the backup`).
`drill recover compare` listed it as `changed`, and `copy-back` with its id sent it back through
`POST /api/v1/loadtest_bulk/bulk` (an update with the live row version, so a newer edit is not
overwritten). The bulk operation completed (1 succeeded) and live read `bulk-row-1` again.

## What the runs found (fixed in the CRM)

- The side-copy recovery wrote its restore marker into the deployment's own backup folder, so the
  live deployment on the same host would have booted as if just restored (and refused to start
  with an unreachable file store). A side copy's marker now lives in the drill's own folder; a real
  recovery's stays where the real server reads it.
- A recovered server that refused to start (here: the erasure ledger's file store unreachable,
  correctly) was reported only as "did not answer ready within 300s". It now fails at once with
  the exit status and the reason.
- `drill recover compare` and `copy-back` panicked on every run ("Cannot start a runtime from
  within a runtime").
- `compare` read only the first page of live records, because the entity list is keyset-paged;
  every record after it was reported `missing_in_live` (15,010 of 15,110 here), which a copy-back
  of that CSV would have re-created. It now follows `next_cursor`.
- The copy checks' connection lacked the deployment's schema (fixed with the restore drill).

Not covered here: `--immutable-only` (AB3-T5) needs a separate read-only storage credential, which
the load-test stack's local file store has no notion of.
