import { inject } from '@angular/core';
import { CanActivateChildFn, CanActivateFn, Router, Routes } from '@angular/router';
import { allLayerCatalogsReady, authGuard, layerCatalogsReady, provideLayerCatalog } from '@attome/base';
import { provideXrmI18n } from '@attome/xrm/core/i18n';
import { provideXrmEntityFormLoaders } from './attome-metadata-form-loaders';
import { keepsUnsavedWork } from './unsaved-work.guard';
import { rendersWithFirstCatalog } from './xrm-shell.load';

/**
 * AA14-T6: the dashboard and record lists and forms render with the first part
 * of xrm's English catalog; every other xrm screen waits for the rest too, which
 * starts at once if the browser has not been idle yet.
 */
const restOfXrmCatalog: CanActivateChildFn = (route, state) =>
  rendersWithFirstCatalog(state.url) || allLayerCatalogsReady(route, state);

/** Sends a page that shows one record (`?id=`) to `list` when the address names none. */
const needsId = (list: string): CanActivateFn => route =>
  !!route.queryParamMap.get('id') || inject(Router).parseUrl(list);

/**
 * D-792 — the fleet console's build-time gate. `angular.json` defines it per
 * build configuration (`define`): `true` only in `development`, `false` in
 * `production`. esbuild replaces the identifier with the literal, so a
 * production build drops the `fleet` route below and never emits the
 * `@attome/xrm/fleet` chunk. Never read it from `environment.ts`: a property
 * of an imported object is not reliably folded, a `define` literal is.
 */
declare const ATTOME_FLEET_CONSOLE: boolean;

