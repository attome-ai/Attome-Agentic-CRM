import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService, SESSION_RETRY_MS } from './auth.service';
import { ATTOME_CONFIG } from './config';
import type { ApiError } from './types';

/** The SDK sends, and answers, a promise turn later (Y9-T3). */
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('AuthService', () => {
  let httpMock: HttpTestingController;
  let navigateSpy: ReturnType<typeof vi.fn>;

  function setUp(config: { portalKey?: string; loginRoute?: string } = {}) {
    navigateSpy = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865', ...config } },
        { provide: Router, useValue: { navigate: navigateSpy } },
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    return TestBed.inject(AuthService);
  }

  afterEach(() => {
    httpMock?.verify();
  });

  it('starts logged out with no session and no API call', () => {
    const auth = setUp();
    expect(auth.isLoggedIn()).toBe(false);
    expect(auth.userId()).toBeNull();
  });

  // ── sessionReady (non-blocking bootstrap; D-129's wait moved to authGuard) ─

  it('sessionReady() issues exactly one GET /auth/session across many callers', async () => {
    const auth = setUp();
    auth.sessionReady().subscribe();
    auth.sessionReady().subscribe();
    // One request only — the app initializer and every guard share it.
    await tick();
    httpMock
      .expectOne('http://localhost:7865/api/v1/auth/session')
      .flush({ user_id: 'user-boot', email: 'boot@example.com' });
    await tick();

    let late: unknown = 'not-set';
    auth.sessionReady().subscribe(res => { late = res; });
    // A caller arriving after it resolved replays, rather than re-requesting.
    await tick();
    httpMock.expectNone('http://localhost:7865/api/v1/auth/session');
    expect(late).toEqual({ userId: 'user-boot', loggedIn: true });
  });

  it('a busy server is asked again, never taken for signed out', async () => {
    vi.useFakeTimers();
    try {
      const auth = setUp();
      let emitted: unknown = 'not-set';
      auth.sessionReady().subscribe(res => { emitted = res; });
      const url = 'http://localhost:7865/api/v1/auth/session';
      for (const [status, wait] of [[429, SESSION_RETRY_MS[0]], [503, SESSION_RETRY_MS[1]]] as const) {
        await vi.advanceTimersByTimeAsync(0);
        httpMock.expectOne(url).flush({ error: 'busy' }, { status, statusText: 'busy' });
        await vi.advanceTimersByTimeAsync(0);
        expect(emitted).toBe('not-set');
        await vi.advanceTimersByTimeAsync(wait);
      }
      httpMock.expectOne(url).flush({ user_id: 'user-boot', email: 'boot@example.com' });
      await vi.advanceTimersByTimeAsync(0);
      expect(auth.isLoggedIn()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sessionReady() does not emit until the server has answered', async () => {
    const auth = setUp();
    let emitted = false;
    auth.sessionReady().subscribe(() => { emitted = true; });

    await tick();
    const req = httpMock.expectOne('http://localhost:7865/api/v1/auth/session');
    // The guard must not be able to decide "logged out" on an in-flight
    // bootstrap — that is exactly the redirect-to-login bug a non-blocking
    // app initializer would otherwise introduce for a logged-in deep link.
    expect(emitted).toBe(false);
    expect(auth.isLoggedIn()).toBe(false);

    req.flush({ user_id: 'user-boot', email: 'boot@example.com' });
    await tick();
    expect(emitted).toBe(true);
    expect(auth.isLoggedIn()).toBe(true);
  });

  it('sessionReady() emits (logged out) rather than erroring when the backend is unreachable', async () => {
    vi.useFakeTimers();
    const auth = setUp();
    let resolved: unknown = 'not-set';
    let errored = false;
    auth.sessionReady().subscribe({
      next: res => { resolved = res; },
      error: () => { errored = true; },
    });
    // status 0 — connection refused, i.e. the backend is not running at all.
    await vi.advanceTimersByTimeAsync(0);
    for (const wait of [...SESSION_RETRY_MS, 0]) {
      httpMock.expectOne('http://localhost:7865/api/v1/auth/session').error(new ProgressEvent('error'), { status: 0, statusText: 'Unknown Error' });
      await vi.advanceTimersByTimeAsync(wait);
    }
    vi.useRealTimers();

    expect(errored).toBe(false);
    expect(resolved).toBeNull();
    expect(auth.isLoggedIn()).toBe(false);
  });

  // ── bootstrapSession (P-session-refresh-hardening, D-129) ──────────────────

  it('bootstrapSession() sets the session from a successful GET /auth/session', async () => {
    const auth = setUp();
    let resolved: unknown;
    auth.bootstrapSession().subscribe(res => { resolved = res; });
    await tick();
    httpMock
      .expectOne('http://localhost:7865/api/v1/auth/session')
      .flush({ user_id: 'user-boot', email: 'boot@example.com' });
    await tick();

    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.userId()).toBe('user-boot');
    expect(resolved).toEqual({ userId: 'user-boot', loggedIn: true });
  });

  it('bootstrapSession() resolves null and stays logged out on a 401 (no live session cookie)', async () => {
    const auth = setUp();
    let resolved: unknown = 'not-set';
    let errored = false;
    auth.bootstrapSession().subscribe({
      next: res => { resolved = res; },
      error: () => { errored = true; },
    });
    await tick();
    httpMock
      .expectOne('http://localhost:7865/api/v1/auth/session')
      .flush({ error: 'unauthorized', message: 'no session' }, { status: 401, statusText: 'Unauthorized' });
    await tick();

    expect(errored).toBe(false);
    expect(resolved).toBeNull();
    expect(auth.isLoggedIn()).toBe(false);
    expect(auth.userId()).toBeNull();
  });

  // ── refreshSession (P-session-refresh-hardening, D-129) ────────────────────

  it('refreshSession() sets the session on a successful POST /auth/refresh', async () => {
    const auth = setUp();
    auth.refreshSession().subscribe();
    await tick();
    httpMock.expectOne('http://localhost:7865/api/v1/auth/refresh').flush({ user_id: 'user-refreshed' });
    await tick();

    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.userId()).toBe('user-refreshed');
  });

  // ── Existing credential flows ───────────────────────────────────────────────

  it('login() sets the session signal', async () => {
    const auth = setUp();
    auth.login({ email: 'a@b.com', password: 'x' }).subscribe();
    await tick();
    httpMock.expectOne('http://localhost:7865/api/v1/auth/login').flush({ user_id: 'user-789' });
    await tick();

    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.userId()).toBe('user-789');
  });

  it('login() resolves an MFA challenge without setting a session', async () => {
    const auth = setUp();
    auth.login({ email: 'a@b.com', password: 'x' }).subscribe();
    await tick();
    httpMock
      .expectOne('http://localhost:7865/api/v1/auth/login')
      .flush({ mfa: 'required', pending_token: 'tok-abc' });
    await tick();

    expect(auth.isLoggedIn()).toBe(false);
  });

  it('verifyMfa() sets the session on a successful TOTP check', async () => {
    const auth = setUp();
    auth.verifyMfa({ pending_token: 'tok-abc', code: '123456' }).subscribe();
    await tick();
    httpMock.expectOne('http://localhost:7865/api/v1/auth/mfa/verify').flush({ user_id: 'user-mfa' });
    await tick();

    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.userId()).toBe('user-mfa');
  });

  it('confirmMfaEnrollment() sets the session and returns recovery codes', async () => {
    const auth = setUp();
    auth.confirmMfaEnrollment({ pending_token: 'tok-abc', code: '123456' }).subscribe();
    await tick();
    httpMock
      .expectOne('http://localhost:7865/api/v1/auth/mfa/pending-confirm')
      .flush({ user_id: 'user-new', recovery_codes: ['AAAA-BBBB'] });
    await tick();

    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.userId()).toBe('user-new');
  });

  it('logout() clears the session and navigates to the default login route', async () => {
    const auth = setUp();
    auth.restoreSession('user-1');

    auth.logout().subscribe();
    await tick();
    httpMock.expectOne('http://localhost:7865/api/v1/auth/logout').flush(null);
    await tick();

    expect(auth.isLoggedIn()).toBe(false);
    expect(auth.userId()).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith(['/login']);
  });

  it('logout() navigates to a configured loginRoute', async () => {
    const auth = setUp({ loginRoute: '/signin' });
    auth.restoreSession('user-1');

    auth.logout().subscribe();
    await tick();
    httpMock.expectOne('http://localhost:7865/api/v1/auth/logout').flush(null);
    await tick();

    expect(navigateSpy).toHaveBeenCalledWith(['/signin']);
  });

  // NGB-F1 — a failed sign-out must never look like a successful one: the
  // session stays live, the router does not move, and the caller gets the
  // sanitised ApiError so it can show "sign-out failed; you are still signed
  // in" and offer a retry.
  it('logout() failure keeps the session and rethrows the ApiError', async () => {
    const auth = setUp();
    auth.restoreSession('user-1');

    const settled = firstValueFrom(auth.logout()).catch((e: ApiError) => e);
    await tick();
    httpMock
      .expectOne('http://localhost:7865/api/v1/auth/logout')
      .flush({ error: 'internal_error', message: 'boom' }, { status: 500, statusText: 'Error' });
    await tick();

    const error = await settled;
    expect(error).toMatchObject({ status: 500, kind: 'internal' });
    expect(auth.isLoggedIn()).toBe(true);
    expect(auth.userId()).toBe('user-1');
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('clearSession() clears state without an API call', () => {
    const auth = setUp();
    auth.restoreSession('user-1');
    auth.clearSession();
    expect(auth.isLoggedIn()).toBe(false);
  });
});
