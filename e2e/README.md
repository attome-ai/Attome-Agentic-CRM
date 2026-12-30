# End-to-end tests

Playwright tests that run the web app in a real browser, in English and Arabic, on a desktop and a
phone.

```
npm ci
npx playwright install chromium
npx playwright test
```

The config starts the web app on port 4199, or uses one already running there. That may also be the built
app (`web/dist/attome-website/browser`) on any small file server that answers an unknown address with
`index.html`: it needs far less memory than the dev server.

`live-screens.spec.ts` is the one browser run against the real server and its built web app rather than
a stand-in, so it sees what only the two together show: the server's content security policy, and
pages that go blank a few seconds after sign-in. It fails on any policy violation, script error or
empty page. The time-to-CRM workflow runs it; to run it against a deployment of your own:

```
ATTOME_URL=http://127.0.0.1:7865 ATTOME_ADMIN_EMAIL=... ATTOME_ADMIN_PASSWORD=... \
  ATTOME_STORAGE_STATE=/tmp/live-session.json node first-admin-key.mjs > /dev/null
ATTOME_E2E_URL=http://127.0.0.1:7865 ATTOME_STORAGE_STATE=/tmp/live-session.json \
  npx playwright test -c live.config.ts
```

The deployment needs the `crm`, `sales` and `field-service` packs (`attome init
--pack field-service` brings all three): the specs open their records, and `--app all` alone installs no pack. The state file is a signed-in administrator's session: delete it afterwards.

The specs under `tests/mobile` run only in the `phone` project (a Pixel 7): the record list as cards,
a swipe that completes a task, and the Arabic phone layout right to left, with axe on the cards
(`npx playwright test --project=phone`). `tests/mobile/offline/offline-sync.spec.ts` runs the app as the
phone shell does (a Capacitor bridge stand-in, so it registers the device and syncs) and takes the
network away under it: an edit made offline syncs on reconnect, a clash shows both values, and a
record the person lost access to leaves the device.

`tests/accessibility.spec.ts` runs axe (WCAG 2.2 A and AA) on the public pages and on every built-in
screen behind sign-in, in every project: the screens are read from the route tree itself
(`helpers/xrm-routes.ts` walks `web/src/app/xrm-shell.routes.ts`), so a new screen is checked without
being listed. They run over the API mock, for a person with every right. The mock answers in the shapes of
`openapi.json` with nothing in them (`helpers/api-shapes.ts`); a screen that needs something real to show
gets it in `helpers/samples.ts`.

`tests/every-page.spec.ts` opens the same screens and checks what holds for all of them: one title, at most
one main button, words instead of text keys, nothing that scrolls sideways or goes on loading, no script
error. Then the server fails every request, and the screen has to say so: a list that says "Nothing here
yet" when it could not be loaded is a fault.

`tests/journey-*.spec.ts` are journeys that change data: signing in (a wrong password, then the
second factor), a contact created, edited, deleted and brought back, in English, Arabic and at phone size; a
list's views, sort and filter; and an approval request approved, rejected, refused to its
own requester, and reached from an emailed link; a portal customer signing in, accepting the
terms and submitting a request; and a record form at phone width with no horizontal scroll. Their
API is `helpers/journey-api.ts`, a stateful stand-in: each spec answers the calls it cares about
from its own state (a signed-in flag, an in-memory record store with the server's wire shapes) and
checks what the screens sent, such as the `If-Match` row version of an edit
(`helpers/contact-store.ts` is the contact store the record journeys share). Like the mock, it
proves the browser side, not the server.

`tests/rtl-screens.spec.ts` compares the built-in screens, in English and in Arabic, with their
screenshot baselines (`tests/rtl-screens.spec.ts-snapshots/`, one per desktop project). The first
run, or a change meant to move a screen, makes them: `npx playwright test rtl-screens.spec.ts
--update-snapshots`; commit the images. After that a screen that moves by more than 1% of its
pixels fails.

## Core Web Vitals

`npm --prefix ../web run build`, then `npx playwright test -c perf.config.ts`, measures the production
build, served gzipped by `perf/serve.mjs` (the dev server is far larger, so it would say nothing).
It opens the record list, a record form and a dashboard over a
throttled "Fast 3G" link with a 4x slower CPU, against the API mock, and fails a screen whose
largest content paints after 2.5 s (LCP) or whose interaction takes over 200 ms (INP). The numbers
go to `perf/results.json`, each screen's with a `trace`: the element that painted last, the first
contentful paint, and every file fetched before the LCP with its start, end and bytes, so a slow
screen shows which chain of chunks and API calls it waited on. Build with `npm --prefix ../web run build -- --stats-json` and `node perf/explain.mjs` names what each of those chunks holds (its biggest source modules) and what it imports; the `web-vitals` workflow prints both on every push to `web/`. The release gate runs it with `attome release --check --web-vitals` and
keeps the numbers as `target/release-gate/web-vitals.json`; the bundle budgets stay in
`web/angular.json`, which every build checks.

## Time to a working CRM

`npx playwright test -c time-to-crm.config.ts` walks a new customer's first hour against a live
deployment: install (until `/health/ready` answers; set `ATTOME_E2E_INSTALL_STARTED` to the
installer's start in epoch milliseconds to count the install itself), the first-run country,
describing an app (`model.app.plan`), drafting a model from a spreadsheet (`model.from_files`) and
making its build calls, importing the sheet and opening the records. Point it at the deployment
with `ATTOME_E2E_URL` and an administrator's `ATTOME_E2E_AUTH` header value (`ApiKey <id>:<secret>`);
without the URL it is skipped. Run the deployment on the fake model so the answers are
deterministic. Each step's time, and the model's share of it, goes to `results/time-to-crm.json`;
the run fails above 60 minutes in all, model latency excluded.

The `time-to-crm` workflow (`.github/workflows/time-to-crm.yml`, started by hand) runs
it on a real install: it builds `attome`, runs `attome init --admin` against a fresh PostgreSQL,
points the AI at `fake-model.mjs` (an OpenAI-compatible server with fixed answers for the
draft, plan and labelling prompts), signs in with the printed one-time password, makes an API
key and runs the spec. The results file is kept as the `time-to-crm` artifact.
