//! `/api/v1/admin/packages/…`: installing, upgrading and uninstalling a
//! package (T8). A package's bundle becomes one changeset holding only what
//! differs here, so an install has the same plan, gates, ledger and undo as
//! every other change to a deployment's configuration.
//!
//! | route | does |
//! |---|---|
//! | `GET  /api/v1/admin/packages` | the installed packages |
//! | `POST /api/v1/admin/packages/preview` | T8-T2: check and plan an install |
//! | `POST /api/v1/admin/packages/install` | apply a planned install or upgrade |
//! | `POST /api/v1/admin/packages/upgrade` | T8-T3: merge a newer version three ways and plan it |
//! | `GET  /api/v1/admin/packages/{id}/drift` | T8-T3: managed parts changed outside the package |
//! | `POST /api/v1/admin/packages/{id}/uninstall` | T8-T3: unlock, and keep, export or remove its objects |

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::EngineState;
use attome_server::authz::{Admin, Authorized};
use attome_server::security::SecurityContext;
use attome_types::{AppError, ErrorResponse, OnePageQuery, PageWindow, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use super::export::export_bundle;
use super::install_preview::{InstallPreview, install_preview};
use super::model::Bundle;
use super::package::{self, Manifest, Package, PackageLock, PackageMode, Trust};
use super::plan::{PlanEntry, PlanOptions, plan_bundle};
use crate::changeset::apply_routes::{ApplyChangesetsAccepted, ApplyChangesetsBody, gated_apply};
use crate::changeset::ledger::{ApplyPhase, ApplySource};
use crate::changeset::plan::{self, ChangesetPlan, PlanContext};
use crate::changeset::promotion::plan_configuration;

/// The scope (of the project layer) package changesets are numbered in.
pub const PACKAGE_SCOPE: &str = "packages";

/// T8-T2: the setting naming the publishers whose packages this deployment
/// installs, each with its Ed25519 public key (base64).
pub const TRUSTED_PUBLISHERS_SETTING: &str = "packages.trusted_publishers";

/// The trusted `(publisher, key)` pairs from [`TRUSTED_PUBLISHERS_SETTING`],
/// and (S13-T1) each configured partner catalogue's publisher and key.
pub(super) fn trusted_publishers(state: &EngineState) -> Vec<(String, String)> {
    let partners = super::catalogue::partners(state)
        .into_iter()
        .map(|p| (p.publisher, p.key));
    let Some(descriptor) = attome_core::setting_registry().get(TRUSTED_PUBLISHERS_SETTING) else {
        return partners.collect();
    };
    let (value, _) = state.settings.load().resolve(descriptor, None, None);
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            Some((
                entry.get("publisher")?.as_str()?.to_owned(),
                entry.get("key")?.as_str()?.to_owned(),
            ))
        })
        .chain(partners)
        .collect()
}

/// A planned install, not applied yet.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct PackagePlan {
    /// What `POST /api/v1/admin/packages/install` takes.
    pub install_id: Uuid,
    /// The changeset's plan; null when the package changes no metadata here
    /// (only its files, or nothing).
    pub plan: Option<ChangesetPlan>,
    /// Nothing stops the install.
    pub applicable: bool,
}

/// What a package is planned with, once it passed its checks.
struct Checked<'a> {
    manifest: &'a Manifest,
    trust: Trust,
    locks: &'a [PackageLock],
    files: &'a [(String, Vec<u8>)],
}

/// What stops `plan`, as preview lines.
fn blocked_entries(plan: &ChangesetPlan) -> Vec<PlanEntry> {
    plan.blocked_reasons()
        .into_iter()
        .map(|(what, reason)| PlanEntry::blocked("operation", what, reason))
        .collect()
}

