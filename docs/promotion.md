# From a development deployment to production

Every change of configuration reaches a deployment one way: as a **changeset**, planned on that
deployment, checked, applied by its worker and kept in its ledger (`changeset_apply`). `attome
promote`, `attome config push`, a package install and an undo all end there.

## Move a change

1. `attome config pull --target dev --out config` writes the configuration as a folder: `bundle.json`
   and one file per form, page, flow and other object. It holds names, never ids. Commit it.
2. `attome promote --dir config --to prod` prints what would be added, changed and removed, what the
   target has that the folder does not, what blocks the change, and what an undo could not take
   back. It changes nothing.
3. `attome promote --dir config --to prod --copy prod-copy --yes --confirm-target prod` applies it to
   a masked copy first (`attome scratch create`), then to the target. Without `--copy` the summary
   says the change was not tested on a copy.

A production target is backed up by its own server first; the apply names that backup, and the
server checks that it is finished, recent and newer than the last change. The additions and
changes go in first (`expand`), then the removals (`contract`). Nothing is removed without
`--allow-retire`. The apply is refused when the target changed after the plan.

Blocking customer tests always run before an apply on the production profile. After it, the
command checks that the server is ready, that nothing is left to change, that each changed entity
can be read and that the customer tests pass. A failure is reported with the command that takes
the change back; nothing is undone on its own.

A change made on production itself that the folder does not have blocks a promotion that would
undo it. Pull it into the folder, or replace it with `--replace-local`.

What never travels: deployment settings, environment variable values, secrets, default record
shares and records. Reference records travel as `upsert_record` operations of a changeset file.

## Take a change back

`attome promote undo --to prod` shows the undo of the last change; `--changeset <id>` names another,
and `--yes` applies it. It is planned, backed up and applied like any other change.

- Each object returns to what it was, member by member. Changes made since to other parts stay.
- Where the same part was changed again, the undo is refused and names it; `--keep-later` leaves
  those as they are.
- A new entity or field that holds data refuses the undo; `--hide-data` removes it from view and
  keeps the data in the database.
- Values a data step or a type change replaced, and values of a deleted field, come back from the
  recovery archive unless they were edited since. The ones left alone are listed. The archive needs
  `metadata.recovery_archive_key_encryption_key` and keeps values for its retention period.
- A few effects stay, and the plan says which before anything is applied: new privileges (granted to
  nobody), a theme or default share that was replaced, records an operation added, and values a
  split wrote.

The routes are `POST /api/v1/admin/metadata/changesets/undo` and
`GET /api/v1/admin/metadata/changesets/undo/{changeset_id}`.

## A second approver

Off by default. Add `metadata.changeset_apply` to `approval.required_actions` and each phase waits for
another administrator; the requester cannot approve their own.

## Changesets as files

For work recorded as changesets (`metadata.changesets.mode: "required"`):

- `attome changeset pull --dir changesets` writes the closed ones, numbered after the last file.
- `attome changeset validate --dir changesets` checks shape, checksums and order without a server.
- `attome changeset adopt --dir changesets --yes` records them as applied where they were made.
- `attome changeset verify --dir changesets --target dev` applies them to an empty database and
  compares the result with the deployment, so a change missing from the repository is named.

A pipeline for a customer repository (GitHub Actions; `attome` is on the runner and `ATTOME_API_KEY`
is a secret of the protected `production` environment):

```yaml
on:
  pull_request:
  push:
    branches: [main]
jobs:
  check:
    if: github.event_name == 'pull_request'
    runs-on: [self-hosted, attome]
    steps:
      - uses: actions/checkout@v5
      - run: attome changeset validate --dir changesets
      - run: attome config plan --dir config --url "$STAGING_URL"
        env:
          STAGING_URL: ${{ vars.STAGING_URL }}
          ATTOME_API_KEY: ${{ secrets.STAGING_API_KEY }}
  release:
    if: github.event_name == 'push'
    environment: production
    runs-on: [self-hosted, attome]
    steps:
      - uses: actions/checkout@v5
      - run: attome config push --dir config --url "$PRODUCTION_URL" --yes
        env:
          PRODUCTION_URL: ${{ vars.PRODUCTION_URL }}
          ATTOME_API_KEY: ${{ secrets.ATTOME_API_KEY }}
```
