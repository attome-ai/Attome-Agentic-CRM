/*
 * @attome/xrm/portal — web portals, seen from the staff's side: their people,
 * roles, sign-up rules and erasure requests. What visitors of a portal see has
 * entry points of its own (portal/portal-shell, portal/store, …).
 */
export { PortalsComponent } from './portal-admin/portals.component';

// The forms of the record types this area has.
export { registerPortalEntityForms } from './provide-portal-entity-forms';
// The texts of these pages, for their route.
export { portalAdminAr, portalAdminEn } from './portal-admin.i18n';
