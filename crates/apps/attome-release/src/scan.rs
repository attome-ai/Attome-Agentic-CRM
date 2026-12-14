//! AC7-T3: the trivy scan step `trivy_scan` (`attome release --check --trivy`).
//!
//! The plan scanned two container images. v2 ships no container image of its
//! own (the release is the `attome` binary, the Windows installer and the
//! deb/rpm packages, V2-D471), so the step scans what a release is built
//! from instead: the checkout. One `trivy fs` run covers
//!
//! - vulnerabilities in every lockfile (`Cargo.lock`, the npm lockfiles),
//!   beside `cargo deny` and `npm audit`, from a second advisory source;
//! - misconfigurations in the deployment files (`deploy/`: the Helm chart,
//!   the drill host and RPA browser Dockerfiles, the HA compose files);
//! - secrets in every file, the release-time twin of the scan before a push.
//!
//! It fails on any CRITICAL or HIGH finding not waived in
//! `.trivyignore.yaml` (whose entries the `waivers` step holds to an owner and
//! an `expired_at`), and writes trivy's JSON to
//! `target/release-gate/scan/repository.json` for the release notes. Without
//! trivy installed the step fails with an install hint: it never passes
//! silently.

use std::path::Path;
use std::process::Command;

/// Where the JSON report is written, from the workspace root.
pub const REPORT: &str = "target/release-gate/scan/repository.json";

/// The waiver file trivy reads, when it exists.
pub const IGNORE_FILE: &str = ".trivyignore.yaml";

/// Build output and installed packages: not the release's sources.
const SKIP_DIRS: [&str; 4] = [".git", "target", "web/node_modules", "e2e/node_modules"];

/// The `trivy` arguments, from the workspace root.
pub fn args(ignore_file: bool) -> Vec<String> {
    let mut out: Vec<&str> = vec![
        "fs",
        "--scanners",
        "vuln,secret,misconfig",
        "--severity",
        "CRITICAL,HIGH",
        "--exit-code",
        "1",
        "--format",
        "json",
        "--output",
        REPORT,
    ];
    for dir in SKIP_DIRS {
        out.push("--skip-dirs");
        out.push(dir);
    }
    if ignore_file {
        out.push("--ignorefile");
        out.push(IGNORE_FILE);
    }
    out.push(".");
    out.into_iter().map(str::to_owned).collect()
}

/// The step: scan the checkout, fail on an unwaived CRITICAL or HIGH.
pub fn step(root: &Path) -> Result<(), String> {
    let installed = Command::new("trivy")
        .arg("--version")
        .output()
        .is_ok_and(|out| out.status.success());
    if !installed {
        return Err(
            "trivy is not installed: `winget install AquaSecurity.Trivy` on Windows, \
             the install script at https://trivy.dev on Linux"
                .to_owned(),
        );
    }
    let dir = root.join("target").join("release-gate").join("scan");
    std::fs::create_dir_all(&dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    let status = Command::new("trivy")
        .args(args(root.join(IGNORE_FILE).exists()))
        .current_dir(root)
        .status()
        .map_err(|error| format!("could not start trivy: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!(
            "trivy found CRITICAL or HIGH findings (or failed, {status}); read {REPORT}, then \
             fix them or waive each in {IGNORE_FILE} with an owner and an expired_at"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_scan_fails_on_unwaived_critical_or_high() {
        let plain = args(false);
        let at = |flag: &str| {
            plain
                .iter()
                .position(|a| a == flag)
                .map(|i| plain[i + 1].as_str())
        };
        assert_eq!(plain[0], "fs");
        assert_eq!(at("--severity"), Some("CRITICAL,HIGH"));
        assert_eq!(at("--exit-code"), Some("1"));
        assert_eq!(at("--output"), Some(REPORT));
        assert!(at("--scanners").is_some_and(|s| s.contains("secret") && s.contains("vuln")));
        assert!(!plain.iter().any(|a| a == "--ignorefile"));
        assert_eq!(plain.last().map(String::as_str), Some("."));

        let waived = args(true);
        let i = waived.iter().position(|a| a == "--ignorefile").unwrap();
        assert_eq!(waived[i + 1], IGNORE_FILE);
        assert_eq!(waived.last().map(String::as_str), Some("."));
    }
}
