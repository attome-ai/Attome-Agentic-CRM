# Testing

## `attome test`

```sh
attome test                          # unit tests of the whole workspace
attome test --changed                # only the crates (and web libraries) the working tree touches
attome test --tier db --changed      # their integration targets, against a throwaway database
attome test --tier security          # the fixed access-control suite
attome test --release                # every tier, unscoped; a missing service fails instead of skipping
attome test --dry-run --changed      # print the commands, run nothing
attome test --coverage               # line coverage per crate (needs cargo-llvm-cov)
```

Tiers: `unit`, `db`, `contract`, `security`, `browser`, `all`. A tier that needs PostgreSQL starts a
throwaway PostgreSQL (pgvector) and Redis in Docker on ports 5556 and 6380 when `DATABASE_URL` is
not set; `--no-stack` skips that. Logs go to `target/attome-test/<time>/`.

Setting `DATABASE_URL` yourself on Windows, name the host `127.0.0.1`, not `localhost`. `localhost`
resolves to `::1` first, and a container published on IPv4 only refuses that after about 2 seconds.
The test app opens a new connection for most provisioning statements, so each `attome-testapp` binary
then spends about 20 minutes starting up (about 1,000 statements, each 2 seconds late). Set
`RUST_MIN_STACK=33554432` too: the test app's futures overflow the default test-thread stack on Windows.

A failing test is rerun once on its own. One that then passes is reported FLAKY (and listed in
`target/attome-test/flaky.json`); the run still fails. `tests/quarantine.json` skips a test while it
is being fixed:

```json
{ "tests": [ { "target": "attome-api::lib", "name": "module::test_name",
               "owner": "Name", "until": "2026-11-30", "reason": "why, and the issue" } ] }
```

An entry past its `until` date, or without an owner, fails the run.

## Tags and the coverage map

Tag a test in the comment lines just above it:

```rust
// feature: A1, A2            feature ids from docs/features.json
// op: createRecord           API operations it calls (operationId, or `POST /api/v1/x`)
// negative: createRecord     operations whose refusal path it checks
// regression: D-123          the defect or decision it guards
#[tokio::test]
async fn creating_without_a_name_is_refused() { /* ... */ }
```

The same comments work above `it(`/`test(` in `.spec.ts` files. `attome test map` writes
`target/coverage-map/map.json` and `index.html`: per feature, its tests by tier (a feature with none
is a gap), and per API operation, whether a test tags it and, for a mutating one, whether a
`negative:` test does. `attome test map --scan-only` prints the test count per tier.

`docs/test-targets.json` holds the floors the coverage map must meet: the percentage of mutating
operations a `negative:` test tags (`mutating_ops_with_negative_pct`) and the number of browser
tests (`browser_journeys_min`); per-crate mutation scores (`mutation_score_min`) join once mutation
baselines are recorded. `attome test map --check-targets docs/test-targets.json` writes the map and
exits 2 naming each missed target; the release gate's `test_targets` step runs the same check and
copies the targets and the map into `target/release-gate/` for the release notes. Raise a floor when
coverage rises; a new mutating route without a `negative:` test lowers the percentage.

Tests that need PostgreSQL, Redis or an object store skip without them, printing `SKIP`; the
`ATTOME_TEST_REQUIRE_DB`, `ATTOME_TEST_REQUIRE_REDIS` and `ATTOME_TEST_REQUIRE_S3` switches (set
by `--release` and by CI) turn a skip into a failure.

## Harness

Integration tests build the whole API in process with `attome_testapp::TestApp` (crate
`crates/engine/attome-testapp`): one shared app per test binary, a seeded administrator, and
`request`/`request_as`/`request_with` helpers that send through the full middleware stack.

```rust
let Some(app) = TestApp::start().await else { return }; // no test database: SKIP
let (status, body) = app.request(Method::POST, "/api/v1/account", Some(json!({ "name": "Acme" }))).await;
let user = attome_testapp::seed_user(app.db(), "plain").await;    // no privileges
let (status, _) = app.request_as(&user.cookie, Method::GET, "/api/v1/admin/settings", None).await;
```

- **Records for any entity:** `attome_testapp::fixtures::record_for(&meta, seed, token)` returns a
  body with every required attribute set, deterministic in `seed` (the generated CRUD and
  permission tests use it).
- **Faults:** `attome_testapp::faults::FakeS3::start(FaultPlan { fail_on_call: Some(1), .. })` is an
  object store that fails on demand (point `storage.s3_endpoint` at `fake.url()` through
  `TestApp::start_with`); `faults::dead_redis_url()` names a Redis nothing listens on.
- **A model server:** `attome_inference::testing::FakeModelServer::start(vec![json(body)])` (feature
  `test-support`) answers OpenAI-compatible requests in order and records them
  (`fake.requests()`); set the inference base URL to `fake.base_url()`. No test calls a real model
  provider.
- **An inbox:** `attome_email::testing::FakeInbox::start()` (feature `test-support`) is a loopback SMTP
  server that keeps every message; send with `inbox.config()` as the email section and read back with
  `inbox.messages_to("someone@example.invalid")` (subject, body, envelope). No test uses a real relay.

