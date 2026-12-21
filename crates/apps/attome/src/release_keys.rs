//! AB8-T1: the public keys this binary trusts to sign a release manifest
//! (`attome_ops::release_manifest::verify_manifest`). Two slots, current
//! and next, so the release key can rotate: a release signed with the next
//! key is accepted by binaries that already carry it.
//!
//! The private halves exist only as the GitHub Actions secrets
//! `RELEASE_MANIFEST_KEY` (current) and `RELEASE_MANIFEST_NEXT_KEY` (next),
//! generated 2026-12-21 with the owner's approval; a release workflow signs
//! with them (`attome upgrade sign-manifest`). To rotate: sign with the next
//! key, put a new next key in the second slot, retire the first.

/// Base64 Ed25519 public keys: the current release key, then the next.
pub const RELEASE_PUBLIC_KEYS: &[&str] = &[
    "uvGXQiDajnS1q2Qn+qgKwsf03gnxrbGfR1e9HA/qMdE=",
    "YgqtJcYDkPbjW4p1oMxdAscfUbiManpKggfSXzK3FWE=",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_slot_holds_a_valid_key() {
        assert_eq!(RELEASE_PUBLIC_KEYS.len(), 2, "current and next");
        for key in RELEASE_PUBLIC_KEYS {
            assert!(
                attome_ops::evidence::verifying_key(key).is_ok(),
                "{key} is not an Ed25519 public key"
            );
        }
    }
}
