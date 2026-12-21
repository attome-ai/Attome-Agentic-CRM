# Upgrading the platform with `attome upgrade`

The checked, rehearsed and reversible upgrade from one release (N-1) to the next (N). The manual
steps (stop, replace, start) are in [the upgrade guide](../docs/content/upgrade.md); this procedure
does the same with a check before anything changes, a rehearsal on a copy, a restore point, verification
after the restart, and signed evidence.

The drill that proves it end to end is `.github/workflows/upgrade-drill.yml` (roadmap AB8-T10): it
installs a published release, upgrades it to the next version, rolls back, upgrades again, and
verifies every evidence file.

## What you need

- The new release's files from its release page: the archive, its `.sig` (cosign signature) and the
  signed release manifest. `cosign.pub` ships with every release; `attome verify` and `upgrade apply`
  check the new binary against it before running it.
- An administrator's API key in a file (`--admin-key-file`), and the API key of an account with no
  roles (`--no-role-key-file`): `apply` checks that such a key is refused after the upgrade. Make the
  no-role key once, signed in as that account; a key is only ever made by its owner's own session.
- `ops.drill_signing_key_path` set (`attome drill keygen --out <dir>`), and that key's public half in
  `ops.drill_public_keys`, so the evidence is signed and the deployment accepts it.
- A recent backup (`attome backup now`): the rehearsal restores it into a throwaway database.

## The restart command

`apply` and `rollback` start the binary they name through your `--restart` command, with
`ATTOME_BINARY` set to that binary. The command is split on spaces and never given to a shell.

**Linux (systemd, the package's `/usr/bin/attome`)**, as `/usr/local/sbin/attome-restart`:

```bash
#!/usr/bin/env bash
set -euo pipefail
systemctl stop attome
install -m 0755 "$ATTOME_BINARY" /usr/bin/attome
systemctl start attome
```

**Windows (the `attome` service, `%ProgramFiles%\Attome`)**, as `C:\ProgramData\Attome\restart.ps1`,
passed as `--restart "powershell -NoProfile -File C:\ProgramData\Attome\restart.ps1"`:

```powershell
$ErrorActionPreference = 'Stop'
Stop-Service attome
Copy-Item -Force $env:ATTOME_BINARY "$env:ProgramFiles\Attome\attome.exe"
Start-Service attome
```

Keep the previous release's binary where it is (`apply` records its path): `rollback` starts it again.

## Steps

Run them as the service's account, with the installed (N-1) `attome` unless noted.

1. **Check.** `attome upgrade check --manifest manifest.signed.json` verifies the manifest's signature
   with the release keys the binary carries, the version path (`min_from_version`, how many minor
   versions it may skip), free disk space, and the configuration. A failing check stops here.
2. **Rehearse.** `attome upgrade rehearse --manifest manifest.signed.json --old-binary <N-1> --new-binary
   <N> --admin-key-file admin.key --key <drill key> --out <dir> --base-url <url>` restores the newest
   backup into a throwaway database, migrates it with N, boots N on it and reads records and runs the
   customer tests, then boots N-1 on the migrated copy (`old_binary_against_new_schema`, the rolling
   upgrade case). It writes `rehearsal-<version>.json` and signed Upgrade evidence, and drops the copy.
3. **Apply.** `attome upgrade apply --manifest manifest.signed.json --new-binary <N> --restart <command>
   --ready-url <url>/health/ready --base-url <url> --admin-key-file admin.key --no-role-key-file
   no-role.key --evidence-dir <dir> --rehearsal <dir>/rehearsal-<version>.json --yes` checks N's
   signature, names a restore point, migrates, restarts, and verifies: the migration ledger, the audit
   chain, a first page of up to 50 entities, sealed values, metadata drift, and that the no-role key is
   refused. The signed report is stored on the deployment; the upgrade is `verified` or `failed` on the
   Upgrades page.
4. **Roll back if needed**, inside the hold period (before any contract SQL has run): run with N,
   `attome upgrade rollback --to <N-1 version> --restart <command> --yes` starts the recorded N-1
   binary again. Migrations only add while the hold period lasts, so N-1 runs on the upgraded schema.
5. **Contract** after the hold period: `attome upgrade contract --manifest manifest.signed.json --dir
   <dir> --yes` runs the release's held-back removals. Nothing else runs them, and after this the
   rollback is a restore (`attome restore`).

Check any evidence file with `attome drill verify <file> --public-key <drill-signing.pub>`; it prints
`signature ok` and each check.

## Release side

A release ships `manifest.signed.json`, signed with the release key: `attome upgrade sign-manifest --in
manifest.json --key <seed file> --out manifest.signed.json`. The key's private half is only the
`RELEASE_MANIFEST_KEY` GitHub Actions secret; its public half is in `crates/apps/attome/src/release_keys.rs`
(current and next slot, for rotation). The release files are cosign-signed by `release.yml` with
`COSIGN_KEY_PEM`; `deploy/cosign.pub` is its public key.
