import type { Routes } from '@angular/router';

/**
 * The signed-in app's routes, for the `xrm` route's `loadChildren` and for
 * the sign-in page's idle prefetch (AA12-T1).
 *
 * AA14-T6: the first xrm render waits on downloads that used to start one
 * after another: this route chunk, then xrm's English catalog (its
 * `layerCatalogsReady` guard), then the shell, then, on a record list or
 * form, the entity dispatcher. They start together here; the guard and the
 * routes' `loadComponent` then find their module already fetched (one module
 * record per URL). The dispatcher starts only on a list or form URL, so the
 * dashboard does not download the record list. A failed early fetch is
 * ignored: the guard or the route retries it and reports.
 */
export function loadXrmShellRoutes(path: string = currentPath()): Promise<Routes> {
  import('@attome/xrm/core/i18n-en/first').catch(() => undefined);
  // A screen that waits for the rest of the catalog (restOfXrmCatalog) starts
  // it now too, not once the guard runs about 0.6 s later on Fast 3G.
  if (!rendersWithFirstCatalog(path)) {
    import('@attome/xrm/core/i18n-en/rest').catch(() => undefined);
  }
  import('@attome/xrm/shell').catch(() => undefined);
  if (opensRecords(path)) {
    import('@attome/xrm/core/entity/dispatcher').catch(() => undefined);
  }
  // The generic list page is its own entry, which the router asks for only
  // once it runs; on a list URL it starts here, beside the router.
  if (opensRecords(path) && /\/list\/?$/.test(path)) {
    import('@attome/xrm/core/entity/list-page').catch(() => undefined);
  }
  // Every entity form extends the record-form code in core/entity, which the
  // form's own module only names once it has arrived.
  if (opensRecords(path) && /\/form\/?$/.test(path)) {
    import('@attome/xrm/core/entity').catch(() => undefined);
  }
  return import('./xrm-shell.routes').then(m => m.xrmShellRoutes);
}

/**
 * Whether the page opens on a signed-in xrm screen, whose downloads `main.ts`
 * starts before bootstrap. Not the sign-in page: it prefetches the app itself
 * once idle, and must not share the network with it first.
 */
export function startsSignedInApp(path: string = currentPath()): boolean {
  return /^\/xrm(\/|$)/.test(path) && !/^\/xrm\/(login|auth)(\/|$)/.test(path);
}

/** Whether `path` is a record list or form (`/xrm/entity/{e}/list`, `/xrm/{module}/{e}/form`). */
export function opensRecords(path: string): boolean {
  return /^\/xrm\/.+\/(list|form)\/?$/.test(path);
}

function currentPath(): string {
  return typeof location === 'undefined' ? '' : location.pathname;
}

/**
 * AA14-T6: whether the screen at `url` renders with the first part of xrm's
 * English catalog alone: the dashboard and record lists. Everything else waits
 * for the rest (`xrm-shell.routes.ts`).
 */
export function rendersWithFirstCatalog(url: string): boolean {
  const path = url.split(/[?#]/)[0].replace(/\/$/, '');
  return path === '/xrm' || path === '/xrm/dashboard' || /^\/xrm\/.+\/list$/.test(path);
}