/// Plans installing `bundle` and stores the plan, the install it belongs to
/// and its files, in one transaction.
async fn plan_install(
    state: &EngineState,
    mut bundle: Bundle,
    checked: Checked<'_>,
    requested_by: Uuid,
) -> Result<(PackagePlan, InstallPreview), AppError> {
    // A package is a selection: it never removes what it does not carry.
    bundle.partial = true;
    bundle.normalize();
    let live = export_bundle(&state.base.db_migrator).await?;
    let namespace =
        (checked.trust == Trust::Publisher).then_some(checked.manifest.namespace.as_str());
    let wanted = package::over_live(&bundle, &live, namespace).map_err(AppError::internal)?;

    let shown = plan_bundle(
        &state.base.db_migrator,
        &state.modules.load_full(),
        &wanted,
        PlanOptions {
            allow_retire: false,
            additive_only: true,
        },
    )
    .await?;
    let mut preview = install_preview(&shown);

    let ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: Some(requested_by),
        trusted: false,
        accept_clashes: false,
    };
    let title = format!(
        "Package {} {}",
        checked.manifest.id, checked.manifest.version
    );
    let (found, _) =
        plan_configuration(state, &wanted, false, PACKAGE_SCOPE, Some(&title), ctx).await?;

    let install_id = Uuid::now_v7();
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let (plan, changeset_id) = match found {
        Some((_, mut planned)) => {
            plan::persist(&mut tx, &mut planned, ctx).await?;
            (Some(planned.plan), planned.docs.first().map(|doc| doc.id))
        }
        None => (None, None),
    };
    package::record_pending(
        &mut tx,
        install_id,
        changeset_id,
        checked.manifest,
        checked.locks,
        &bundle,
    )
    .await?;
    package::stage_files(&mut tx, install_id, checked.manifest, checked.files).await?;
    attome_db::tx::commit(tx).await?;

    // The changeset's plan decides what an install may do.
    preview.blocked = plan.as_ref().map(blocked_entries).unwrap_or_default();
    preview.installable = preview.blocked.is_empty();
    Ok((
        PackagePlan {
            install_id,
            plan,
            applicable: preview.installable,
        },
        preview,
    ))
}

/// A package to preview.
#[derive(Debug, Deserialize, ToSchema)]
pub(crate) struct PackagePreviewBody {
    /// An `attome-package/v1` document.
    #[schema(value_type = Object)]
    package: serde_json::Value,
}

/// What installing a package would do, and the plan that installs it.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct PackagePreviewResponse {
    /// The package's manifest.
    #[schema(value_type = Object)]
    manifest: serde_json::Value,
    plan: PackagePlan,
    preview: InstallPreview,
}

