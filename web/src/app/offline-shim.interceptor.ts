import { HttpErrorResponse, HttpEvent, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { EnvironmentInjector, inject, runInInjectionContext } from '@angular/core';
import { Observable, catchError, from, switchMap, tap, throwError } from 'rxjs';

/** Requests the offline data path can answer: the record API and the schema. */
const API = /^(?:https?:\/\/[^/]+)?\/api\/v1\//;

type Offline = typeof import('@attome/xrm/offline');
let module: Promise<Offline> | null = null;
/** The offline module's import, an object so a spec can stand one in. */
export const offlineModule = { load: (): Promise<Offline> => import('@attome/xrm/offline') };
const load = (): Promise<Offline> => (module ??= offlineModule.load());
let loaded: Offline | null = null;

/**
 * AA14-T6: how long after the first schema answer the offline module (49k,
 * with its search index) loads to keep it. Loading it at once put it on the
 * network and the main thread just as a record form renders.
 */
export const KEEP_SCHEMA_DELAY_MS = 3_000;
const keepQueue: { injector: EnvironmentInjector; req: HttpRequest<unknown>; event: HttpEvent<unknown> }[] = [];
let keepScheduled = false;

/** Hands a schema answer to `keepSchema`: at once when the module is in,
 * otherwise queued until it loads, a while after the first screen. */
function keepLater(injector: EnvironmentInjector, req: HttpRequest<unknown>, event: HttpEvent<unknown>): void {
  if (loaded) {
    const m = loaded;
    runInInjectionContext(injector, () => m.keepSchema(req, event));
    return;
  }
  keepQueue.push({ injector, req, event });
  if (keepScheduled) return;
  keepScheduled = true;
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  const flush = () => void load().then(m => {
    loaded = m;
    for (const k of keepQueue.splice(0)) runInInjectionContext(k.injector, () => m.keepSchema(k.req, k.event));
  }).catch(() => {
    keepQueue.length = 0;
  }).finally(() => {
    keepScheduled = false;
  });
  setTimeout(() => (idle ? idle(flush, { timeout: 2_000 }) : flush()), KEEP_SCHEMA_DELAY_MS);
}

/**
 * B18-T8: the host's hook into `@attome/xrm/offline`'s data path, loaded
 * only when needed so the offline store and the rule evaluator stay out of
 * the first page's bundle. Offline (or when a request fails for want of a
 * network), an API request goes to `answerOffline`; online, schema answers
 * are handed to `keepSchema` for later.
 */
export const offlineShimInterceptor: HttpInterceptorFn = (req, next) => {
  if (!API.test(req.url)) return next(req);
  const injector = inject(EnvironmentInjector);
  const answer = (): Observable<HttpEvent<unknown>> =>
    from(load()).pipe(switchMap(m => runInInjectionContext(injector, () => m.answerOffline(req as HttpRequest<unknown>))));
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return answer();
  // Schema and list-view answers are kept for offline use (B18-T8, B18-T14).
  const isSchema = (req.method === 'GET' && (req.url.includes('/api/v1/schema/') || /\/api\/v1\/views\?/.test(req.urlWithParams)))
    || (req.method === 'POST' && /\/api\/v1\/query\/execute$/.test(req.url));
  return next(req).pipe(
    tap(event => {
      if (isSchema) keepLater(injector, req as HttpRequest<unknown>, event);
    }),
    catchError((e: unknown) => (e instanceof HttpErrorResponse && e.status === 0 ? answer() : throwError(() => e))),
  );
};
