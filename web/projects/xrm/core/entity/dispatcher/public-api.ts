// Split out from `@attome/xrm/core/entity` (D-314 packaging: xrm barrel
// splitting) — EntityRouterComponent's route resolution and the generic list
// page are only needed by the wildcard entity route. Every per-entity form only
// needs the parent entry's widgets and EngineFormBase. The generic
// metadata-driven EntityFormComponent (and its EntityFormPageComponent
// wrapper) were removed: an entity opens in its published form, its form in
// code, or else the default form, all on the shared base form
// (@attome/xrm/core/entity/plan-form). EntityListComponent lives in
// `@attome/xrm/core/entity/kit` (AA14-T6), which this entry imports instead of
// the parent barrel, so the record list no longer downloads the record form;
// the system Documents page moved to the parent entry for the same reason.
// The generic list page is @attome/xrm/core/entity/list-page, which the router
// imports only on a list URL (AA14-T6).
export { MissingFormPageComponent }   from './pages/missing-form-page.component';
export { EntityRouterComponent }      from './entity-router.component';