// Each `loadComponent()` below imports the specific @attome/xrm secondary
// entry point that owns the component it renders (@attome/xrm/shell,
// /entity, /admin, /query, /security, /s2s, /license, /profiler, /jobs,
// /approvals, /data-protection), never the root `@attome/xrm` barrel. The root barrel re-exports nothing
// component-level, so importing it here would pull in nothing useful; the
// point of the split is that a user hitting only `/xrm/dashboard` doesn't
// download the S2S/license/jobs/profiler admin code, and vice versa.
// `providers: [provideXrmEntityFormLoaders()]` keeps that scoped to this
// route tree's own lazily-created environment injector rather than the root
// ApplicationConfig (measured: main chunk 847kB -> 360kB when the original
// version of this registration moved out of eager bootstrap). It no longer
// statically imports every module's registration function directly — with
// ~30 registered entities that collapsed into one 658KB shared chunk, well
// past the 260KB lazy-chunk cap (scripts/chunk-budget.mjs). Each entity's
// override now loads lazily, the first time that entity is actually routed
// to — see `./attome-metadata-form-loaders.ts` and `EntityRouteRegistry`'s doc
// comment (`@attome/xrm/core/entity`) for the full mechanism.
export const xrmShellRoutes: Routes = [
  {
    path: '',
    // NGB-5.2c / D-761 — xrm's own catalog, registered where xrm mounts; the
    // guard holds an Arabic session's first xrm render until it has landed.
    providers: [
      provideXrmEntityFormLoaders(),
      provideXrmI18n(),
    ],
    canActivate: [layerCatalogsReady],
    canActivateChild: [restOfXrmCatalog],
    children: [
      {
        // One shell for every signed-in page, so going between the work areas
        // and Administration keeps the menu and the top bar on screen.
        path: '',
        loadComponent: () => import('@attome/xrm/shell').then(m => m.ShellComponent),
        children: [
          {
            // Ahead of the entity wildcard at the end of this list, which would
            // otherwise read `admin/...` as a record type.
            path: 'admin',
            children: [
              { path: '', pathMatch: 'full', redirectTo: 'console' },
              {
                path: 'entities',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.EntityManagerComponent),
              },
              {
                // Singular + `?id=`, matching the entity form convention this
                // screen edits the metadata for (`/xrm/entity/user_account/form?id=…`).
                // `withComponentInputBinding()` (app.config.ts) binds query params
                // to component inputs just as it does route params, so
                // EntityEditorComponent's `id` input is populated either way — the
                // change here is the URL shape, not the wiring.
                path: 'entity',
                // Without an id there is nothing to edit: the list picks one.
                canActivate: [authGuard, needsId('/xrm/admin/entities')],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.EntityEditorComponent),
              },
              {
                // Every entity's editor URL was `/xrm/admin/entities/:id` until
                // this rename, and those are in bookmarks and in the browser
                // history of anyone who used the old Item Manager. A functional
                // `redirectTo` is the only form that can move a *path* parameter
                // into a *query* parameter — the string form cannot express that.
                path: 'entities/:id',
                redirectTo: ({ params }) =>
                  inject(Router).createUrlTree(['/xrm/admin/entity'], {
                    queryParams: { id: params['id'] },
                  }),
              },
              {
                path: 'queries',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/query').then(m => m.QueryListComponent),
              },
              {
                // A14-T3: before `queries/:id`, which would take `builder` for an id.
                path: 'queries/builder',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/query').then(m => m.QueryBuilderComponent),
              },
              {
                path: 'queries/:id',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/query').then(m => m.QueryEditorComponent),
              },
              {
                path: 'views',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/query').then(m => m.ViewListComponent),
              },
              {
                path: 'views/:id',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/query').then(m => m.ViewEditorComponent),
              },
              {
                path: 'sidebar',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.SidebarManagerComponent),
              },
              {
                path: 'settings',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.SystemSettingsComponent),
              },
              {
                // U10-T3: the admin console, areas, search and setting history.
                path: 'console',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.AdminConsoleComponent),
              },
              {
                // AB6-T9: capabilities and each outbound service's breaker.
                path: 'dependencies',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.DependenciesComponent),
              },
              {
                // Z3-T10: per-cache numbers and purge.
                path: 'caches',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.CachesComponent),
              },
              {
                // AE2-T4: each extension's runs, with their logs.
                path: 'extensions',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.ExtensionsComponent),
              },
              {
                // Z1-T14. Their sidebar rows are seeded server-side (sidebar_seed.rs).
                path: 'secrets',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.SecretsInventoryComponent),
              },
              {
                // A31-T5: entity settings, data protection and the comparison.
                path: 'entity-settings',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.EntitySettingsComponent),
              },
              {
                // M10-T4: every pending timer.
                path: 'timers',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/entity').then(m => m.PendingTimersPageComponent),
              },
              {
                path: 'config-starts',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.ConfigStartsComponent),
              },
              {
                // D-404 / M83 Phase 1.
                path: 'calendars',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.CalendarManagerComponent),
              },
              {
                // M45 Phase 2 (D-472).
                path: 'rules',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin').then(m => m.businessRulesEn),
                  () => import('@attome/xrm/core/admin').then(m => m.businessRulesAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                canDeactivate: [keepsUnsavedWork],
                runGuardsAndResolvers: 'paramsOrQueryParamsChange',
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.RulesManagerComponent),
              },
              {
                // M17 (Data Migration, D-433) — source -> mapping -> dry run ->
                // approve -> run -> report, over the existing staged-import
                // mechanism and this module's migration-project/run admin API.
                path: 'migration',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/migration').then(m => m.migrationEn),
                  () => import('@attome/xrm/migration').then(m => m.migrationAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/migration').then(m => m.MigrationWizardComponent),
              },
              {
                // A24-T3: a migration project's model mapping.
                path: 'migration/projects/:id/mapping',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/migration').then(m => m.migrationEn),
                  () => import('@attome/xrm/migration').then(m => m.migrationAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/migration').then(m => m.MappingComponent),
              },
              {
                // T1-T1 — the Develop start screen.
                path: 'develop',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin').then(m => m.dataModelEn),
                  () => import('@attome/xrm/core/admin').then(m => m.dataModelAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.DevelopStartComponent),
              },
              {
                // AD4-T2 — review and publish a whole draft app.
                path: 'develop/review/:id',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin').then(m => m.dataModelEn),
                  () => import('@attome/xrm/core/admin').then(m => m.dataModelAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.AppReviewComponent),
              },
              {
                // A1-T14 — the data model as a diagram.
                path: 'data-model',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin').then(m => m.dataModelEn),
                  () => import('@attome/xrm/core/admin').then(m => m.dataModelAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.DataModelDiagramComponent),
              },
              {
                // D-432 / M13 — the duplicate-candidate steward queue.
                path: 'duplicates',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin').then(m => m.duplicatesManagerEn),
                  () => import('@attome/xrm/core/admin').then(m => m.duplicatesManagerAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/core/admin').then(m => m.DuplicatesManagerComponent),
              },
              // Basic Units U19 — governance screens over existing admin-only
              // routes (M14 data quality, M18 data catalog, M89 change feed),
              // and U8's state-model editor (M07). Their own entry point, so the
              // `core/admin` chunk every other admin page loads does not grow.
              {
                path: 'data/quality',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.DataQualityComponent),
              },
              {
                path: 'data/catalog',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.DataCatalogComponent),
              },
              {
                path: 'changes',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.ChangeFeedComponent),
              },
              {
                path: 'state-models',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.StateModelsManagerComponent),
              },
              {
                // A21-T3 — the apps, and the app designer on the shared canvas (`new` starts one).
                path: 'apps',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin/app-designer').then(m => m.appDesignerEn),
                  () => import('@attome/xrm/core/admin/app-designer').then(m => m.appDesignerAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/core/admin/app-designer').then(m => m.AppListComponent),
              },
              {
                path: 'apps/:id/design',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/core/admin/app-designer').then(m => m.appDesignerEn),
                  () => import('@attome/xrm/core/admin/app-designer').then(m => m.appDesignerAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/admin/app-designer').then(m => m.AppDesignerComponent),
              },
              {
                path: 'forms',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/form-designer').then(m => m.FormListComponent),
              },
              {
                // A12-T3 — the form designer (`new?entity=<id>` starts one).
                path: 'forms/:id/design',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/form-designer').then(m => m.FormDesignerComponent),
              },
              {
                path: 'pages',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/page-designer').then(m => m.PageListComponent),
              },
              {
                // T2-T3 — the page designer (`new` starts one, `?use=custom|record|portal`).
                path: 'pages/:id/design',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/page-designer').then(m => m.PageDesignerComponent),
              },
              {
                // L5-T7 — the lineage canvas (`?node=<key>` deep-links a walk).
                path: 'lineage',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.LineageComponent),
              },
              {
                // L3-T7 — the domain tree, its roles and its policy register.
                path: 'governance-domains',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.GovernanceDomainsComponent),
              },
              {
                // L3-T7 — the steward's inbox (works at phone width).
                path: 'governance-inbox',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.StewardInboxComponent),
              },
              {
                // L3-T7 — accountability coverage and domain scorecards.
                path: 'governance-coverage',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.GovernanceCoverageComponent),
              },
              {
                // L1-T9 — master data: the cross-reference search and the held queue.
                path: 'master-data',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/governance').then(m => m.MasterDataPageComponent),
              },
              {
                // Solution 7 Phase 2 (D-788, design §10) — the release report.
                // `:id` is bound to the detail page's `id` input
                // (`withComponentInputBinding()`); the post-apply notification
                // links to `/admin/release-reports/{id}`, which app.routes.ts
                // redirects here. The sidebar is seeded server-side, so it has
                // no entry from this file.
                path: 'release-reports',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/release-reports').then(m => m.ReleaseReportListComponent),
              },
              {
                // Y8-T12 — the published metadata versions and the rollback.
                path: 'metadata-versions',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/metadata-versions').then(m => m.MetadataVersionsComponent),
              },
              {
                // A22-T5 — promotion history, approvals waiting, and a plan of
                // uploaded changesets against this deployment.
                path: 'environments',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/environments').then(m => m.EnvironmentsComponent),
              },
              {
                // S10-T1 — API usage per key and route, and per-key quotas.
                path: 'api-usage',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/api-usage').then(m => m.ApiUsageComponent),
              },
              {
                path: 'release-reports/:id',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/release-reports').then(m => m.ReleaseReportDetailComponent),
              },
              {
                // The search lab (`/xrm/search/lab`). Under `search/` rather than
                // `admin/` on purpose: it runs as the logged-in caller against live
                // data and shows exactly what that caller can see, so it is a
                // diagnostic for whoever is using search — not an admin surface
                // with elevated reach. It has none.
                path: 'search/lab',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/search').then(m => m.searchLabEn),
                  () => import('@attome/xrm/search').then(m => m.searchLabAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/search').then(m => m.SearchLabComponent),
              },
              {
                // A25-T11: the search page, grouped results with facets, asking in
                // words and saved searches, as the logged-in caller.
                path: 'search',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/search').then(m => m.SearchPageComponent),
              },
              {
                // D-489 — the authors' knowledge-gap queue. An admin surface
                // (routes are `Authorized<Admin>` on the backend), so it sits in
                // this `/xrm/admin/...` group rather than beside the search lab.
                path: 'knowledge/gaps',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/search').then(m => m.GapQueueComponent),
              },
              {
                // A25-T11: search administration (attribute modes, synonyms, stop
                // words, pins, size and quality). The routes are administrators'.
                path: 'search/settings',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/search').then(m => m.SearchSettingsComponent),
              },
              {
                // Chatbot plan C8 — per-collection knowledge coverage. Admin-only
                // on the backend (`Authorized<Admin>`), beside the gap queue.
                path: 'knowledge/coverage',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/search').then(m => m.KnowledgeCoverageComponent),
              },
              {
                // Chatbot plan C8 — the draft review queue. No route of its own:
                // it reads and writes `knowledge_data_item` through the generic
                // entity API, so the entity's own permissions decide.
                path: 'knowledge/drafts',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/search').then(m => m.DraftQueueComponent),
              },
              {
                path: 'security/field-profiles',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.FieldSecurityProfilesComponent),
              },
              {
                path: 'security',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.SecurityAdminOverviewComponent),
              },
              {
                path: 'security/role-entity-access',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.RoleEntityAccessComponent),
              },
              {
                // Q10-T12: permission sets, conflict rules and role templates.
                path: 'security/permission-sets',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security/access-admin').then(m => m.PermissionSetsComponent),
              },
              {
                path: 'security/role-conflicts',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security/access-admin').then(m => m.RoleConflictsComponent),
              },
              {
                path: 'security/role-templates',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security/access-admin').then(m => m.RoleTemplatesComponent),
              },
              {
                // Q5-T10: who has which second factor.
                path: 'security/mfa-coverage',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.MfaCoverageComponent),
              },
              {
                // Q8-T9: live sessions per person or role, and ending them.
                path: 'security/sessions',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.SessionsAdminComponent),
              },
              {
                // Q1-T14: sign-in providers added on screen.
                path: 'security/oidc-providers',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.OidcProvidersComponent),
              },
              {
                path: 'security/oidc-providers/:id',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.OidcProviderFormComponent),
              },
              {
                path: 'security/users/list',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.UsersListComponent),
              },
              {
                path: 'security/users',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.UserAccessComponent),
              },
              {
                path: 'security/organizations',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.OrganizationsListComponent),
              },
              {
                // Q11-T1: access review campaigns and decisions.
                path: 'security/access-reviews',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.AccessReviewsComponent),
              },
              {
                path: 'security/record-shares',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/security').then(m => m.RecordSharesComponent),
              },
              {
                // Web portal administration (web portal plan Phase 13 step 6,
                // G-8/G-14): portals, users, roles and grants, erasure, export.
                path: 'portals',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/portal').then(m => m.portalAdminEn),
                  () => import('@attome/xrm/portal').then(m => m.portalAdminAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadComponent: () => import('@attome/xrm/portal').then(m => m.PortalAdminComponent),
              },
              {
                path: 's2s/clients',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/s2s').then(m => m.S2sClientListComponent),
              },
              {
                path: 's2s/clients/:id',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/s2s').then(m => m.S2sClientEditorComponent),
              },
              {
                // M19 gap list — the dedicated audit search surface
                // (`GET /api/v1/admin/audit/search`/`/export`), same
                // "own standalone admin page, not a per-entity list override"
                // shape as s2s/clients above.
                path: 'audit/search',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/audit').then(m => m.AuditSearchComponent),
              },
              {
                // Workflows are browsed through the generic entity list now
                // (workflow_definition is a registered entity — see
                // `attome_workflow::seed`), so the old bespoke admin list is gone.
                // Kept as a redirect rather than deleted outright: the sidebar
                // seed's previous URL, bookmarks, and the definition editor's
                // breadcrumb all pointed here.
                path: 'workflow/definitions',
                pathMatch: 'full',
                redirectTo: '/xrm/entity/workflow_definition/list',
              },
              {
                path: 'workflow/definitions/new',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowCreatePageComponent),
              },
              {
                path: 'workflow/templates',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowTemplateGalleryComponent),
              },
              {
                path: 'workflow/definitions/:definitionId/versions/:versionId/design',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowDesignerComponent),
              },
              {
                path: 'workflow/definitions/:definitionId/versions/:versionId',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowGraphEditorComponent),
              },
              {
                path: 'workflow/instances',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowInstanceListComponent),
              },
              {
                path: 'workflow/instances/:id/graph',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowRunViewComponent),
              },
              {
                path: 'workflow/instances/:id',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/workflow').then(m => m.WorkflowInstanceDetailComponent),
              },
              {
                // D-365 — Web Crawling for Knowledge Base.
                path: 'webcrawl/targets',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/webcrawl').then(m => m.WebcrawlTargetListComponent),
              },
              {
                // No `:id` — auto-selects the most-recently-crawled target
                // (see WebcrawlPageListComponent), reached from the "Website"
                // sidebar link.
                path: 'webcrawl/website',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/webcrawl').then(m => m.WebcrawlPageListComponent),
              },
              {
                path: 'webcrawl/targets/:id',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/webcrawl').then(m => m.WebcrawlPageListComponent),
              },
              {
                // Content Management (D-NNN) — page-builder CMS.
                path: 'content/pages',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/content').then(m => m.ContentPageListComponent),
              },
              {
                path: 'content/pages/:id',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/content').then(m => m.ContentPageEditorComponent),
              },
              {
                // E13-T12: search topics and robots.txt.
                path: 'content/seo',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/content').then(m => m.SeoTopicsPageComponent),
              },
              {
                // D-778: Module Management. The `license/` URL is kept because
                // sidebar items and bookmarks point at it; licence upload and
                // usage pages are gone.
                path: 'license/modules',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.ModuleManagementComponent),
              },
              {
                // B13-T9: the deployment's brand theme.
                path: 'branding',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.BrandingComponent),
              },
              {
                // A20-T3: every label's translation and status, by language.
                path: 'translations',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.LabelWorkbenchComponent),
              },
              {
                // AA13-T11: service levels and the deployment's own targets.
                path: 'slo',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.SloComponent),
              },
              {
                // AA9-T8: every limit, its recent use, and raising a runtime one.
                path: 'limits',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.LimitsComponent),
              },
              {
                // X12-T3: the first-run wizard: country, language and calendar.
                path: 'first-run',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.FirstRunComponent),
              },
              {
                // Q20-T5: temporary rate-limit bans, and lifting one.
                path: 'rate-limit-bans',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.RateLimitBansComponent),
              },
              {
                // Y7-T6: change-feed consumers and how far behind each is.
                path: 'events-monitor',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.EventsMonitorComponent),
              },
              {
                // A26-T5: derived entities — define, preview, resume.
                path: 'derived-entities',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/derived-entities').then(m => m.DerivedEntitiesComponent),
              },
              {
                // Z15-T15: customer tests — write, run and read results.
                path: 'customer-tests',
                canActivate: [authGuard],
                canDeactivate: [keepsUnsavedWork],
                runGuardsAndResolvers: 'paramsOrQueryParamsChange',
                loadComponent: () => import('@attome/xrm/core/admin/customer-tests').then(m => m.CustomerTestListComponent),
              },
              {
                // Y11-T15: where an item's settings come from, and resetting a customisation.
                path: 'metadata-layers',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/metadata-layers').then(m => m.LayerStackComponent),
              },
              {
                // Y11-T15: upgrade conflicts, resolved by the builder.
                path: 'metadata-conflicts',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/metadata-layers').then(m => m.MetadataConflictsComponent),
              },
              {
                // A30-T3: this deployment's environment variable values.
                path: 'env-variables',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.EnvVariablesComponent),
              },
              {
                // U4-T4: nodes by health and a page of charts per area.
                path: 'ops',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.OpsOverviewComponent),
              },
              {
                // U4-T4: the built-in metrics store, drawn over time.
                path: 'ops/metrics',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.OpsMetricsComponent),
              },
              {
                // AA1-T7: per-route latency on this node.
                path: 'license/latency',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.LatencyComponent),
              },
              {
                // U11-T1: modules on, users and the contract reference.
                path: 'license/usage',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.UsageComponent),
              },
              {
                // M95/D-430 — Feature Flags, alongside Module Management.
                path: 'license/features',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/admin/modules').then(m => m.FeatureFlagsAdminComponent),
              },
              {
                path: 'profiler',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/profiler').then(m => m.ProfilerComponent),
              },
              {
                path: 'jobs/failed',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/jobs').then(m => m.FailedJobsComponent),
              },
              {
                // J5-T3: WhatsApp numbers and their templates.
                path: 'whatsapp',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/integration').then(m => m.WhatsAppSetupComponent),
              },
              {
                path: 'webhooks',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/integration').then(m => m.WebhookSubscriptionsComponent),
              },
              {
                // M12-T3: every schedule in one place.
                path: 'jobs/schedules',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/jobs').then(m => m.SchedulesComponent),
              },
              {
                // AA10-T8: every long-running operation, with its controls.
                path: 'jobs/operations',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/jobs').then(m => m.OperationsComponent),
              },
              {
                path: 'jobs/dead-letters',
                canActivate: [authGuard],
                loadComponent: () => import('@attome/xrm/core/jobs').then(m => m.DeadLetterInboxComponent),
              },
              {
                path: 'approvals',
                canActivate: [authGuard],
                loadComponent: () =>
                  import('@attome/xrm/core/approvals').then(m => m.ApprovalQueueListComponent),
              },
              {
                // D-421 / M10 (Approval & Governance)
                path: 'approvals/policies',
                canActivate: [authGuard],
                loadComponent: () =>
                  import('@attome/xrm/core/approvals').then(m => m.ApprovalPolicyListComponent),
              },
              {
                path: 'data-protection/dsr',
                canActivate: [authGuard],
                loadComponent: () =>
                  import('@attome/xrm/core/data-protection').then(m => m.DsrRequestListComponent),
              },
              {
                path: 'data-protection/legal-holds',
                canActivate: [authGuard],
                loadComponent: () =>
                  import('@attome/xrm/core/data-protection').then(m => m.LegalHoldListComponent),
              },
              {
                // M15 (Data Governance, D-413) — the accountability register.
                path: 'data-protection/domains',
                canActivate: [authGuard],
                loadComponent: () =>
                  import('@attome/xrm/core/data-protection').then(m => m.DomainListComponent),
              },
              {
                // `:id` is bound to `DomainReportComponent`'s `id` input via
                // `withComponentInputBinding()` (app.config.ts).
                path: 'data-protection/domains/:id',
                canActivate: [authGuard],
                loadComponent: () =>
                  import('@attome/xrm/core/data-protection').then(m => m.DomainReportComponent),
              },
            ],
          },
          {
            // D22-T12 — a call: player, transcript, highlights, coaching.
            path: 'calls/:activityId',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/callintel').then(m => m.CallPageComponent),
          },
          {
            // F11-T13 — a revenue contract change's preview, then apply or
            // discard (the id is the `contract_change` record's).
            path: 'revrec/changes/:changeId',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ledger/revrec').then(m => m.RevrecChangePreviewComponent),
          },
          {
            // M72: how full each person's weeks are.
            path: 'resources/capacity',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/project').then(m => m.ResourceCapacityPageComponent),
          },
          {
            // V3-T1: a week's hours. Ahead of the '**' route, like the list below.
            path: 'project/timesheet/week',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/project').then(m => m.TimesheetGridComponent),
          },
          {
            // Everybody's timesheets, to be approved or rejected; the plain list of
            // the record type stays at /xrm/entity/project_timesheet.
            path: 'project/timesheet/list',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/project').then(m => m.ProjectTimesheetListComponent),
          },
          {
            // Work Intake service catalog (M70, D-423) — the "New Request"
            // picker. The offering catalog's own admin CRUD (create/edit an
            // offering) has no bespoke page — it renders through the
            // generic metadata-driven list/form pages the '**' wildcard
            // below already resolves (`xrm/service/offering/list`,
            // `xrm/service/offering/form`), same as `service_work_request`/
            // `service_ticket` (D-398). Only this literal route needs to sit
            // ahead of that wildcard.
            path: 'service/new-request',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service').then(m => m.NewRequestPickerComponent),
          },
          {
            // D23-T11: an account's org chart (drag to change who reports to whom).
            path: 'sales/org-chart/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/sales/orgchart').then(m => m.OrgChartComponent),
          },
          {
            // C7-T1 / T4-T1: approve a device that shows a code (RFC 8628).
            path: 'device',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/device-approval').then(m => m.DeviceApprovalComponent),
          },
          {
            // T2-T2: a published page; `?entity=&record=` for a record page.
            path: 'pages/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/page-runtime').then(m => m.PageRuntimeComponent),
          },
          {
            // W1-T15: a contract comparison (a `contract_comparison` record) side by side.
            path: 'contract/compare/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/contract').then(m => m.ContractCompareComponent),
          },
          {
            // I3-T1: the dispatch board (`?day=YYYY-MM-DD`, today by default).
            path: 'service/dispatch',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity/views').then(m => m.ResourceBoardComponent),
          },
          {
            // V4-T1: the project booking board (`?projectId=` books on that
            // project; `?start=YYYY-MM-DD`, this week by default).
            path: 'project/booking',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity/views').then(m => m.BookingBoardComponent),
          },
          {
            // D23-T12: an opportunity's buying-committee map.
            path: 'sales/committee-map/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/sales/orgchart').then(m => m.CommitteeMapComponent),
          },
          {
            // D21-T11: the power dialer for one call list.
            path: 'sales/dialer/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/sales/dialer').then(m => m.DialerPanelComponent),
          },
          {
            // G5-T1: the agent's workspace: home, session tabs, context.
            path: 'service/workspace',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service/workspace').then(m => m.WorkspaceComponent),
          },
          {
            // G3-T3: the service catalog, cart and my orders.
            path: 'service/catalog',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service').then(m => m.CatalogComponent),
          },
          {
            // G2-T4: the intake triage board.
            path: 'service/triage',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service').then(m => m.TriageBoardComponent),
          },
          {
            // G4-T3: every open item of the V7 queues, with bulk moves and starter sets.
            path: 'service/queues',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service').then(m => m.MyQueuesComponent),
          },
          {
            // H7-T2: who is on call each day of a week, by schedule.
            path: 'service/oncall',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service').then(m => m.OncallCalendarComponent),
          },
          {
            // AI7-T6: the tickets handed to me or my queues.
            path: 'service/handoffs',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service').then(m => m.ServiceHandoffsListComponent),
          },
          {
            path: 'dashboard',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/shell').then(m => m.DashboardComponent),
          },
          {
            // Everything that waits for the signed-in person, soonest first.
            path: 'my-work',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/shell/my-work').then(m => m.MyWorkPageComponent),
          },
          {
            // The same list with only the approvals (any signed-in user).
            path: 'my-work/approvals',
            data: { show: 'approvals' },
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/shell/my-work').then(m => m.MyWorkPageComponent),
          },
          {
            // M9-T4: one request: what is asked, by whom, why, and the decision.
            path: 'my-work/approvals/:id',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/core/approvals').then(m => m.ApprovalRequestPageComponent),
          },
          {
            // C8-T1: the shared inbox.
            path: 'service/inbox',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/service/inbox').then(m => m.InboxComponent),
          },
          {
            // T7-T4 — acceptance scripts any signed-in user runs. Literal
            // segment, ahead of the entity wildcard below.
            path: 'acceptance-scripts',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/core/admin/customer-tests').then(m => m.AcceptanceScriptsComponent),
          },
          {
            // A18-T9 — an entity's recycle bin. Literal segment, ahead of the
            // entity wildcard below.
            path: 'bin/:entity',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity').then(m => m.RecycleBinComponent),
          },
          {
            // C9-T2: internal chat.
            path: 'chat',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/chat').then(m => m.ChatComponent),
          },
          {
            // C3-T2: posts and changes to the records the person follows.
            path: 'feed',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/feed').then(m => m.FeedComponent),
          },
          {
            // C2-T2: the records the signed-in person follows.
            path: 'following',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity').then(m => m.FollowingListComponent),
          },
          {
            // R4-T1: the notice a custodian of a legal hold is emailed.
            path: 'legal-holds/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/shell/legal-hold').then(m => m.LegalHoldNoticeComponent),
          },
          {
            // B4-T4 — every record carrying a tag, across entities. Literal
            // segment, ahead of the entity wildcard below.
            path: 'tags/:tagId',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity').then(m => m.TagPageComponent),
          },
          {
            // M12-T4 — the long work the signed-in person started, from the
            // profile menu. Literal segments, ahead of the entity wildcard.
            path: 'me/background-work',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/shell').then(m => m.MyJobsComponent),
          },
          {
            // U5 (D-602) — the signed-in user's own notification
            // preferences, reached from the profile menu. Literal segments,
            // ahead of the entity wildcard below (same rule as above).
            path: 'me/settings',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/shell/settings-page').then(m => m.PersonalSettingsPageComponent),
          },
          {
            path: 'me/favourites',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/shell/favourites-page').then(m => m.FavouritesPageComponent),
          },
          {
            path: 'me/access',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/access').then(m => m.MyAccessComponent),
          },
          {
            // How the signed-in person signs in: linked providers, the second
            // step, passkeys, their sessions and API keys. `/settings/security`,
            // the server's return address, redirects here.
            path: 'me/security',
            canActivate: [authGuard],
            loadComponent: () =>
              import('./pages/security-settings/security-settings.component').then(m => m.SecuritySettingsComponent),
          },
          {
            // Q13-T2 — who has seen or acted as the signed-in person, and
            // their consents. Literal segments, ahead of the entity wildcard.
            path: 'me/impersonation',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/shell/impersonation-access').then(m => m.ImpersonationAccessPageComponent),
          },
          {
            // B11-T2 — the signed-in person's own settings, from the profile
            // menu. Literal segments, ahead of the entity wildcard below.
            path: 'me/notifications',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/notification').then(m => m.NotificationPreferencesPageComponent),
          },
          {
            // Shared landing page for a licensable module with no engine
            // crate/route built yet (see ModuleComingSoonComponent's own
            // doc comment). Listed before the entity wildcard below —
            // same ordering rule as 'admin' above this block: a more
            // specific literal prefix must come before a catch-all sibling.
            path: 'modules/:module',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/shell').then(m => m.ModuleComingSoonComponent),
          },
          {
            // The AI Playground (`agent.playground_complete`) — send one
            // message to an `ai_agent`'s persona and see the reply,
            // without a session. Same "runs as the logged-in caller against
            // live data, no elevated reach" placement reasoning as
            // 'search/lab' above: it goes through the ordinary
            // `/api/v1/actions/{id}/invoke` surface every action uses, not
            // an admin-gated route.
            path: 'ai/playground',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiPlaygroundComponent),
          },
          {
            // N31-T2: scoped AI switches (the API refuses non-administrators).
            path: 'ai/switches',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiScopeSwitchesComponent),
          },
          {
            // AH8: actions held for their undo window, with Cancel.
            path: 'ai/pending-actions',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiPendingActionsComponent),
          },
          {
            // N30-T5/T9: per-write approval policies and approval figures.
            path: 'ai/governance',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiGovernanceComponent),
          },
          {
            // N13-T1: outside MCP servers (the API refuses non-administrators).
            path: 'ai/mcp',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiMcpServersComponent),
          },
          {
            // N31-T2: the AI status page (the API refuses non-administrators).
            path: 'ai/status',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiStatusComponent),
          },
          {
            // N24-T2: AI spend against the money caps (the API refuses
            // non-administrators).
            path: 'ai/spend',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiSpendComponent),
          },
          {
            // P1-T1: build a table, summary or matrix report without SQL.
            path: 'reports/builder',
            // Y14-T4: the screen's own catalogue loads with it.
            providers: [provideLayerCatalog(
              () => import('@attome/xrm/report/builder').then(m => m.reportBuilderEn),
              () => import('@attome/xrm/report/builder').then(m => m.reportBuilderAr),
            )],
            canActivate: [authGuard, layerCatalogsReady],
            loadComponent: () => import('@attome/xrm/report/builder').then(m => m.ReportBuilderComponent),
          },
          {
            // G17-T13: the workforce screens (schedules, swaps, intraday, adherence).
            path: 'workforce',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/workforce').then(m => m.WorkforcePageComponent),
          },
          {
            // G17-T14: a person's own schedule, give-aways and offers.
            path: 'workforce/me',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/workforce').then(m => m.MyScheduleComponent),
          },
          {
            // D17-T2: sales sequences — enrol a list, start a new sequence.
            path: 'sales/sequences',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/sales/sequences').then(m => m.SequenceBuilderComponent),
          },
          {
            // E10-T2: build a marketing form and copy its embed snippet.
            path: 'marketing/forms/:id',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/marketing/forms').then(m => m.FormBuilderComponent),
          },
          {
            // E2-T1: the emails that campaigns and journeys send, and the designer of one (`new` for a fresh one).
            path: 'marketing/email-designer',
            providers: [provideLayerCatalog(
              () => import('@attome/xrm/marketing/email-designer').then(m => m.emailDesignerEn),
              () => import('@attome/xrm/marketing/email-designer').then(m => m.emailDesignerAr),
            )],
            canActivate: [authGuard, layerCatalogsReady],
            loadComponent: () => import('@attome/xrm/marketing/email-designer').then(m => m.EmailDesignListComponent),
          },
          {
            path: 'marketing/email-designer/:id',
            providers: [provideLayerCatalog(
              () => import('@attome/xrm/marketing/email-designer').then(m => m.emailDesignerEn),
              () => import('@attome/xrm/marketing/email-designer').then(m => m.emailDesignerAr),
            )],
            canActivate: [authGuard, layerCatalogsReady],
            canDeactivate: [keepsUnsavedWork],
            loadComponent: () => import('@attome/xrm/marketing/email-designer').then(m => m.EmailDesignerComponent),
          },
          {
            // E6-T13: the deliverability dashboard, alert guidance and pre-send check.
            path: 'marketing/deliverability',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/marketing/deliverability')
              .then(m => m.DeliverabilityDashboardComponent),
          },
          {
            // E14-T12: website tracking: embed code, visits report, live visitors.
            path: 'marketing/tracking',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/marketing/tracking').then(m => m.TrackingPageComponent),
          },
          {
            // E29-T1: the marketing calendar with budget against actual.
            path: 'marketing/calendar',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/marketing/calendar').then(m => m.MarketingCalendarComponent),
          },
          {
            // D11-T3: the forecast grid (rows and amounts as the records allow).
            path: 'sales/forecast',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/sales/forecast').then(m => m.ForecastGridComponent),
          },
          {
            // F1-T3: configure a bundle product (?bundleId=&priceListId=).
            path: 'sales/configurator',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/sales/configurator').then(m => m.ConfiguratorComponent),
          },
          {
            // F10-T15: my commission statement (the API answers only the
            // rows and amounts the reader may see).
            path: 'commission/statement',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/commission').then(m => m.CommissionStatementComponent),
          },
          {
            // F4-T16: the receivables ageing and an account's statement (the
            // API answers only accounts the caller may read).
            path: 'billing/ageing',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/billing').then(m => m.AgeingReportComponent),
          },
          {
            // AG2-T4: ZATCA e-invoicing devices (the API needs einvoice.manage).
            path: 'billing/einvoice',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/billing').then(m => m.ZatcaOnboardingComponent),
          },
          {
            path: 'billing/accounts/:id/statement',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/verticals/billing').then(m => m.AccountStatementComponent),
          },
          {
            // AI4-T7: my follow-ups (the API lists only the caller's own).
            path: 'ai/follow-ups',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiFollowupsComponent),
          },
          {
            // C6 (D-556) — the live-session supervisor: the screen over
            // GET /api/v1/admin/agents/sessions, gated on
            // `ai_agent.supervise` (the same privilege the three actions
            // behind it require). It lists the sessions that are running right
            // now, shows the ceiling and the grants each one started with, and
            // lets an operator pause, resume or kill them — which is the ONLY
            // way to remove a capability from a session that is already
            // running, because a policy edit reaches the next session only.
            // A literal route ahead of the entity wildcard below, same shape as
            // 'ai/playground' just above and 'search/lab' before it.
            path: 'ai/sessions',
            providers: [provideLayerCatalog(
              () => import('@attome/xrm/ai').then(m => m.agentSessionsEn),
              () => import('@attome/xrm/ai').then(m => m.agentSessionsAr),
            )],
            canActivate: [authGuard, layerCatalogsReady],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiAgentSessionsComponent),
          },
          {
            // AH3-T8 — agent principals: identities, sponsors, state and keys.
            path: 'ai/principals',
            providers: [provideLayerCatalog(
              () => import('@attome/xrm/ai').then(m => m.agentPrincipalsEn),
              () => import('@attome/xrm/ai').then(m => m.agentPrincipalsAr),
            )],
            canActivate: [authGuard, layerCatalogsReady],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AgentPrincipalsComponent),
          },
          {
            // AI8-T6 — agent performance from the nightly rollup; the admin
            // routes behind it answer 403 to anyone else.
            path: 'ai/agents/performance',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiAgentPerformanceComponent),
          },
          {
            // AK3-T7 — the share of each process's work agents do; the admin
            // routes behind it answer 403 to anyone else.
            path: 'ai/agents/work-share',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/ai').then(m => m.AiWorkShareComponent),
          },
          {
            // M26 Phase 2 backlog — the new architecture's read-only viewer
            // (`?id=`, `withComponentInputBinding()`): a page/section/widget
            // tree has no business rendering through the generic entity
            // form, so it gets its own literal route ahead of the entity
            // wildcard below, same reasoning as 'dashboard-templates'/
            // 'metric/scorecard' further down this list.
            path: 'dashboard/view',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/dashboard').then(m => m.DashboardViewerComponent),
          },
          {
            // P5-T1 — the dashboard designer; `?page=` opens one of its pages.
            path: 'dashboard/:id/design',
            canActivate: [authGuard],
            canDeactivate: [keepsUnsavedWork],
            loadComponent: () =>
              import('@attome/xrm/dashboard/designer').then(m => m.DashboardDesignerComponent),
          },
          {
            // N9-T2: the agent designer (define, save as draft, publish).
            path: 'model/agents',
            providers: [provideLayerCatalog(
              () => import('@attome/xrm/model').then(m => m.agentDesignerEn),
              () => import('@attome/xrm/model').then(m => m.agentDesignerAr),
            )],
            canActivate: [authGuard, layerCatalogsReady],
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.AgentDesignerComponent),
          },
          {
            // A6-T4: dependent values (the cities of a region) and their impact.
            path: 'model/dependencies',
            canActivate: [authGuard],
            canDeactivate: [keepsUnsavedWork],
            runGuardsAndResolvers: 'paramsOrQueryParamsChange',
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.DependencyEditorComponent),
          },
          {
            // A5-T4: shared option sets (values, labels, colours, retirement).
            path: 'model/option-sets',
            canActivate: [authGuard],
            canDeactivate: [keepsUnsavedWork],
            runGuardsAndResolvers: 'paramsOrQueryParamsChange',
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.OptionSetEditorComponent),
          },
          {
            // N10-T4: the prompt editor (overrides, rollout, try-on).
            path: 'model/prompts',
            canActivate: [authGuard],
            canDeactivate: [keepsUnsavedWork],
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.PromptEditorComponent),
          },
          {
            // Y1-T15: the metadata explorer (kinds, objects, history,
            // diff). The admin model API refuses non-administrators.
            path: 'model/explorer',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.MetadataExplorerComponent),
          },
          {
            // Y14 (first step): a published form drawn by the generic
            // renderer; `formId` and `recordId` bind from the path.
            path: 'model/forms/:formId/:recordId',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.FormRendererComponent),
          },
          {
            path: 'model/forms/:formId',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/model').then(m => m.FormRendererComponent),
          },
          {
            // M26 (Dashboard) gap-fill — the template gallery: a card grid
            // over `attome_dashboard` rows with `is_template = true`, not a
            // generic entity list, so (like 'dashboard/view' above) it needs
            // its own literal route ahead of the wildcard below. Moved from
            // `@attome/xrm/report` to `@attome/xrm/dashboard` (R-10 step 1).
            path: 'dashboard-templates',
            canActivate: [authGuard],
            loadComponent: () =>
              import('@attome/xrm/dashboard').then(m => m.DashboardTemplateGalleryComponent),
          },
          {
            // The scorecards, one scorecard (`?id=`) and every metric, ahead of
            // the entity wildcard. A metric's values and their calculation open
            // beside the list; its definition is a record like any other.
            path: 'metric/scorecard',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/dashboard').then(m => m.ScorecardsComponent),
          },
          {
            path: 'metric/scorecards/view',
            canActivate: [authGuard, needsId('/xrm/metric/scorecard')],
            loadComponent: () => import('@attome/xrm/dashboard').then(m => m.ScorecardComponent),
          },
          {
            path: 'metric/catalogue',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/dashboard').then(m => m.MetricCatalogueComponent),
          },
          {
            // B19-T2: where the service worker sends files another app shared.
            path: 'share',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity').then(m => m.ShareTargetComponent),
          },
          {
            // The system-wide Documents page (D-36x) — a hand-built
            // folder-tree browser, not an entity list/form URL, so (like
            // 'dashboard'/'modules/:module' above) it needs its own literal
            // route ahead of the wildcard below rather than resolving
            // through EntityRouterComponent.
            path: 'documents',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/entity/tabs').then(m => m.DocumentsPageComponent),
          },
          {
            // D-369/D-371/D-372: a role's own tabbed form (what it may do,
            // record access, who has it) in place of the general one, ahead of
            // the entity wildcard, which still opens the list of roles.
            path: 'entity/role/form',
            canActivate: [authGuard],
            loadComponent: () => import('@attome/xrm/core/security').then(m => m.RoleFormComponent),
          },
          // AB4-T1 — the reliability engine's pages (`/xrm/ops/**`), one lazy
          // chunk; the server answers only with the `ops` module on.
          {
            path: 'ops',
            canActivate: [authGuard],
            loadChildren: () => import('@attome/xrm/ops').then(m => m.OPS_ROUTES),
          },
          // D-792 — the developer's fleet console (`/xrm/fleet/{deployments,
          // release-reports,publish,rollouts}`), present only in a build whose
          // `ATTOME_FLEET_CONSOLE` define is true (see its declaration above).
          // A literal path ahead of the entity wildcard below, like the others.
          // The sidebar group comes from the server's SidebarContributor, which
          // exists only when the server-side gate is open too.
          ...(typeof ATTOME_FLEET_CONSOLE !== 'undefined' && ATTOME_FLEET_CONSOLE
            ? [{
                path: 'fleet',
                providers: [provideLayerCatalog(
                  () => import('@attome/xrm/fleet').then(m => m.fleetEn),
                  () => import('@attome/xrm/fleet').then(m => m.fleetAr),
                )],
                canActivate: [authGuard, layerCatalogsReady],
                loadChildren: () => import('@attome/xrm/fleet').then(m => m.FLEET_ROUTES),
              }]
            : []),
          {
            // xrm/{module}/{...}/list   → entity list page
            // xrm/{module}/{...}/form   → entity form page (create)
            // xrm/{module}/{...}/form?id=UUID → entity form page (edit)
            // An xrm_{module}_{entity} logicalname maps to this path
            // (underscore -> '/'); every other prefix (trd_*, vertical,
            // project) is xrm/entity/{logicalname}/list|form
            // (entity-url.utils.ts, resolved by EntityRouterComponent). Must stay the
            // last sibling here — it's a bare wildcard (Angular does not
            // allow a wildcard route to have its own children, so it must
            // be a leaf) and would otherwise swallow 'dashboard' above it.
            path: '**',
            canActivate: [authGuard],
            canDeactivate: [keepsUnsavedWork],
            // Another record is the same address with another `?id=`: it counts as leaving.
            runGuardsAndResolvers: 'paramsOrQueryParamsChange',
            loadComponent: () => import('@attome/xrm/core/entity/dispatcher').then(m => m.EntityRouterComponent),
          },
        ],
      },
    ],
  },
];
