import type { Routes } from '@angular/router';
import { prefetchVerticalForm } from './vertical-entity-modules';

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
  const page = recordPage(path);
  if (page) import('@attome/xrm/core/entity/dispatcher').catch(() => undefined);
  // The generic list page is its own entry, which the router asks for only
  // once it runs; on a list URL it starts here, beside the router.
  if (page === 'list') import('@attome/xrm/core/entity/list-page').catch(() => undefined);
  // The home page's dashboard embed, which the page asks for only once it
  // has rendered.
  if (/^\/xrm(\/dashboard)?\/?$/.test(path)) {
    import('@attome/xrm/dashboard/embed').catch(() => undefined);
  }
  // Every entity form extends the record-form code in core/entity, which the
  // form's own module only names once it has arrived.
  if (page === 'form') {
    import('@attome/xrm/core/entity').catch(() => undefined);
    // A vertical's form and its registration, which otherwise start only once
    // the route tree below has evaluated and registered its loaders.
    prefetchVerticalForm(currentEntityCandidates(path));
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

/**
 * Which page of a record type `path` opens: its list (`/xrm/entity/{e}` and
 * `…/list`) or a record (`…/form` and `…/{id}`); the longer
 * `/xrm/{module}/{e}/list` and `…/form` count too.
 */
export function recordPage(path: string): 'list' | 'form' | null {
  const match = /^\/xrm\/(?:entity\/[^/]+(?:\/(list|form|[0-9a-f]{8}-[0-9a-f-]{27}))?|.+\/(list|form))\/?$/i.exec(path);
  if (!match) return null;
  return (match[1] ?? match[2] ?? 'list') === 'list' ? 'list' : 'form';
}

function currentPath(): string {
  return typeof location === 'undefined' ? '' : location.pathname;
}

/**
 * AA14-T6: whether the screen at `url` renders with the first part of xrm's
 * English catalog alone: the dashboard and record lists and forms (the first
 * catalog holds every namespace an entity form names, which
 * first-catalog-forms.spec.ts checks). Everything else waits for the rest
 * (`xrm-shell.routes.ts`).
 */
export function rendersWithFirstCatalog(url: string): boolean {
  const path = url.split(/[?#]/)[0].replace(/\/$/, '');
  return path === '/xrm' || path === '/xrm/dashboard' || recordPage(path) !== null;
}

/**
 * The logical names a record URL may name: the one after `/xrm/entity/`, else
 * every tail of the path between `/xrm/` and `/list` or `/form`, joined with
 * `_` (`/xrm/bmd/work/package/list` gives `bmd_work_package`, `work_package`,
 * `package`). Only registered names start a loader, so the extra candidates
 * cost a `Map` lookup each.
 */
export function currentEntityCandidates(path: string): string[] {
  if (!recordPage(path)) return [];
  const named = /^\/xrm\/entity\/([^/]+)/.exec(path)?.[1] ?? path.replace(/^\/xrm\/|\/(?:list|form)\/?$/g, '');
  const segments = named.split('/').map(s => decodeURIComponent(s).replace(/-/g, '_'));
  return segments.map((_, i) => segments.slice(i).join('_'));
}