Every change that adds behaviour adds the test that proves it, tagged as above: a new mutating
route ships with its `negative:` test and a fix with its `regression:` test.

## Customer tests

A customer test is a builder's own check of their configuration, written without code: records to
start from (`given`), writes to make (`when`, optionally as a role with `as_role`) and what must
hold afterwards (`expect`: an attribute's value, or an error a step must meet: `validation`,
`forbidden`, `conflict`, `not_found`). Two more expectations state a permission and a flow's
outcome:

- `{ "entity": "deal", "action": "delete", "allowed": false }`: whether the acting role (or the
  person running the test) may read, create, update or delete the entity.
- `{ "flow": "welcome", "entity": "contact", "ref": "c", "status": "completed", "reaches": ["send_email"] }`:
  the published workflow `welcome` simulated on the record as the test left it; nothing it would do
  happens. `status` is `completed`, `would_wait` or `failed`; `reaches` lists nodes it must reach.

```json
{ "as_role": "Sales Rep",
  "given":  [{ "entity": "account", "ref": "a", "record": { "name": "Acme" } }],
  "when":   [{ "op": "delete", "entity": "account", "ref": "a" }],
  "expect": [{ "error": "forbidden" }] }
```

A run applies the steps through the same record engine a real write uses, inside one transaction
that is always rolled back: it never leaves records behind. Write and run them on the
**Customer tests** admin screen, or through `/api/v1/admin/customer-tests` (list, create, PATCH
with `If-Match`, delete, `/{id}/run`, `/{id}/runs`, `/run-all`, and `/export` and `/import` of an
`attome-customer-tests/v1` document, which carries tests only; configuration travels as
changesets).

A test can name the customisation it guards (Y11-T13): `"target": {"kind": "form", "key":
"account.main"}` on create, import or PATCH (`null` clears it), any model object by its kind and
key. `GET /api/v1/admin/customer-tests?target_kind=form&target_key=account.main` lists the tests
guarding that one object, so whoever changes it can run them first. The target is kept as text, so a
test outlives a renamed or removed object and then reads as guarding something that is gone. The
upgrade rehearsal (`attome release`, `--customer-tests <dir>`) runs every exported test, targets
included, against the new release.

Mark a test **blocking** and turn on the deployment setting
`customer_tests.require_pass_before_publish` to make every changeset apply, model publish and
blueprint apply run the blocking tests first; a failure refuses the publish with
`422 customer_tests_failed`, naming the tests in `tests`.
A model publish runs only the blocking tests it can affect: the entities the object references (and
the entity or workflow itself) against the entities and flows each test touches. The preview,
`POST /api/v1/admin/model/{kind}/{id}/validate` with `run_tests: true`, runs every affected test and
returns the results; the page of the definition (**Administration > All definitions**) runs them from
its **Before you publish** card.
The same preview is the publish's quality report: beside the tests it lists a form's or page's
accessibility findings (`warnings`: labels, reading order, contrast) and performance findings
(`performance`: more than 120 fields or 8 related lists on a form, more than 12 data-loading
components on a page), each with its fix, and `quality_gate`. With the deployment setting
`model.publish.quality_gate` at `warn` (the default) the findings only warn; at `block` a publish
with any of them is refused with `422` naming them.

A workflow's **test cases** are the tests with a flow expectation on it. Publishing a workflow
version runs them (and every other blocking test the flow can affect) on the draft about to go
live, under the same setting. `GET /api/v1/workflow/definitions/{id}/versions/{version_id}/coverage`
runs them on any version and lists the nodes some case reached (`covered`) and the nodes none did
(`uncovered`): the branches still untested. `POST /api/v1/workflow/instances/{id}/test` turns a
failed run on a record into a test in one step: it re-creates the record as it stands and expects
the flow to complete on it, so it fails until the flow is fixed.

