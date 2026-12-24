import { computed, inject, Injectable, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Router } from '@angular/router';
import { Observable, catchError, defer, firstValueFrom, from, map, of, retry, shareReplay, switchMap, tap, throwError, timer } from 'rxjs';
import { SdkService } from './sdk.service';
import { ConditionalCache } from './conditional-cache';
import { PASSKEY_BROWSER } from './passkey';
import { ATTOME_CONFIG } from './config';
import {
  Ack,
  ApiError,
  ApiKeyCreated,
  AuthResponse,
  CreateApiKeyRequest,
  GoogleAuthRequest,
  GoogleConfigInfo,
  IdentityLinkInfo,
  LoginRequest,
  MfaChallenge,
  MfaEnrollResponse,
  MfaPendingConfirmResponse,
  MfaPendingEnrollBody,
  MfaRecoveryCodes,
  MfaStatus,
  MfaVerifyBody,
  OidcProviderInfo,
  RegisterRequest,
  RegistrationConfigInfo,
  ResetConfirmBody,
  ResetRequestBody,
  Session,
  SessionInfo,
  VerifyEmailConfirmBody,
  isMfaChallenge,
} from './types';

/** Q20-T3: a proof-of-work challenge (`GET /api/v1/auth/challenge`). */
export interface PowChallenge {
  challenge:  string;
  nonce:      string;
  difficulty: number;
  /** Unix seconds. */
  expires_at: number;
}

/** The waits between attempts at a session check the server did not answer. */
export const SESSION_RETRY_MS: readonly number[] = [1_000, 3_000, 6_000];

