# Cutting a release

A release is tagged only from a commit that passed the release gate on **both Windows and Linux**
(V2-D471, roadmap AC4). The gate is one command; its report is the evidence.

## 1. Run the gate on each operating system

On a Windows machine and on a Linux machine (a real one: a Linux run inside WSL on the Windows
machine does not count as either), at the same commit:

```sh
cargo run -p attome-release --target-dir target/gate -- --check --web
```

The steps are format, clippy, tests, the test targets (`test_targets`: the coverage map against
`docs/test-targets.json`, see [testing](testing.md)), the plan guards (`perf_plans`: the EXPLAIN tests of
`attome-audit` and `attome-records`, which fail when a query stops using its index; they need the
test database `DATABASE_URL` names), the pack golden workflows (`packs`: every pack with
`packs/<pack>/golden/golden.json` installed on a fresh test deployment and its golden workflows run;
a skip for want of `DATABASE_URL` fails it there), the API contract, the waivers (every `deny.toml`,
`web/audit-waivers.yaml` and `.trivyignore.yaml` entry owned and in date), `cargo deny check`
(install `cargo-deny`), dependency intake (a crate or production npm package added since the
previous tag needs an entry in `docs/dependencies/intake.json`: reason, licence, maintenance, and
`windows_native: true` for a crate), the production npm licences, a CycloneDX SBOM from `Cargo.lock`, the SLO outputs (`attome slo generate
--check`, see [slo.md](slo.md)) and the Prometheus rules (`promtool check rules` and `promtool test
rules`; install Prometheus's `promtool`, or point `ATTOME_PROMTOOL` at it), the install time
(`attome init` into the empty database `ATTOME_INSTALL_DATABASE_URL` names, under ten minutes; not
measured when it is unset), the upgrade rehearsal (with `ATTOME_REHEARSAL_SERVER_URL`, a PostgreSQL URL
whose role may create databases: the previous release tag's own `attome init` builds its schema in a
throwaway `attomedb_test_rehearsal_<commit>` database, this commit's `attome init` upgrades it, and
the upgraded server must answer `/health/ready` within 120 seconds; the database and the tag's
worktree are removed afterwards; not run when the variable is unset or the checkout has no earlier
tag; with `--customer-tests <dir>` or `ATTOME_REHEARSAL_CUSTOMER_TESTS`, a folder kept outside the
repository with one subfolder per opted-in customer, each holding `tests.json` from
`GET /api/v1/admin/customer-tests/export` and optionally `config/` from `attome config pull`, every
customer then gets its own throwaway database with this commit's schema and server, a development
API key that lives only for that run, its configuration pushed and its tests imported and run; a
failed test the export marks blocking fails the step, any other failure is a line in
`target/release-gate/<commit>/upgrade-notes.md`; the step needs `curl` on the path), plus the web app with
`--web`, the browser suite with `--e2e` (every Playwright spec under `e2e/tests` in English and Arabic
on a desktop and a phone, axe on every built-in screen among them; needs `e2e/node_modules` and its
browsers) and, with `--reproducible`, two release builds whose `attome` binaries must hash the same
(`target/release-gate/repro.json`) and, with `--perf`, `attome perf compare`: the newest record in
`docs/perf-history/` against the previous release's on the same machine (record one with
`attome perf record --release <v>` after the load-test matrix; see that folder's README).

After the matrix, write the release's latency report: `node loadtest/scripts/latency-report.mjs
--version <v> --profile <p> --previous docs/evidence/latency-<previous>.json` writes
`docs/evidence/latency-<v>.md` (p50/p95/p99 per operation class and concurrency, the machine it ran
on and the data set, a p95 more than 10% slower than the previous release in bold) and the `.json`
the next release compares with. `--dry-run` prints it without writing.

Each run writes `target/release-gate/gate-<os>.json`: the commit, the OS, the toolchain and every
step's outcome. The `release-check` workflow does the same when started by hand and keeps the report as the `release-gate-<os>`
artifact of the run.

A failing step that must not block this release can be overridden only by a named person with a
reason of at least 20 characters; the step still runs and the report keeps its failure:

```sh
cargo run -p attome-release --target-dir target/gate -- --check --override tests="flaky mirror, tracked in issue 42" --by "Name"
```

`format` and `clippy` can never be overridden.

## 2. Bring the reports together

Copy the other machine's report (or the CI artifact) onto the machine that will tag, then:

```sh
cargo run -p attome-release -- import-report path/to/gate-linux.json
```

It refuses a report made from another commit.

## 3. Name breaking changes

If the API changed incompatibly since the previous tag, `CHANGELOG.md`'s `[Unreleased]` section
names every changed path under `### Breaking`; the gate's contract step refuses the release
otherwise. Move `[Unreleased]` under the new version's heading in the same commit as the version
bump.

## 4. Run the chaos suite

On the release candidate, run the chaos suite once against a test rig (never production):
`attome release --check --chaos` with `ATTOME_CHAOS_SUITE_ARGS` holding the rig's
`attome drill chaos suite` flags (the drill key and the services, see
[recovery drills](drills.md)). The step `chaos_suite` writes one signed report per fault to
`target/release-gate/chaos`; a fault that is not ok fails it, and a failed step blocks the tag.
`network-delay` and `ai-slow` need `--allow-net-admin` in those flags and a host where `tc` may run
(NET_ADMIN); without it they are left out.

Then scan the checkout once with trivy: `attome release --check --trivy` (trivy installed:
`winget install AquaSecurity.Trivy`, or the install script on Linux). The step `trivy_scan` runs
`trivy fs` over the repository for lockfile vulnerabilities, misconfigurations in `deploy/` and
secrets in any file, and fails on a CRITICAL or HIGH finding not waived in `.trivyignore.yaml`
(each entry with an owner and an `expired_at`, held by the `waivers` step). Its JSON is
`target/release-gate/scan/repository.json`. Attome ships no container image of its own, so there
is no image to scan (AC7-T3).

## 5. Check the restore drill

The newest restore drill must be ok and at most 7 days old ([recovery drills](drills.md#before-a-release-is-tagged)).
When it is not, run it again before tagging.

## 6. Tag

```sh
COSIGN_KEY=~/attome-release-key/cosign.key cargo run -p attome-release -- tag 2.0.0
```

It refuses unless the tracked tree is clean, `v2.0.0` does not exist yet, `[Unreleased]` in
`CHANGELOG.md` says something, and `gate-windows.json` and `gate-linux.json` are both present, both
from this commit and both green, and it signs each report with the release key and verifies it
against `deploy/cosign.pub` (`COSIGN_KEY` names the key; see [release signing](release-signing.md));
exit 3 names what is missing or failed. Then it sets `[workspace.package]
version` in `Cargo.toml`, moves `[Unreleased]` under `## [2.0.0] - <date>`, adds the release to
`docs/releases/stability.json`, commits `release: v2.0.0` and creates the annotated tag `v2.0.0`.
It never pushes: push the branch and the tag yourself once you are satisfied.

Pushing the tag builds nothing. `.github/workflows/release.yml`, started by hand on the tag, builds the web app and the `attome`
binary for Linux and Windows, packs each with the web app as `attome-<os>-x86_64.(tar.gz|zip)` plus
a `.sha256` file, signs each with cosign when the key secrets are set (AC7-T5; see [release
signing](release-signing.md)), and attaches them and their `.sig` files to the GitHub release of
the tag. The tag step itself also signs the SBOMs and writes and attests the SLSA provenance
(AC7-T6). Customers check a download with `attome verify` ([install guide](content/install.md#checking-a-download)). `scripts/install.sh` and
`scripts/install.ps1` download the latest of these, or the one `--version`/`-Version` names.

## 7. After the release

The stability ledger records what happened to each release:

```sh
cargo run -p attome-release -- stability add-defect 2.0.0 '#123'   # a defect that escaped into it
cargo run -p attome-release -- stability rollback 2.0.0              # it was rolled back
```
