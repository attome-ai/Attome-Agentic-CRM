//! One module per `attome` subcommand, each with a `run` entry point.

pub mod ai_pack;
/// AB8-T2: `attome upgrade check|sign-manifest`.
pub mod app_cmd;
pub mod audit_chainer;
pub mod bundle_offline;
/// Recorded changesets as files in the repository.
pub mod changeset_cmd;
pub mod changeset_replay;
/// AB9-T2: `attome drill chaos run`, a catalogue fault injected and undone.
pub mod chaos;
/// AB9-T3: the steady state around a chaos fault.
pub mod chaos_steady;
/// AB9-T4: `attome drill chaos suite`, every fault in turn, one signed report each.
pub mod chaos_suite;
/// U2-T1: `attome cluster plan`, a deployment profile's files.
pub mod cluster;
/// U3-T1: `attome cluster create|expand`, a profile installed over SSH.
pub mod cluster_ssh;
/// T6-T4: `attome flags list|get|set|off-now`.
pub mod config_cmd;
/// T4-T4: `attome data query|export|import`.
pub mod data;
/// AE2-T2: `attome dev`, rebuilding and uploading an extension as it changes.
pub mod dev;
/// T3-T4: `attome dev` on a component project.
pub mod dev_component;
/// AB4-T3: drill keys, evidence verification and readiness.
pub mod drill;
/// AB4-T8: `attome drill agent`, the drill host's polling mode.
pub mod drill_agent;
/// AB3-T9: side-copy compare and copy-back through the API.
pub mod drill_copy_back;
/// AB3-T5: the recovery credential guard of `--immutable-only`.
pub mod drill_immutable;
/// AB3-T3: `attome drill recover`, part 1 of a disaster recovery.
pub mod drill_recover;
/// AB3-T4: `attome drill recover --continue`, part 2 of a disaster recovery.
pub mod drill_recover_finish;
/// AB4-T4: `attome drill restore` on the daily pg_dump archive.
pub mod drill_restore;
/// M17-T4: an extension's dependencies against the RustSec advisories.
pub mod extension_scan;
pub mod flags;
pub mod healthcheck;
pub mod init;
/// T4-T1: `attome login`, `logout` and `targets` (the device grant).
pub mod login;
pub mod migrate;
pub mod model_files;
/// T3-T4: `attome new component`, a custom component project.
pub mod new_component;
pub mod new_extension;
/// T4-T5: `--json`, write confirmation and shell completions.
pub mod output;
/// T8-T4: build, publish and install packages.
pub mod package;
/// F9-T8: `attome partner portal-roles`.
pub mod partner_cmd;
pub mod preflight;
pub mod promote;
/// Taking an applied change back.
pub mod promote_undo;
pub mod release;
pub mod runbook;
pub mod secrets;
pub mod service;
pub mod settings;
pub mod sizing;
/// AB1-T1: availability probes and the monthly SLA report.
pub mod sla_report;
pub mod sovereignty;
pub mod status;
pub mod status_page;
pub mod storage_migrate;
/// AB7-T4: zero-downtime restarts over one inherited socket.
pub mod supervise;
/// U8-T1: rolling upgrade with a canary and automatic stop.
pub mod upgrade;
pub mod upgrade_apply;
pub mod upgrade_check;
/// AB8-T4: `attome upgrade rehearse`, an upgrade tried on a restored copy.
pub mod upgrade_rehearse;
/// AC7-T8: offline verification of a release file before install or upgrade.
pub mod verify;
pub mod verify_audit_chain;
pub mod worker;
/// T4-T3: `attome workspace list|create|switch|preview|publish|refresh|rollback`.
pub mod workspace;
