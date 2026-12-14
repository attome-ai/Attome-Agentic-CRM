import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import { provideDeferredLayerCatalog, provideLayerCatalog, type LayerCatalog } from '@attome/base';

/** A catalog as base's i18n takes it. */
type Catalog = Awaited<ReturnType<LayerCatalog['loadAr']>>;

const loadXrmEnFirst = () => import('@attome/xrm/core/i18n-en/first').then(m => m.xrmEnFirst as Catalog);
const loadXrmEnRest = () => import('@attome/xrm/core/i18n-en/rest').then(m => m.xrmEnRest as Catalog);
const loadXrmAr = () => import('@attome/xrm/core/i18n-ar').then(m => m.xrmAr);
/** The Arabic catalog is one part, loaded with the first part's layer. */
const noMoreArabic = () => Promise.resolve({} as Catalog);

/**
 * Registers xrm's catalog. Put it in the `providers` of the route that mounts
 * xrm screens, with `canActivate: [layerCatalogsReady]` so the first xrm render
 * already has xrm's English (and Arabic, in an Arabic session).
 *
 * AA14-T6: English comes in two parts. The first render waits only for the
 * part the shell, the dashboard and the record list and form show
 * (`core/i18n-en/first`); the rest (`core/i18n-en/rest`) loads once the
 * browser is idle, and a route that needs it waits with
 * `allLayerCatalogsReady`.
 *
 * `en` passes the whole English catalog in directly instead of loading it, for
 * a test that renders at once without the route guard.
 */
export function provideXrmI18n(en?: Catalog): EnvironmentProviders {
  if (en) return provideLayerCatalog(en, loadXrmAr);
  return makeEnvironmentProviders([
    provideLayerCatalog(loadXrmEnFirst, loadXrmAr),
    provideDeferredLayerCatalog(loadXrmEnRest, noMoreArabic),
  ]);
}
