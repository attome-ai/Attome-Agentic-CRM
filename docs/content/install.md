# Install guide

Attome is one program, `attome` (`attome.exe` on Windows), plus its web app, and a PostgreSQL 18
database with the `pgvector` extension. A single server (Solo) needs nothing else: its caches, rate
limits and coordination live in process memory, and `attome init` keeps uploaded files in a `files`
folder beside the configuration (`storage.backend` `local`). Redis or Dragonfly and an object store
are optional and only needed for several servers; a virus scanner only to scan uploads.

Minimum for Solo: 2 CPUs, 4 GB of memory and 20 GB of free disk. `attome init` checks these and
refuses to install with less than 5 GB of free disk.

## Linux

One command installs the latest release as a systemd service. With no `--database-url` it also
installs PostgreSQL 18 with pgvector from the PostgreSQL project's own repository (Debian, Ubuntu,
RHEL, Rocky, Alma and Fedora):

```sh
curl -fsSL https://raw.githubusercontent.com/attome-ai/Attome-Agentic-CRM/main/scripts/install.sh \
  | sudo sh -s -- --admin you@example.com
```

Options: `--database-url <url>` to use an existing database, `--version <tag>` for a release other
than the latest, `--port <n>` (default 7865), `--prefix <dir>` (default `/opt/attome`) and
`--packs <a,b>` (default `crm`; an empty list installs none).

The program goes to `/opt/attome`, its configuration to `/var/lib/attome/config.json`.

## Windows

From an elevated PowerShell, against an existing PostgreSQL 18 database:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/attome-ai/Attome-Agentic-CRM/main/scripts/install.ps1))) `
    -DatabaseUrl 'postgres://attome_owner:secret@127.0.0.1:5432/attome' -Admin you@example.com
```

pgvector publishes no Windows installer, so the database must be ready first: a role with
`CREATEROLE` owns the database, and a superuser has run

```sql
CREATE EXTENSION vector;
CREATE EXTENSION pg_trgm;
CREATE EXTENSION pgcrypto;
```

The program goes to `%ProgramFiles%\Attome`, its configuration to `%ProgramData%\Attome\config.json`,
and it runs as a Windows service. `-Packs crm,sales` chooses packs as on Linux.

## Running PostgreSQL in Docker

Attome itself runs natively, but its database may run in Docker (Docker Desktop on Windows), which
is the easiest way to get pgvector on Windows:

```sh
docker run -d --name attome-db -p 5432:5432 \
  -e POSTGRES_USER=attome_owner -e POSTGRES_PASSWORD=secret -e POSTGRES_DB=attome \
  -v attome-db:/var/lib/postgresql pgvector/pgvector:pg18
docker exec attome-db psql -U attome_owner -d attome \
  -c "CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm; CREATE EXTENSION IF NOT EXISTS pgcrypto;"
```

Then install with `--database-url postgres://attome_owner:secret@127.0.0.1:5432/attome`. Keep the
volume (`attome-db`) on a disk that is backed up.

## After the install

The server and the web app answer on `http://localhost:7865/`. Sign in with the administrator's
email and the one-time password the install printed, then:

1. Set the deployment up for its country: the first-run wizard (`/xrm/admin/first-run`) installs the
   region preset (currency, VAT rates, ID formats, business week, holidays) and sets the language,
   time zone and calendar.
2. Check the server: `attome status` shows each node's version and readiness; `attome doctor` checks
   the configuration and dependencies and says what to do about each failure.
3. Plan backups: see the [backup guide](../backup.md); `attome backup now` writes one,
   `attome backup drill` proves one restores.
4. Read the [admin guide](admin.md).
5. Running it for a customer? Work through the [first project checklist](first-project.md).

## HTTPS without a proxy

A single server can serve HTTPS itself (HTTP/2, falling back to HTTP/1.1), so no reverse proxy is
needed in front of it. Point it at a certificate chain and its private key, both PEM files:

```json
"app": {
  "tls": {
    "enabled": true,
    "cert_path": "/etc/attome/tls/fullchain.pem",
    "key_path": "/etc/attome/tls/privkey.pem",
    "min_version": "1.2"
  }
}
```