/** An answer that says nothing about the request: too busy, broken or unreachable. */
export function isTransient(e: ApiError): boolean {
  return e.status === 0 || e.status === 429 || e.status >= 500;
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly sdk    = inject(SdkService);
  private readonly passkeys = inject(PASSKEY_BROWSER);
  private readonly conditional = inject(ConditionalCache);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly config = inject(ATTOME_CONFIG);

  // ── Signals ───────────────────────────────────────────────────────────────

  // P-session-refresh-hardening (D-129): in-memory only, resolved from the
  // server via `bootstrapSession()` — never a client-side marker (localStorage
  // or otherwise). Starts `null` (logged out) until bootstrap resolves.
  private readonly _session = signal<Session | null>(null);

  readonly session    = this._session.asReadonly();
  readonly isLoggedIn = computed(() => this._session()?.loggedIn === true);
  /** The signed-in person as the server last described them; `null` until it has. */
  readonly profile = signal<SessionInfo | null>(null);
  readonly userId     = computed(() => this._session()?.userId ?? null);

  // The single session bootstrap of this page load, shared by `provide.ts`'s
  // app initializer (which starts it) and `authGuard` (which awaits it), so
  // there is exactly one `GET /auth/session` no matter which runs first.
  private sessionBootstrap: Observable<Session | null> | null = null;

  // ── Methods ───────────────────────────────────────────────────────────────

  register(req: RegisterRequest): Observable<AuthResponse> {
    return this.sdk.post<AuthResponse>('/api/v1/auth/register', { body: req }).pipe(
      tap(res => this.setSession(res.user_id)),
    );
  }

  /**
   * P2.8 step 7 (D-069) — a correct password no longer always mints a
   * session: check `isMfaChallenge(res)` before assuming `res.user_id`. On a
   * challenge, no cookies were set — the caller must continue via
   * `verifyMfa`/`verifyMfaRecovery` or `startMfaEnrollment`/`confirmMfaEnrollment`.
   */
  login(req: LoginRequest): Observable<AuthResponse | MfaChallenge> {
    return this.sdk.post<AuthResponse | MfaChallenge>('/api/v1/auth/login', { body: req }).pipe(
      tap(res => { if (!isMfaChallenge(res)) this.setSession(res.user_id); }),
    );
  }

  /** Completes an `MfaChallenge` (`mfa: 'required'`) with a live TOTP code. */
  verifyMfa(req: MfaVerifyBody): Observable<AuthResponse> {
    return this.sdk.post<AuthResponse>('/api/v1/auth/mfa/verify', { body: req }).pipe(
      tap(res => this.setSession(res.user_id)),
    );
  }

  /**
   * Q6-T2: signs in with a passkey alone, where a role of the person allows
   * it (403 otherwise). Asks the browser for any passkey it holds for this
   * site; rejects when the person cancels.
   */
  signInWithPasskey(): Observable<AuthResponse> {
    return this.sdk.post<{ options: unknown }>('/api/v1/auth/passkey/start', { body: {} }).pipe(
      switchMap(started => from(this.passkeys.get(started.options))),
      switchMap(response => this.sdk.post<AuthResponse>('/api/v1/auth/passkey/verify', { body: { response } })),
      tap(res => this.setSession(res.user_id)),
    );
  }

  /**
   * Q6-T2: completes an `MfaChallenge` (`mfa: 'required'`) with one of the
   * person's passkeys.
   */
  verifyMfaPasskey(pendingToken: string, remember = false): Observable<AuthResponse> {
    return this.sdk.post<{ options: unknown }>('/api/v1/auth/mfa/passkey/start', { body: { pending_token: pendingToken } }).pipe(
      switchMap(started => from(this.passkeys.get(started.options))),
      switchMap(response => this.sdk.post<AuthResponse>('/api/v1/auth/mfa/passkey/verify', { body: {
        pending_token: pendingToken, response, remember,
      } })),
      tap(res => this.setSession(res.user_id)),
    );
  }

  /** Same as `verifyMfa` but via a single-use recovery code. */
  verifyMfaRecovery(req: MfaVerifyBody): Observable<AuthResponse> {
    return this.sdk.post<AuthResponse>('/api/v1/auth/mfa/verify-recovery', { body: req }).pipe(
      tap(res => this.setSession(res.user_id)),
    );
  }

  /** Completes an `MfaChallenge` (`mfa: 'enrollment_required'`) — forced first-time enrollment. */
  startMfaEnrollment(req: MfaPendingEnrollBody): Observable<MfaEnrollResponse> {
    return this.sdk.post<MfaEnrollResponse>('/api/v1/auth/mfa/pending-enroll', { body: req });
  }

  /** Confirms forced enrollment with the first live TOTP code — issues the session. */
  confirmMfaEnrollment(req: MfaVerifyBody): Observable<MfaPendingConfirmResponse> {
    return this.sdk.post<MfaPendingConfirmResponse>('/api/v1/auth/mfa/pending-confirm', { body: req }).pipe(
      tap(res => this.setSession(res.user_id)),
    );
  }

  /** Self-service (session-gated): whether the current account has MFA enrolled. */
  getMfaStatus(): Observable<MfaStatus> {
    return this.sdk.get<MfaStatus>('/api/v1/auth/mfa/status');
  }

  /** Self-service: starts (or restarts) enrollment — returns the QR/secret to render. */
  enrollMfa(): Observable<MfaEnrollResponse> {
    return this.sdk.post<MfaEnrollResponse>('/api/v1/auth/mfa/enroll', { body: {} });
  }

  /** Self-service: confirms enrollment with the first live code — returns the one-time recovery-code batch. */
  confirmMfa(code: string): Observable<MfaRecoveryCodes> {
    return this.sdk.post<MfaRecoveryCodes>('/api/v1/auth/mfa/confirm', { body: { code } });
  }

  /** Self-service: turns MFA off — requires a live TOTP or recovery code as proof of possession. */
  disableMfa(code: string): Observable<Ack> {
    return this.sdk.post<Ack>('/api/v1/auth/mfa/disable', { body: { code } });
  }

  /** Self-service: invalidates the whole recovery-code batch and issues a fresh one. */
  regenerateMfaRecoveryCodes(code: string): Observable<MfaRecoveryCodes> {
    return this.sdk.post<MfaRecoveryCodes>('/api/v1/auth/mfa/recovery-codes/regenerate', { body: { code } });
  }

  loginWithGoogle(req: GoogleAuthRequest): Observable<AuthResponse> {
    return this.sdk.post<AuthResponse>('/api/v1/auth/google', { body: req }).pipe(
      tap(res => this.setSession(res.user_id)),
    );
  }

  /** P-frontend-baseline step 5 — the Google Sign-In button renders only if `client_id` is non-null; no client id baked into config. */
  getGoogleConfig(): Observable<GoogleConfigInfo> {
    return this.sdk.get<GoogleConfigInfo>('/api/v1/auth/google/config');
  }

  /** P2.8 step 5 — provider buttons render from this list; no client id baked into config. */
  getOidcProviders(): Observable<OidcProviderInfo[]> {
    return this.sdk.get<OidcProviderInfo[]>('/api/v1/auth/oidc/providers');
  }

  /** Q5-T10: puts enrolling off within the grace period and signs in. */
  postponeMfa(pendingToken: string): Observable<AuthResponse> {
    return this.sdk.post<AuthResponse>('/api/v1/auth/mfa/postpone', { body: { pending_token: pendingToken } }).pipe(
      tap(res => this.setSession(res.user_id)),
    );
  }

  /** Q1-T14: the sign-in provider a verified email domain sends this address
   *  to, or `null` to sign in with a password. */
  discoverOidc(email: string): Observable<{ provider?: string | null }> {
    return this.sdk.post<{ provider?: string | null }>('/api/v1/auth/oidc/discover', { body: { email } });
  }

  /** P-registration-gating (D-128) — the register page/login page's sign-up link consult this to decide whether to render at all. */
  getRegistrationConfig(): Observable<RegistrationConfigInfo> {
    return this.sdk.get<RegistrationConfigInfo>('/api/v1/auth/register/config');
  }

  /**
   * Q20-T3: a proof-of-work challenge, when that is the challenge in force
   * (a 404 otherwise). Solve it and send `{challenge}:{answer}` as the
   * sign-in's `captcha_token`.
   */
  getPowChallenge(): Observable<PowChallenge> {
    return this.sdk.get<PowChallenge>('/api/v1/auth/challenge');
  }

  /**
   * Full top-level navigation to the IdP, not an XHR — the authorization-code
   * flow is a browser redirect round-trip; the callback sets session cookies
   * and redirects back here, so there is nothing for this method to return.
   */
  loginWithOidc(providerKey: string): void {
    window.location.href = `${this.config.apiUrl}/api/v1/auth/oidc/${encodeURIComponent(providerKey)}/login`;
  }

  /** P-federation-linking-policy §4.3(a) — self-service: which providers are already linked to the logged-in account. */
  getIdentityLinks(): Observable<IdentityLinkInfo[]> {
    return this.sdk.get<IdentityLinkInfo[]>('/api/v1/auth/identity-links');
  }

  /**
   * P-federation-linking-policy §4.3(a) — starts the session-gated linking
   * flow for an OIDC provider. Full top-level navigation, same reasoning as
   * `loginWithOidc`: this is a protected route (unlike `/oidc/{provider}/login`),
   * so it only works while a session cookie is already attached, and the
   * callback lands back on `/settings/security` with a `identity_linked=1`/
   * `identity_link_conflict=1`/`identity_link_error=1` query param.
   */
  linkOidcIdentity(providerKey: string): void {
    window.location.href = `${this.config.apiUrl}/api/v1/auth/identity-link/oidc/${encodeURIComponent(providerKey)}`;
  }

  /**
   * P-federation-linking-policy §4.3(a) extended to Google — unlike
   * `linkOidcIdentity` (full-page redirect through an IdP),
   * Google's credential arrives synchronously from the GSI SDK already
   * running on this page, so this is a direct POST, not a navigation. Session-
   * gated (`/api/v1/auth/identity-link/google`, not the `/api/v1/auth/google`
   * login endpoint) — links to the caller's own already-authenticated
   * account; the backend rejects a credential whose email doesn't match it.
   */
  linkGoogleIdentity(credential: string): Observable<void> {
    return this.sdk.post<void>('/api/v1/auth/identity-link/google', { body: { credential } });
  }

  /**
   * Self-service API-key creation for the logged-in account. Guarded by a
   * step-up (D-510, operation `api_key_create`): without one it fails with
   * `kind: 'reauth_required'`, so call it through `StepUpService.run`. The
   * response's `secret` is shown once and can never be read again.
   */
  createApiKey(req: CreateApiKeyRequest): Observable<ApiKeyCreated> {
    return this.sdk.post<ApiKeyCreated>('/api/v1/auth/api-keys', { body: req });
  }

  /**
   * NGB-F1. The local session is cleared and the redirect happens **only**
   * once the server has confirmed the cookies are gone — a 500, a 401 or a
   * dropped connection leaves the caller signed in and rethrows the sanitised
   * `ApiError` untouched, so the caller can say "sign-out failed; you are
   * still signed in" and offer a retry. Never swallow it: on a shared machine
   * a silently failed sign-out walks away with a live session.
   *
   * Q1-T10: a session from an OIDC provider answers the provider's sign-out
   * page as `redirect`; the browser goes there so the provider ends its
   * session too, and the provider sends it back to the app.
   */
  logout(): Observable<void> {
    return this.sdk.post<{ redirect?: string | null } | null>('/api/v1/auth/logout', { body: {} }).pipe(
      tap(res => {
        this.clearSession();
        const redirect = res?.redirect;
        if (redirect) {
          this.document.location.assign(redirect);
        } else {
          this.router.navigate([this.config.loginRoute ?? '/login']);
        }
      }),
      map(() => undefined),
    );
  }

  /**
   * Idempotent, shared handle on this page load's one session bootstrap.
   * The first caller starts `GET /api/v1/auth/session`; every later caller
   * gets the same result replayed (`shareReplay(1)`) — including after it
   * has already completed, so a guard running long after bootstrap resolved
   * emits immediately instead of issuing a second round trip.
   *
   * Read `isLoggedIn()`/`session()` after this emits rather than using the
   * emitted value: a login that happened *after* bootstrap has updated the
   * signals, but the replayed value is still bootstrap's original answer.
   */
  sessionReady(): Observable<Session | null> {
    this.sessionBootstrap ??= this.bootstrapSession().pipe(shareReplay(1));
    return this.sessionBootstrap;
  }

  /**
   * P-session-refresh-hardening (D-129) — the sole source of "am I logged
   * in" truth. Resolves the in-memory session from the server, never from a
   * client-side marker. A failure (no live session cookie) is an expected,
   * non-error outcome — resolves `null`, doesn't throw. A busy or unreachable
   * server (429, 5xx, no answer) says nothing about the session, so it is asked
   * again before the person is treated as signed out.
   *
   * Prefer `sessionReady()`, which de-duplicates this across the app
   * initializer and every guard. Call this directly only to force a fresh
   * re-read of server-side session state.
   */
  bootstrapSession(): Observable<Session | null> {
    return this.sdk.get<SessionInfo>('/api/v1/auth/session').pipe(
      retry({
        count: SESSION_RETRY_MS.length,
        delay: (e: ApiError, attempt) => isTransient(e) ? timer(SESSION_RETRY_MS[attempt - 1]) : throwError(() => e),
      }),
      map(res => {
        const session: Session = { userId: res.user_id, loggedIn: true };
        this._session.set(session);
        this.profile.set(res);
        return session;
      }),
      catchError(() => {
        this._session.set(null);
        return of(null);
      }),
    );
  }

  /**
   * Rotates the refresh cookie and mints a new access token
   * (P-session-refresh-hardening, D-129). Called by `authInterceptor`'s
   * coordinated single-flight refresh on a 401 — feature code should never
   * call this directly.
   */
  refreshSession(): Observable<AuthResponse> {
    const send = this.sdk.post<AuthResponse>('/api/v1/auth/refresh', { body: {} });
    // Every open tab shares one refresh cookie, and it works once: two tabs
    // renewing together would sign the slower one out. They take turns, so the
    // second sends the cookie the first one received.
    const locks = globalThis.navigator?.locks;
    const inTurn = locks
      ? defer(() => locks.request('attome-session-refresh', () => firstValueFrom(send)))
      : send;
    return inTurn.pipe(tap(res => this.setSession(res.user_id)));
  }

  /**
   * Sets the in-memory session directly without a round trip — e.g. a
   * component that already knows the user id from a response body it
   * handled itself. Rare: most flows should rely on `setSession` (internal,
   * via a `tap` on the relevant API call) or `bootstrapSession` instead.
   */
  restoreSession(userId: string): void {
    this.setSession(userId);
  }

  /**
   * Always resolves with `{ ok: true }` regardless of whether `email`
   * matched an account (backend is enumeration-safe — never branch UI
   * behavior on this beyond "request sent").
   */
  requestPasswordReset(req: ResetRequestBody): Observable<Ack> {
    return this.sdk.post<Ack>('/api/v1/auth/reset-request', { body: req });
  }

  confirmPasswordReset(req: ResetConfirmBody): Observable<Ack> {
    return this.sdk.post<Ack>('/api/v1/auth/reset-confirm', { body: req });
  }

  /** A new confirmation link; the answer never says whether the address has an account. */
  requestEmailVerification(req: ResetRequestBody): Observable<Ack> {
    return this.sdk.post<Ack>('/api/v1/auth/verify-email/request', { body: req });
  }

  confirmEmailVerification(req: VerifyEmailConfirmBody): Observable<Ack> {
    return this.sdk.post<Ack>('/api/v1/auth/verify-email/confirm', { body: req });
  }

  clearSession(): void {
    this._session.set(null);
    this.profile.set(null);
    // AA7-T11: no remembered answer outlives the user it was fetched for.
    this.conditional.clear();
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private setSession(userId: string): void {
    if (this.profile()?.user_id !== userId) this.profile.set(null);
    this._session.set({ userId, loggedIn: true });
  }
}
