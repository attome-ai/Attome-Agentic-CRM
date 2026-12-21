# First project checklist

For a first project on Attome for a customer: one server, a small team, run as a pilot. Each step
names the guide that has the detail. Tick them in order; the ones marked **before go-live** are
the ones that protect the customer's data.

## 1. Agree what the pilot is

- [ ] Write down, with the customer, the three to five things the pilot must do (for example:
      track leads to won deals, log calls and meetings, a weekly pipeline report). Anything else
      waits for after the pilot.
- [ ] Say plainly that it is a pilot of version 0.x: some things will need fixing, and you fix them.
- [ ] Agree who on their side reports problems, and how (one channel, one person).
- [ ] Agree where the data lives (their machine, or one you run for them) and who may reach it.
      `attome sovereignty report` lists every place a copy of the data lives and every outside
      service the configuration names; give them its output.

## 2. Install

- [ ] Use a tagged release, never a build from `main`: `--version <tag>` on the install script
      ([install guide](install.md)). Write the tag down.
- [ ] Check the download's checksum and signature ([install guide](install.md#checking-a-download)).
- [ ] Machine: at least 2 CPUs, 4 GB of memory and 20 GB of free disk (the Solo minimum), and a
      second disk (or a network share) for backups. How many users that serves is measured in
      `docs/perf-history/`; size up from those numbers, not a guess.
- [ ] Install with only the packs the pilot needs, for example `--pack crm --pack sales`. More can be
      added later; removing one is harder.
- [ ] HTTPS: give the server a certificate ([install guide](install.md#https-without-a-proxy)) or
      put it behind your reverse proxy. Turn on `auth.secure_cookies`.
- [ ] Sign in as the administrator with the one-time password `attome init --admin` printed, set
      up the authenticator app it asks for, keep the recovery codes somewhere safe, then replace
      the password (`POST /api/v1/auth/password` with `current_password` and `new_password`;
      every session ends and you sign in again).
- [ ] Run the first-run wizard (`/xrm/admin/first-run`): region (Saudi Arabia, UAE or Egypt),
      currency, VAT, language, time zone, calendar.
- [ ] `attome doctor` reports no failures; `attome status` shows the node ready.

## 3. Protect the data (before go-live)

- [ ] Backups are on by default every day at 02:00 UTC, keeping 7 ([backup guide](../backup.md)).
      Point `backup.dir` at the second disk or share, not the database's own disk.
- [ ] `attome backup now`, then `attome backup drill`: the drill must pass. Note how long the
      restore took; that is your answer to "how fast can you bring it back".
- [ ] Copy the backup folder off the machine at least weekly (or have the share do it).
- [ ] Keep `config.json` and its secrets somewhere safe and separate from the server: a restore
      needs them.
- [ ] Check the first nightly backup the next morning, and the monthly drill result in the admin
      console after the first of the month.

## 4. Set it up for them

- [ ] Fields, forms, views and dashboards: change them through the admin pages or the API, never
      with SQL on the database ([admin guide](admin.md)).
- [ ] Anything you build that you may reuse for another customer, build as a pack changeset, so it
      installs the same way next time ([packages](../packages.md)).
- [ ] Users: one account per person, the least role each needs. Turn on multi-factor sign-in for
      administrators.
- [ ] Import their existing data with a dry run first ([imports and exports](../imports-and-exports.md)),
      check the counts with them, then import for real.
- [ ] AI features: leave them off until the customer chooses a model provider and a budget; then
      set the budget before turning them on.
- [ ] Data enrichment: the free Saudi sources need their own connections (`wathq`,
      `national_address`); contact enrichment stays off unless the customer has a lawful basis
      for it ([enrichment](../enrichment.md)).

## 5. Go live

- [ ] A short session with their users: signing in, their daily screens, how to report a problem.
- [ ] The first week: look at `attome status` and the error log daily, and fix what they report
      quickly. Most problems show up in the first days of real use.
- [ ] Keep a list of every change you made for them, with the date, so the next customer's
      install is faster.

## 6. Upgrades

- [ ] Before any upgrade: `attome backup now`, and read the release notes in `CHANGELOG.md`.
- [ ] Follow the [upgrade guide](upgrade.md): `attome upgrade check`, then `rehearse` on a copy,
      then `apply`. `attome upgrade rollback` goes back if the new version misbehaves.
- [ ] Upgrade outside their working hours, and tell them first.

## 7. After the pilot

- [ ] Review the three to five goals from step 1 with the customer: met, partly met, not met.
- [ ] Turn what worked into a pack and a price for the next customer.