/// Preview a package install
///
/// T8-T2: checks an `attome-package/v1` document's signature against the deployment's trusted
/// publishers (`packages.trusted_publishers`), its manifest and its namespace, then plans what
/// differs from the live metadata as a changeset and answers what installing it does: new and
/// changed objects, the permissions it requests, the effects on existing records and what is
/// blocked. Nothing changes until `POST /api/v1/admin/packages/install` takes the plan's
/// `install_id`. Administrators only.
#[utoipa::path(
    post,
    path = "/api/v1/admin/packages/preview",
    operation_id = "preview_package_install",
    tag = "admin-metadata",
    request_body = PackagePreviewBody,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(attome_audit::security::ExemptReason::Delegated, Some("bundle/package_routes.rs::install_package"), "only computes and stores a proposal; installing it writes the package.install event and its changeset job audits every schema change")))),
    responses(
        (status = 200, description = "The preview and the stored plan", body = PackagePreviewResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "The package does not read, is not signed by a trusted publisher, or its manifest or namespace is wrong", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn preview_package(
    State(state): State<EngineState>,
    ctx: Authorized<Admin>,
    Json(body): Json<PackagePreviewBody>,
) -> Result<Json<PackagePreviewResponse>, AppError> {
    let package: Package = serde_json::from_value(body.package)
        .map_err(|e| AppError::Validation(format!("the package does not read: {e}")))?;
    preview_document(&state, package, ctx.user_id)
        .await
        .map(Json)
}

/// A package's install preview, and its stored plan: the checks
/// `packages/preview` and (S13-T1) a catalogue install share.
pub(super) async fn preview_document(
    state: &EngineState,
    package: Package,
    requested_by: Uuid,
) -> Result<PackagePreviewResponse, AppError> {
    let trust = package::verify_trust(&package, &trusted_publishers(state))
        .map_err(AppError::Validation)?;
    // T3-T2: its static files, checked now and stored with the plan.
    let files = package::check_files(&package.files)
        .map_err(|problems| AppError::Validation(problems.join("; ")))?;
    let mut problems = package::check_manifest(&package.manifest);
    let locks = {
        let entities = state.entities.load();
        let existing = |name: &str| entities.get(name).is_some();
        // V2-D1811: a built-in module keeps the platform's own names.
        if trust == Trust::Publisher {
            problems.extend(package::check_namespace(
                &package.manifest,
                &package.bundle,
                &existing,
            ));
        }
        problems.extend(package::check_extension_points(
            &package.manifest,
            &package.bundle,
            &existing,
        ));
        package::managed_locks(&package.manifest, &package.bundle, &existing)
    };
    if !problems.is_empty() {
        return Err(AppError::Validation(problems.join("; ")));
    }
    let manifest = serde_json::to_value(&package.manifest).map_err(AppError::internal)?;
    let (plan, preview) = plan_install(
        state,
        package.bundle,
        Checked {
            manifest: &package.manifest,
            trust,
            locks: &locks,
            files: &files,
        },
        requested_by,
    )
    .await?;
    Ok(PackagePreviewResponse {
        manifest,
        plan,
        preview,
    })
}

/// `POST /api/v1/admin/packages/install`.
#[derive(Debug, Deserialize, ToSchema)]
pub(crate) struct PackageInstallBody {
    /// The `install_id` a preview or an upgrade answered.
    install_id: Uuid,
    /// The id of the backup taken before this install; required on the
    /// production profile when the package changes metadata.
    #[serde(default)]
    backup_ref: Option<String>,
}

/// An install, accepted.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct PackageInstallResponse {
    install_id: Uuid,
    package_id: String,
    version: String,
    /// The package is in place: it changed no metadata.
    installed: bool,
    /// The queued changeset, or its approval request; follow its rows at
    /// `GET /api/v1/admin/metadata/changesets/ledger/{apply_id}`.
    apply: Option<ApplyChangesetsAccepted>,
}

#[derive(sqlx::FromRow)]
struct PendingRow {
    package_id: String,
    version: String,
    changeset_id: Option<Uuid>,
    installed_at: Option<DateTime<Utc>>,
}

/// Install a planned package
///
/// Applies the install or upgrade `install_id` names through its changeset, with the same backup,
/// test and approval rules as any configuration change; the package counts as installed, its locks
/// set and its files served, once the changeset has applied. A package that changes no metadata is
/// installed at once. Administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/packages/install",
    operation_id = "install_package",
    tag = "admin-metadata",
    request_body = PackageInstallBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, attome_audit::AuditOperation::Import)])))),
    responses(
        (status = 202, description = "Installed, queued, or waiting for approval", body = PackageInstallResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such planned install", body = ErrorResponse),
        (status = 409, description = "Already installed, or changeset_plan_stale", body = ErrorResponse),
        (status = 422, description = "The plan is blocked, or backup_ref_required on the production profile", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn install_package(
    State(state): State<EngineState>,
    ctx: Authorized<Admin>,
    Json(body): Json<PackageInstallBody>,
) -> Result<(StatusCode, Json<PackageInstallResponse>), AppError> {
    let pending: PendingRow = sqlx::query_as(
        "SELECT package_id, version, changeset_id, installed_at FROM package_install \
          WHERE plan_ref = $1",
    )
    .bind(body.install_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    if pending.installed_at.is_some() {
        return Err(AppError::Conflict("this package version is installed"));
    }
    let apply = match pending.changeset_id {
        Some(changeset) => Some(
            apply_changeset(&state, &ctx, changeset, ApplyPhase::Expand, body.backup_ref).await?,
        ),
        None => None,
    };
    let mut stx = SecurityTx::begin(
        &state,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Import,
            ctx.user_id,
            "package_install",
            Some(body.install_id),
        )
        .named("package.install")
        .comment(format!(
            "package {} {}",
            pending.package_id, pending.version
        )),
    )
    .await?;
    if apply.is_none() {
        package::mark_installed(stx.tx(), body.install_id).await?;
    }
    stx.commit().await?;
    Ok((
        StatusCode::ACCEPTED,
        Json(PackageInstallResponse {
            install_id: body.install_id,
            package_id: pending.package_id,
            version: pending.version,
            installed: apply.is_none(),
            apply,
        }),
    ))
}

/// Queues `phase` of `changeset` through the changeset apply's gates.
async fn apply_changeset(
    state: &EngineState,
    ctx: &SecurityContext,
    changeset: Uuid,
    phase: ApplyPhase,
    backup_ref: Option<String>,
) -> Result<ApplyChangesetsAccepted, AppError> {
    let apply_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM changeset_apply WHERE changeset_id = $1 AND phase = $2")
            .bind(changeset)
            .bind(phase.as_str())
            .fetch_all(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    gated_apply(
        state,
        ctx,
        ApplyChangesetsBody {
            apply_ids,
            phase,
            backup_ref,
        },
    )
    .await
}

/// The installed version of a managed package.
#[derive(sqlx::FromRow)]
struct InstalledRow {
    plan_ref: Uuid,
    version: String,
    manifest: Option<serde_json::Value>,
    locks: serde_json::Value,
    bundle: serde_json::Value,
}

/// A package's installed version, with the manifest and the bundle it
/// applied.
struct Installed {
    install_id: Uuid,
    version: String,
    manifest: Option<Manifest>,
    locks: Vec<PackageLock>,
    bundle: Bundle,
}

/// T8-T3: the installed (applied, not since uninstalled or replaced)
/// version of managed package `package_id`.
async fn installed(state: &EngineState, package_id: &str) -> Result<Option<Installed>, AppError> {
    let row: Option<InstalledRow> = sqlx::query_as(
        "SELECT plan_ref, version, manifest, locks, bundle FROM package_install \
          WHERE package_id = $1 AND mode = 'managed' AND bundle IS NOT NULL \
            AND installed_at IS NOT NULL AND uninstalled_at IS NULL \
          ORDER BY installed_at DESC LIMIT 1",
    )
    .bind(package_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let bundle: Bundle = serde_json::from_value(row.bundle).map_err(|e| {
        AppError::internal(format!(
            "stored bundle of package install {} does not parse: {e}",
            row.plan_ref
        ))
    })?;
    Ok(Some(Installed {
        install_id: row.plan_ref,
        version: row.version,
        manifest: row.manifest.and_then(|m| serde_json::from_value(m).ok()),
        locks: serde_json::from_value(row.locks).map_err(AppError::internal)?,
        bundle,
    }))
}

/// One installed package.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
pub(crate) struct InstalledPackage {
    package_id: String,
    version: String,
    /// `managed` or `unmanaged`.
    mode: String,
    installed_at: DateTime<Utc>,
}

/// List installed packages
///
/// The packages installed here, by package id. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/packages",
    operation_id = "list_installed_packages",
    tag = "admin-metadata",
    params(OnePageQuery),
    responses(
        (status = 200, description = "Installed packages", body = PaginatedResponse<InstalledPackage>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_installed(
    State(state): State<EngineState>,
    _ctx: Authorized<Admin>,
    Query(paging): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<InstalledPackage>>, AppError> {
    let PageWindow {
        page,
        page_size,
        offset,
    } = paging.window();
    let items: Vec<InstalledPackage> = sqlx::query_as(
        "SELECT package_id, version, mode, installed_at FROM package_install \
          WHERE installed_at IS NOT NULL AND uninstalled_at IS NULL \
          ORDER BY package_id, installed_at DESC LIMIT $1 OFFSET $2",
    )
    .bind(page_size)
    .bind(offset)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM package_install \
          WHERE installed_at IS NOT NULL AND uninstalled_at IS NULL",
    )
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

/// Body of `POST /api/v1/admin/packages/upgrade`: the new version, pushed
/// (`package`) or pulled (`url`).
#[derive(Debug, Deserialize, ToSchema)]
pub(crate) struct PackageUpgradeBody {
    /// An `attome-package/v1` document.
    #[serde(default)]
    #[schema(value_type = Option<Object>)]
    package: Option<serde_json::Value>,
    /// An `https://` URL that serves the package.
    #[serde(default)]
    url: Option<String>,
    /// Plan even though properties conflict, taking the package's value for
    /// each.
    #[serde(default)]
    accept_package: bool,
}

/// What upgrading would do.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct PackageUpgradeResponse {
    /// The new version's manifest.
    #[schema(value_type = Object)]
    manifest: serde_json::Value,
    /// The version installed now.
    from_version: String,
    /// Properties both the new version and the customer changed.
    conflicts: Vec<package::Conflict>,
    /// `object.property` changes of the customer's the upgrade keeps.
    kept: Vec<String>,
    /// Objects the new version drops; they stay, no longer the package's.
    removed: Vec<String>,
    /// The stored plan: `POST /api/v1/admin/packages/install` applies it.
    /// Absent while conflicts wait for `accept_package`.
    plan: Option<PackagePlan>,
    preview: Option<InstallPreview>,
}

/// Plan a package upgrade
///
/// T8-T3: checks a newer version of an installed managed package (sent as `package`, or pulled
/// from `url`) like an install, then merges it three ways: the installed version, the new one and
/// the deployment's live metadata. A property only the customer changed keeps the customer's
/// value; one both changed differently is a conflict, and while there are conflicts nothing is
/// planned unless `accept_package` takes the package's values. The customer's additions stay. The
/// plan is stored like an install's; `POST /api/v1/admin/packages/install` applies it, replaces the
/// installed version and drops the locks it no longer sets. Administrators only.
#[utoipa::path(
    post,
    path = "/api/v1/admin/packages/upgrade",
    operation_id = "upgrade_package",
    tag = "admin-metadata",
    request_body = PackageUpgradeBody,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(attome_audit::security::ExemptReason::Delegated, Some("bundle/package_routes.rs::install_package"), "only computes and stores a proposal, as packages/preview does; installing it writes the package.install event and its changeset job audits every schema change")))),
    responses(
        (status = 200, description = "The merge, and the stored plan when it has no open conflicts", body = PackageUpgradeResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "The package is not installed", body = ErrorResponse),
        (status = 409, description = "The installed version has no recorded manifest", body = ErrorResponse),
        (status = 422, description = "The package does not read, is not signed by a trusted publisher, is not newer, or its manifest or namespace is wrong", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn upgrade_package(
    State(state): State<EngineState>,
    ctx: Authorized<Admin>,
    Json(body): Json<PackageUpgradeBody>,
) -> Result<Json<PackageUpgradeResponse>, AppError> {
    let raw = match (body.package, body.url.as_deref()) {
        (Some(package), None) => package,
        (None, Some(url)) => super::pull::fetch_package(url).await?,
        _ => {
            return Err(AppError::Validation(
                "send the package or its url, one of them".to_owned(),
            ));
        }
    };
    let package: Package = serde_json::from_value(raw)
        .map_err(|e| AppError::Validation(format!("the package does not read: {e}")))?;
    let trust = package::verify_trust(&package, &trusted_publishers(&state))
        .map_err(AppError::Validation)?;
    let files = package::check_files(&package.files)
        .map_err(|problems| AppError::Validation(problems.join("; ")))?;
    let current = installed(&state, &package.manifest.id)
        .await?
        .ok_or(AppError::NotFound)?;
    let old_manifest = current.manifest.as_ref().ok_or(AppError::Conflict(
        "the installed version has no recorded manifest; reinstall it",
    ))?;
    let mut problems = package::check_manifest(&package.manifest);
    if old_manifest.namespace != package.manifest.namespace {
        problems.push(format!(
            "namespace {} differs from the installed version's {}",
            package.manifest.namespace, old_manifest.namespace
        ));
    }
    if !package::is_newer(&package.manifest.version, &current.version) {
        problems.push(format!(
            "version {} is not above the installed {}",
            package.manifest.version, current.version
        ));
    }
    let owned = package::owned_entities(&current.bundle, &old_manifest.namespace);
    let locks = {
        let entities = state.entities.load();
        // What the package itself installed is its own, not an entity it extends.
        let existing =
            |name: &str| entities.get(name).is_some() && !owned.iter().any(|o| o == name);
        // V2-D1811: a built-in module keeps the platform's own names.
        if trust == Trust::Publisher {
            problems.extend(package::check_namespace(
                &package.manifest,
                &package.bundle,
                &existing,
            ));
        }
        problems.extend(package::check_extension_points(
            &package.manifest,
            &package.bundle,
            &existing,
        ));
        package::managed_locks(&package.manifest, &package.bundle, &existing)
    };
    if !problems.is_empty() {
        return Err(AppError::Validation(problems.join("; ")));
    }
    let live = export_bundle(&state.base.db_migrator).await?;
    let merge =
        package::three_way(&current.bundle, &package.bundle, &live).map_err(AppError::internal)?;
    let manifest = serde_json::to_value(&package.manifest).map_err(AppError::internal)?;
    let (plan, preview) = if merge.conflicts.is_empty() || body.accept_package {
        let checked = Checked {
            manifest: &package.manifest,
            trust,
            locks: &locks,
            files: &files,
        };
        let (plan, preview) = plan_install(&state, merge.bundle, checked, ctx.user_id).await?;
        (Some(plan), Some(preview))
    } else {
        (None, None)
    };
    Ok(Json(PackageUpgradeResponse {
        manifest,
        from_version: current.version,
        conflicts: merge.conflicts,
        kept: merge.kept,
        removed: merge.removed,
        plan,
        preview,
    }))
}

/// A package's drift.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct PackageDriftResponse {
    package_id: String,
    version: String,
    /// Every managed property that differs live from what the package set,
    /// and every object of it gone.
    items: Vec<package::DriftItem>,
    /// `items` is empty.
    clean: bool,
}

/// A package's drift
///
/// T8-T3: compares what the installed version of package `id` set with the live metadata and
/// names every managed property changed outside the package (through a bundle, a changeset or by
/// hand) and every object of it gone. Additions on its extension points are the customer's own
/// and not drift. Read-only. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/packages/{id}/drift",
    operation_id = "package_drift",
    tag = "admin-metadata",
    params(("id" = String, Path, description = "The package id, such as com.example.fleet")),
    responses(
        (status = 200, description = "The drift", body = PackageDriftResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "The package is not installed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn package_drift(
    State(state): State<EngineState>,
    _ctx: Authorized<Admin>,
    Path(id): Path<String>,
) -> Result<Json<PackageDriftResponse>, AppError> {
    let current = installed(&state, &id).await?.ok_or(AppError::NotFound)?;
    let live = export_bundle(&state.base.db_migrator).await?;
    let items = package::package_drift(&current.bundle, &live);
    Ok(Json(PackageDriftResponse {
        package_id: id,
        version: current.version,
        clean: items.is_empty(),
        items,
    }))
}

/// What happens to a package's data on uninstall.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DataChoice {
    /// Its objects and records stay, as the customer's own.
    Keep,
    /// As `delete`, once every entity it owns is exported (`exports`).
    Export,
    /// Its entities, their views and queries, and the fields it added are
    /// retired.
    Delete,
}

impl DataChoice {
    fn as_str(self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Export => "export",
            Self::Delete => "delete",
        }
    }
}

/// Body of `POST /api/v1/admin/packages/{id}/uninstall`.
#[derive(Debug, Deserialize, ToSchema)]
pub(crate) struct PackageUninstallBody {
    data: DataChoice,
    /// With `export`: completed record exports (`POST /api/v1/{entity}/export`),
    /// one for each entity the package owns.
    #[serde(default)]
    exports: Vec<Uuid>,
    /// With `export` or `delete`: the id of the backup taken before the
    /// objects go; required on the production profile.
    #[serde(default)]
    backup_ref: Option<String>,
}

/// An uninstall's answer.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct PackageUninstallResponse {
    package_id: String,
    version: String,
    data: String,
    /// The locks lifted.
    unlocked: usize,
    /// With `export` or `delete`: the queued removal, or its approval request.
    apply: Option<ApplyChangesetsAccepted>,
}

/// Refuses unless `exports` holds a completed record export of every entity
/// the package owns.
async fn check_exports(
    state: &EngineState,
    bundle: &Bundle,
    namespace: &str,
    exports: &[Uuid],
) -> Result<(), AppError> {
    let owned = package::owned_entities(bundle, namespace);
    let exported: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT entity_logicalname FROM data_export \
          WHERE id = ANY($1) AND status = 'completed' AND NOT is_deleted",
    )
    .bind(exports)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let missing: Vec<&str> = owned
        .iter()
        .filter(|e| !exported.contains(*e))
        .map(String::as_str)
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    Err(AppError::Validation(format!(
        "export {} first (POST /api/v1/{{entity}}/export) and send the completed export ids",
        missing.join(", ")
    )))
}

/// Plans the changeset that removes what the package owns and stores it.
/// `None` when nothing of it is left.
async fn plan_removal(
    state: &EngineState,
    id: &str,
    current: &Installed,
    namespace: &str,
    requested_by: Uuid,
) -> Result<Option<Uuid>, AppError> {
    let live = export_bundle(&state.base.db_migrator).await?;
    let rest = package::without_package(&live, &current.bundle, namespace);
    let ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: Some(requested_by),
        trusted: false,
        accept_clashes: false,
    };
    let title = format!("Remove package {id} {}", current.version);
    let (found, _) =
        plan_configuration(state, &rest, true, PACKAGE_SCOPE, Some(&title), ctx).await?;
    let Some((_, mut planned)) = found else {
        return Ok(None);
    };
    let blocked: Vec<String> = planned
        .plan
        .blocked_reasons()
        .into_iter()
        .map(|(what, reason)| format!("{what}: {reason}"))
        .collect();
    if !blocked.is_empty() {
        return Err(AppError::Validation(format!(
            "the package's objects cannot be removed: {}",
            blocked.join("; ")
        )));
    }
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    plan::persist(&mut tx, &mut planned, ctx).await?;
    attome_db::tx::commit(tx).await?;
    Ok(planned.docs.first().map(|doc| doc.id))
}

/// Uninstall a package
///
/// T8-T3: lifts the locks of package `id`'s installed version and marks it uninstalled. With
/// `data: keep` its objects and records stay as the deployment's own; with `delete` its entities
/// (with their views and queries) and the fields it added to other entities are removed through a
/// changeset, queued like any apply (approval-gated where the deployment requires it); with
/// `export` the same, once `exports` holds a completed record export of every entity it owns.
/// Administrators only.
#[utoipa::path(
    post,
    path = "/api/v1/admin/packages/{id}/uninstall",
    operation_id = "uninstall_package",
    tag = "admin-metadata",
    params(("id" = String, Path, description = "The package id, such as com.example.fleet")),
    request_body = PackageUninstallBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "Uninstalled; the removal queued when the data goes", body = PackageUninstallResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "The package is not installed", body = ErrorResponse),
        (status = 409, description = "Uninstalled meanwhile, or the installed version has no recorded manifest", body = ErrorResponse),
        (status = 422, description = "An owned entity has no completed export, or the removal is blocked, or backup_ref_required on the production profile", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn uninstall_package(
    State(state): State<EngineState>,
    ctx: Authorized<Admin>,
    Path(id): Path<String>,
    Json(body): Json<PackageUninstallBody>,
) -> Result<Json<PackageUninstallResponse>, AppError> {
    let current = installed(&state, &id).await?.ok_or(AppError::NotFound)?;
    // The removal first: a refusal leaves the package installed.
    let removal = if body.data == DataChoice::Keep {
        None
    } else {
        let manifest = current.manifest.as_ref().ok_or(AppError::Conflict(
            "the installed version has no recorded manifest",
        ))?;
        if body.data == DataChoice::Export {
            check_exports(&state, &current.bundle, &manifest.namespace, &body.exports).await?;
        }
        plan_removal(&state, &id, &current, &manifest.namespace, ctx.user_id).await?
    };
    let apply = match removal {
        Some(changeset) => Some(
            apply_changeset(
                &state,
                &ctx,
                changeset,
                ApplyPhase::Contract,
                body.backup_ref,
            )
            .await?,
        ),
        None => None,
    };

    let mut tx = SecurityTx::begin(
        &state,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "package_install",
            Some(current.install_id),
        )
        .named("package.uninstall")
        .comment(format!(
            "package {id} {} uninstalled, data {}",
            current.version,
            body.data.as_str()
        )),
    )
    .await?;
    let marked = sqlx::query(
        "UPDATE package_install SET uninstalled_at = now(), data_choice = $2 \
          WHERE plan_ref = $1 AND uninstalled_at IS NULL",
    )
    .bind(current.install_id)
    .bind(body.data.as_str())
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if marked.rows_affected() == 0 {
        return Err(AppError::Conflict("the package was uninstalled meanwhile"));
    }
    for (kind, key, _) in &current.locks {
        sqlx::query("DELETE FROM metadata_lock WHERE object_kind = $1 AND object_key = $2")
            .bind(kind)
            .bind(key)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    }
    tx.commit().await?;

    Ok(Json(PackageUninstallResponse {
        package_id: id,
        version: current.version,
        data: body.data.as_str().to_owned(),
        unlocked: current.locks.len(),
        apply,
    }))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/packages", get(list_installed))
        .route("/api/v1/admin/packages/preview", post(preview_package))
        .route("/api/v1/admin/packages/install", post(install_package))
        .route("/api/v1/admin/packages/upgrade", post(upgrade_package))
        .route("/api/v1/admin/packages/{id}/drift", get(package_drift))
        .route(
            "/api/v1/admin/packages/{id}/uninstall",
            post(uninstall_package),
        )
        .merge(super::catalogue::routes())
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(
    list_installed,
    preview_package,
    install_package,
    upgrade_package,
    package_drift,
    uninstall_package
))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    let mut doc = <ApiDocFragment as utoipa::OpenApi>::openapi();
    doc.merge(super::catalogue::openapi_fragment());
    doc
}