- `min_version` is `"1.2"` (the default) or `"1.3"`.
- The server refuses to start, naming the setting, when a file is missing or unreadable.
- A renewed certificate is picked up without a restart: the files are read again every twelve
  hours, and at once on `SIGHUP` (Linux). A file that no longer loads keeps the current certificate
  in use and logs an error.
- Plain HTTP is not answered on the HTTPS port. Set `app.public_frontend_url` to the `https://`
  address, and turn on `auth.secure_cookies`.

## By hand

`attome init` does what the scripts do, on a machine where the binary is already in place:

```sh
attome init --database-url postgres://postgres:secret@localhost:5432/attome   # writes config.json, applies the schema
attome serve --bootstrap-admin you@example.com                               # once: the first administrator
attome service install --dir /var/lib/attome                                 # a systemd unit or a Windows service
```

A new deployment starts with the smallest set of modules: the platform basics (records, people,
flows, audit, notifications, search, reports, documents, views and dashboards) and the app it is
for, `--app sales` (the default), `--app service` or `--app both`, plus whatever its `--pack`s
need. Turn more on later in Module Management; `--app all` starts with every module.
Module Management (`/xrm/admin/license/modules`) shows each module's version, the modules it needs, and how
many people changed its records in the last 30 days (from the audit log). A module that a switched-on
module needs cannot be switched off until that one is off; the page names it, and the server refuses
such a configuration too.

`attome service install --dry-run` prints the steps without doing them. `attome sovereignty report`
lists where copies of the data live and every outside destination the configuration names.

## Packages

Each release also ships as an operating system package, with the same files as the archive
(U1-T2). None of them starts anything on install: run `attome init` afterwards, as with the archive.

| System | File | Installs to |
|---|---|---|
| Windows | `attome-windows-x86_64.msi` (signed with Authenticode when the release has a certificate) | `C:\Program Files\Attome`, added to the system `PATH` |
| Windows (winget) | `attome-winget-manifests.zip` holds the manifests submitted to winget as `Attome.Attome` | as the MSI |
| Debian, Ubuntu | `attome-linux-amd64.deb` (`sudo apt install ./attome-linux-amd64.deb`) | `/usr/bin/attome`, `/usr/share/attome` |
| RHEL, Fedora | `attome-linux-x86_64.rpm` (`sudo dnf install ./attome-linux-x86_64.rpm`) | `/usr/bin/attome`, `/usr/share/attome` |

Each file has a `.sha256` beside it on the release page, and a signature; check it before installing
([Checking a download](#checking-a-download)).

## Checking a download

Every release file is signed with Attome's release key: `<file>.sig` sits beside it on the release
page, with `cosign.pub`, the public key. Checking one needs
[cosign](https://docs.sigstore.dev/cosign/system_config/installation/) installed (one program, on
Windows `cosign-windows-amd64.exe` renamed to `cosign.exe` on the `PATH`); nothing is sent anywhere.
With `attome` at hand:

```sh
attome verify file attome-linux-x86_64.tar.gz --key cosign.pub
```

`attome verify` runs cosign for you; without cosign it answers "cannot run cosign" and exit code 5.
Before you have `attome`, run cosign directly:

```sh
cosign verify-blob --insecure-ignore-tlog=true --key cosign.pub \
  --signature attome-linux-x86_64.tar.gz.sig attome-linux-x86_64.tar.gz
```

On Windows, `attome verify file` also checks the MSI's Authenticode signature. On a machine without
internet, copy the release files and their `.sig` files into one folder and run `attome verify dir
<folder> --key cosign.pub`, which checks each of them. Exit code 0 means verified; 5 means a file is
unsigned or was changed after signing: do not install it.

Each signed file also has a SLSA provenance attestation, `<file>.slsa.intoto.jsonl`, saying which
commit and tag it was built from:

```sh
cosign verify-blob-attestation --insecure-ignore-tlog=true --key cosign.pub \
  --type slsaprovenance1 --signature attome-linux-x86_64.tar.gz.slsa.intoto.jsonl \
  attome-linux-x86_64.tar.gz
```

`attome upgrade apply` checks the new binary the same way before it runs it. If you must install a
file that cannot be verified (one you built yourself from the tag, say), add `--allow-unsigned
--reason "<why you trust it>"`; the run goes on and the reason is written to `attome-overrides.log`
beside the program, for your auditors.

