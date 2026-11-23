# Restore drill, 2026-11-23, on the load-test stack (AB4-T4, AB4-T5)

`attome drill restore` run end to end on this development machine as the drill host, against the
throwaway load-test deployment (`loadtest/`, database `attome_loadtest`, schema `attome_loadtest`,
about 1.9 GB). Not a production deployment: it proves the drill works and what it measures, not a
customer's recovery time.

Signed evidence: [`restore-drill-2026-11-23-loadtest.json`](restore-drill-2026-11-23-loadtest.json),
key id `51f59a3aa260957a`, public key `V8sbRxMGPEuL7V/QwDFbR4vLtY+mtK5s5voHOt2EH9A=` (a drill key
made for this run with `attome drill keygen`). `attome drill verify <file> --public-key <pub>` reports
`signature ok`.

## How it was run

1. A load-test node with a `backup` section (`pg_dump` 18) booted; the load-test admin signed in
   with TOTP, stepped up (`api_key_create`) and created a one-day API key for the drill.
2. `attome backup now` wrote `attome-20261123-1734.dump`.
3. `attome drill restore --server-binary target/release/attome.exe --expected-digest <its sha256>
   --api-key-file <key> --key <drill key> --out <dir> --config <deployment config>`.

## Result: every check passes (61 s in all)

| Check | Result | Detail |
|---|---|---|
| provenance | Pass | the binary's digest is the expected one |
| database_restore | Pass | archive restored into a throwaway database (39.7 s) |
| files_byte_identical | Pass | 0 matched, 0 differ, 0 missing, 0 orphan: the load-test data has no uploads |
| encrypted_values_decrypt | Pass | 0 opened, 0 failed: the load-test data has no sealed fields |
| search_index_restored | Pass | 5,500 `loadtest_bulk` documents, each with its record |
| readiness | Pass | the copy answered ready 4.6 s after start |
| audit_chain_verify | Pass | intact |
| sample_api_reads | Pass | 5 entities read |
| scratch_destroyed | Pass | the throwaway database and configuration are gone |

RPO 0 s (no write after the backup), RTO 44.3 s (database 39.7 s + application 4.6 s), data size
1,894,536,895 bytes.

The files and sealed-values checks ran but had nothing to compare on this data set; a deployment
with uploads and sealed fields exercises them.

## What the first run found (fixed before this one)

The first run on the same archive failed five checks, for two defects every deployment would hit:

- The throwaway configuration (the in-process cache with no job worker) is refused by the
  configuration check, so the copy's server never started: `readiness` waited out 300 s and
  `audit_chain_verify` could not load the file. The same configuration is used by `drill recover`
  and `upgrade rehearse`. Fixed with the `ops.drill_copy` marker, which allows that combination for
  the copy alone and refuses a copy that would run jobs. A server that exits early now fails
  `readiness` at once with the reason.
- The copy checks connected without the deployment's `search_path`, so on a schema other than
  `public` they failed with `relation ... does not exist`.
