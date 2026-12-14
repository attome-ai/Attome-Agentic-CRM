/** How long to wait for an idle moment before prefetching anyway. */
export const IDLE_PRELOAD_TIMEOUT_MS = 4_000;

/**
 * AA12-T1: fetches the code of the screen a person is likely to open next
 * while the browser has nothing else to do: `load` runs at the next idle
 * moment (or after {@link IDLE_PRELOAD_TIMEOUT_MS}), and never when the
 * person asked the browser to save data or is on a 2G connection. A failed
 * fetch is ignored: the route that needs the code fetches it again.
 *
 * AA14-T6: this replaces a router `PreloadingStrategy`. Angular's route
 * preloader walks the whole route tree after the first navigation and builds
 * the injector of every route that declares `providers`, whatever the
 * strategy answers; each `provideLayerCatalog` among them then loaded its
 * module's English catalog, and with it the module, so the first screen
 * competed with a dozen large chunks (core admin, AI, migration, search,
 * portal) it never showed.
 */
export function prefetchWhenIdle(
  load: () => Promise<unknown>,
  nav: unknown = typeof navigator === 'undefined' ? undefined : navigator,
): void {
  if (!preloadAllowed(nav)) return;
  whenIdle(() => {
    load().catch(() => undefined);
  });
}

/** False when the person asked to save data or the connection is very slow. */
export function preloadAllowed(nav: unknown = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  const connection = (nav as { connection?: { saveData?: boolean; effectiveType?: string } } | undefined)?.connection;
  if (!connection) return true;
  return !connection.saveData && !/(^|-)2g$/.test(connection.effectiveType ?? '');
}

/** Runs `then` at the browser's next idle moment, or after the timeout without `requestIdleCallback`. */
function whenIdle(then: () => void): void {
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (idle) {
    idle(then, { timeout: IDLE_PRELOAD_TIMEOUT_MS });
  } else {
    setTimeout(then, IDLE_PRELOAD_TIMEOUT_MS);
  }
}
