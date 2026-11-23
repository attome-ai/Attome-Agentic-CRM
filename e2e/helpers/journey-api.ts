import type { Page, Route } from '@playwright/test';

/**
 * AC5-T5: a stateful stand-in for the API, for journeys that change data. A
 * spec answers the calls it cares about in `handle` and keeps its own state
 * (a signed-in flag, a record store); everything else gets what the shell
 * needs to render. Like `mock-api.ts`, it proves the browser side only: the
 * requests the screens send and what they do with the answers, never the
 * server.
 */
export const ME = '00000000-0000-7000-8000-000000000001';

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  /** The `If-Match` header, when sent. */
  ifMatch?: string;
}

export interface Answer {
  status?: number;
  body?: unknown;
}

export type Handler = (call: Call) => Answer | undefined;

/** The shell's own reads, in their real shapes. */
const SHELL: Record<string, unknown> = {
  '/api/v1/sidebar/get': [],
  '/api/v1/apps': [],
  [`/api/v1/user_account/${ME}`]: { id: ME, row_version: 1, data: { id: ME, timezone: null } },
  '/api/v1/system/status': { read_only: false, degraded: [] },
  '/api/v1/ops/status/banner': null,
  '/api/v1/auth/oidc/providers': [],
  // Arrays where the screens expect them; the default list body is an object.
  '/api/v1/views': [],
  '/api/v1/currencies': [],
};

function corsHeaders(route: Route): Record<string, string> {
  return {
    'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  };
}

/**
 * Routes every `/api` request through `handle`, then the shell's reads. The
 * session read answers 401 until `signedIn()` is true, so the sign-in guard
 * behaves as it does with no session cookie.
 */
export async function journeyApi(page: Page, handle: Handler, signedIn: () => boolean = () => true): Promise<void> {
  await page.route(/\/api\//, async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders(route) });
      return;
    }
    const url = new URL(request.url());
    const raw = request.postData();
    let body: unknown = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const call: Call = {
      method: request.method(),
      path: url.pathname,
      query: url.searchParams,
      body,
      ifMatch: request.headers()['if-match'],
    };
    let answer = handle(call);
    if (!answer && call.path === '/api/v1/auth/session') {
      answer = signedIn()
        ? { body: { user_id: ME, email: 'e2e@example.test', idle_secs: 3600 } }
        : { status: 401, body: { code: 'unauthorized', message: 'unauthorized', status: 401 } };
    }
    if (!answer && call.path in SHELL) answer = { body: SHELL[call.path] };
    answer ??= { body: { items: [], total: 0, page: 1, page_size: 50 } };
    const status = answer.status ?? 200;
    await route.fulfill({
      status,
      headers: corsHeaders(route),
      contentType: 'application/json',
      body: status === 204 ? '' : JSON.stringify(answer.body ?? null),
    });
  });
}
