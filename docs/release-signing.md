# Release signing

`attome-release tag <version>` signs each operating system's gate report
(`target/release-gate/gate-<os>.json`) with the release key and verifies the
signature before it tags (roadmap AC4-T9, D-673). A missing key, a key inside
the repository, a failed signature or a failed verification refuses the tag
with exit 3. Signing uses cosign 2.x and never contacts a transparency log, so
signing and verifying work offline.

## The keys

The release keys were generated on 2026-12-21 with the owner's approval (V2-D1984). Their private
halves exist only as GitHub Actions secrets of the Attome repository, so only a workflow there can
sign; none is in the repository, an image or a backup of the working tree.

| Key | Private half (secret) | Public half | Signs |
|---|---|---|---|
| cosign release key | `COSIGN_KEY_PEM` (encrypted), `COSIGN_PASSWORD` | `deploy/cosign.pub` | the release files (`release.yml`), gate reports |
| release manifest key, current | `RELEASE_MANIFEST_KEY` (base64 Ed25519 seed) | first of `RELEASE_PUBLIC_KEYS` (`crates/apps/attome/src/release_keys.rs`); `PLATFORM_RELEASE_KEY` | release manifests (`attome upgrade sign-manifest`), the platform's packages (`attome package build --key`) |
| release manifest key, next | `RELEASE_MANIFEST_NEXT_KEY` | second of `RELEASE_PUBLIC_KEYS` | nothing yet: the rotation slot |

Whoever can change the repository's secrets or its workflows can sign a release, so keep that access
to the owner. To rotate the manifest key: sign with the next key, generate a new next key into the
second slot and its secret, and retire the first. To rotate cosign: `cosign generate-key-pair`, replace
`deploy/cosign.pub` and both secrets in the same change; releases signed before keep their own
`cosign.pub` on their release page.

A signer outside GitHub (`attome-release tag` on a release machine, below) exports the key to a file
for the run only:

## Tagging

```sh
export COSIGN_KEY=~/attome-release-key/cosign.key   # PowerShell: $env:COSIGN_KEY = "..."
attome-release tag 1.4.0                            # cosign asks for the key's password
```

Each report gets a `.sig` beside it: `target/release-gate/gate-windows.json.sig`
and `gate-linux.json.sig`. Anyone can check one offline:

```sh
cosign verify-blob --insecure-ignore-tlog=true --key deploy/cosign.pub \
  --signature gate-windows.json.sig gate-windows.json
```

`Verified OK` means the report is the one the release machine signed.

## The release manifest

Each release also ships a signed manifest (`attome-release-manifest/v1`, AB8-T1;
`schemas/attome-release-manifest-v1.schema.json`): the versions it upgrades from, whether the
upgrade pauses writes and for how long, the features it removes and how to check for them, the
contract SQL it runs later, the digest of every artifact and the impact per module in English and
Arabic. It is signed with an Ed25519 release key (a 32-byte seed, kept like `cosign.key`), and the
binary trusts the public keys in `crates/apps/attome/src/release_keys.rs`: two slots, the current
key and the next, so the key can rotate. The slots hold placeholders whose private halves were
never kept; put the real public keys there before the first release that ships a manifest.
`attome_ops::release_manifest::verify_manifest` refuses an unsigned or altered manifest and one
signed by a key not listed.

`attome upgrade sign-manifest --in <file> --key <seed> --out <file>` signs a manifest, and `attome
upgrade check --manifest <file>` checks a deployment against it before an upgrade. A deprecated
feature's `how_to_check` of `uses_table:<table>` fails the check when that table holds a row; any
other value is a warning to look by hand.

## A lost or leaked key

Make a new key pair as above, commit the new `deploy/cosign.pub`, and say in
the next release's notes that the old key is revoked and from which version
the new one signs.

## What is signed (AC7-T5)

v2 ships binaries and installers, not container images (V2-D471), so nothing is signed as an image.

- **At the tag** (`attome release tag`, on the maintainer's machine): the two gate reports, the SBOMs
  the gate wrote (`sbom-rust.cdx.json`, `sbom-web.cdx.json`) and the release binary if this machine
  built one, each with `cosign sign-blob` into `<file>.sig` and verified against `deploy/cosign.pub`.
- **In the release workflow**: every published archive and package (`.tar.gz`, `.zip`, `.msi`,
  `.deb`, `.rpm`) is signed the same way and its `.sig` published beside it, when the repository
  secrets `COSIGN_KEY_PEM` (the encrypted private key) and `COSIGN_PASSWORD` are set; otherwise the
  release is published unsigned with a warning. Putting the key in a CI secret is the owner's custody
  decision (D-673); keeping it offline means signing the downloaded files at the tag instead.
- **The MSI** is also signed with Authenticode when `AUTHENTICODE_PFX` is set (U1-T2); until a
  certificate is bought, Windows shows it as from an unknown publisher.

Verify a download: `cosign verify-blob --insecure-ignore-tlog=true --key cosign.pub --signature
<file>.sig <file>`.

## Provenance (AC7-T6)

After signing, the tag writes `target/release-gate/provenance.json`, a SLSA v1 provenance predicate:
the builder (the machine's name and operating system), the source (tag and commit), `Cargo.lock` and
`web/package-lock.json` by SHA-256, and the gate reports' SHA-256s. Every signed file is attested
with it (`cosign attest-blob --type slsaprovenance1`, into `<file>.slsa.intoto.jsonl`), and a release
binary also with the Rust SBOM (`--type cyclonedx`, into `<file>.sbom.intoto.jsonl`). Check one with
`cosign verify-blob-attestation --insecure-ignore-tlog=true --key cosign.pub --type slsaprovenance1
--signature <file>.slsa.intoto.jsonl <file>`.

## Checking a file before installing it (AC7-T8)

`attome verify file <path>` checks `<path>.sig` against the release public key offline, and on
Windows an `.msi`'s Authenticode signature too; `attome verify dir <path>` checks every signed file
in a folder copied to an air-gapped machine. It exits 0 when verified and 5 when a file is unsigned,
altered or cannot be checked. `attome upgrade apply` runs the same check on `--new-binary` before
anything runs it. To go ahead with a file that cannot be verified (a binary built locally from the
tag, say), pass `--allow-unsigned --reason "<at least 20 characters>"`: the run goes on, and the
time, the user, the file and the reason are appended to `attome-overrides.log` beside the installed
binary.

The public key is `--key <path>`, else `cosign.pub` beside the installed binary, else the
repository's `deploy/cosign.pub`. It will be built into `attome` once the release key pair exists;
until then a build never carries a placeholder key.