A step's value `{"$ref": "<name>"}` is replaced by the id of the record the test named so earlier
(a `given` record or a create's `ref`), so a step can point a lookup at it; `{"$ref": "@caller"}` is the
person the test runs as (a requester, an owner, a signer).

An **acceptance script** is a customer test whose definition is only a checklist, for business users
to try by hand: `{"checklist": ["Open a lead", "Convert it to an account"]}` (at most 100 steps of 1
to 500 characters; no `given`, `when` or `expect` beside it). No automatic run picks it up (run all,
publish guards, nightly). Any signed-in user lists the scripts on **Acceptance scripts**
(`/xrm/acceptance-scripts`, `GET /api/v1/acceptance-scripts`), marks each step passed or failed with a
note, and records the run (`POST /api/v1/acceptance-scripts/{id}/runs`, one mark per step in
order); the run is stored with who ran it and shows on the customer tests screen like any other.

Mark a test **live safe** and it runs every night against the live configuration, as its author;
failures alert the administrators, and a test whose runs on the same test and configuration
version both passed and failed is marked **flaky** until someone edits it.

To start from a real case, `POST /api/v1/admin/customer-tests/from-record` (or **From a record**
on the screen) drafts a test that re-creates a record and checks each field still holds its value
once saved, so a rule, default or flow that changes it shows; edit it from there.

## Performance guards

Each guard fails a run when a measured number passes its recorded limit; none is skipped by
default where its inputs exist.

| Guard | What it holds | Command | Baseline |
|---|---|---|---|
| Plan guards (`perf_plans` gate step) | the audit and record queries keep using their indexes on a seeded table | `cargo test -p attome-audit --test explain_evidence` and `-p attome-records --test query_plan_evidence` (need `DATABASE_URL`) | the plans asserted in those tests |
| Query budgets | SQL statements per hot record request, so an N+1 shows | `cargo test -p attome-testapp --test query_budget` | the counts in the test |
| Request counts | SQL statements and Redis commands for get, list 50, update, search and sign-in | `cargo test -p attome --test request_counts` | `crates/apps/attome/tests/request_counts.json` |
| Bundle budgets | the eager bundle (Angular `budgets` in `web/angular.json`) and each lazy chunk | `npm run build` then `npm run check:chunks` in `web/` | `web/angular.json`, `web/scripts/chunk-budget.mjs` |
| Core Web Vitals (`web_vitals`, with `--web-vitals`) | largest paint within 2.5 s and interaction within 200 ms on three screens over a throttled link | `attome release --check --web-vitals` (needs `e2e/node_modules` and a production build) | the limits in `e2e/perf/web-vitals.spec.ts`; numbers kept as `target/release-gate/web-vitals.json` |
| Install time (`install_timing`) | `attome init` (configuration, schema and roles, the build not counted) finishes within 10 minutes on an empty database | `attome release --check` with `ATTOME_INSTALL_DATABASE_URL` naming an empty database; without it the step says so and passes | `INSTALL_BUDGET` in `crates/apps/attome-release/src/lib.rs` |
| Load-test regression (`perf_compare`, with `--perf`) | each SLO class's median p95 against the previous release on the same machine | `attome perf record --release <v>` then `attome perf compare` | `docs/perf-history/` and each class's `regression_threshold_pct` in `observability/slo-catalogue.json` |

Reading a failure: a plan guard prints the `EXPLAIN` it got, so the index it stopped using is named;
a budget failure prints the request, its count and its budget; a chunk failure names the chunk and
its size; `perf_compare` prints each class's previous and new p95; `install_timing` prints the time it took. Fix the code first. A limit is
raised only on purpose, in the same commit as the change that needs it and with the reason; a count
that drops below its budget is printed, and that commit lowers the budget too.

## Mutation testing

`attome test mutants` runs `cargo mutants` (install it with `cargo install cargo-mutants --locked`)
over the core engines' decision code, as `.cargo/mutants.toml` scopes it: the security engine, the
rules engine and the record engine's access plan and query execution. It prints each crate's score
(caught over caught plus missed) and exits 2 when a missed mutant is not in the baseline
(`docs/testing/mutants-baseline.json`). The whole scope is about 35 hours, so run one crate at a
time: `attome test mutants --crate attome-security` (or `attome-rules`, `attome-records`).
`--write-baseline` records the run; with `--crate` it replaces only that crate's part.

The full run happens in CI: the `mutants` workflow (run it by hand from the Actions tab) splits
it into 16 `cargo mutants --shard k/16` jobs, each under GitHub's six-hour limit, and a last job
reads every shard's results with `attome test mutants --outcomes <file>`. Run with
`write_baseline` ticked, it uploads `mutants-baseline.json` to commit; otherwise it fails on a
missed mutant the baseline does not accept.

## Fuzzing

The parsers that read text or JSON from outside are fuzzed with cargo-fuzz. Each fuzz crate sits
in a `fuzz/` folder beside the crate it tests and is not a workspace member, so the normal build
never compiles it and the Attome binary never depends on it:

| Crate | Targets |
|---|---|
| `crates/foundation/attome-auth/fuzz` | `fuzz_validate_token`, `fuzz_cookie_extract` |
| `crates/foundation/attome-rules/fuzz` | `fuzz_parse_v2`, `fuzz_eval_v2` (rule expressions) |
| `crates/engine/attome-core/fuzz` | `fuzz_query_filter` (the column-filter compiler) |
| `crates/engine/attome-s2s/fuzz` | `fuzz_verify_hmac` |

cargo-fuzz needs nightly Rust and libFuzzer, which build on Linux and macOS; on Windows run it
under WSL. `scripts/fuzz-all.ps1` runs every target for `-Seconds` each (default 300; under WSL
on Windows) and exits 1 on a crash, naming the input it left under `fuzz/artifacts/`:

```
pwsh -File scripts/fuzz-all.ps1 -Seconds 30
pwsh -File scripts/fuzz-all.ps1 -Target query_filter
```

A target treats a parse or validation error as a pass; only a panic, a stack overflow or a hang
is a failure. The file importer gets its target when it lands (roadmap A23-T2).

