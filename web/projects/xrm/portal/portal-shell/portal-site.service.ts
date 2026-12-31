import { Injectable, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiError, LangService, Page, SdkService, apiErrorOf, consumeReturnUrl } from '@attome/base';
import type { ChoiceOptions } from '@attome/xrm';
import type { PageDoc } from '@attome/xrm/core/page-runtime';
import { EMPTY, Observable, catchError, map, throwError } from 'rxjs';

/** The signed-in portal user (`GET /{keyword}/api/v1/me`). */
export interface PortalMe {
  id: string;
  name: string;
  email: string | null;
  username: string | null;
  row_version: number;
  /** What the portal lets its users change about themselves. */
  profile: Record<string, unknown>;
  /** What the fields of `profile` are called and hold, in the reader's language. */
  fields?: PortalField[];
}

/** One page in the portal's navigation (`GET /{keyword}/api/v1/pages`), or one of its places. */
export interface PortalPageSummary {
  name: string;
  /** The page's own type; `shop` and `community` are places the portal has itself. */
  page_type: string;
  title_en: string | null;
  title_ar: string | null;
}

/** A page as the portal renders it (`GET /{keyword}/api/v1/pages/{name}`). */
export interface PortalPage {
  id: string;
  name: string;
  entity_name: string | null;
  doc: PageDoc;
}

/** The portal's current terms and whether they are accepted. */
export interface PortalConsent {
  terms_version: string | null;
  privacy_version: string | null;
  accepted: boolean;
}

/** A record as a portal sees it. */
export interface PortalRecord {
  id: string;
  row_version: number;
  created_at: string | null;
  updated_at?: string | null;
  data: Record<string, unknown>;
}

/** One field as the portal describes it, in the reader's language. */
export interface PortalField {
  name: string;
  label: string | null;
  field_type: string;
  required: boolean;
  max_length?: number | null;
  readable?: boolean;
  writable: boolean;
  /** Whether a list can be narrowed and ordered by it. */
  filterable?: boolean;
  /** The type a link leads to, when this person may read that type. */
  lookup_entity: string | null;
  options: Partial<ChoiceOptions> | null;
}

/** A record type as the portal describes it to the signed-in person (`GET /{keyword}/api/v1/metadata/{entity}`). */
export interface PortalEntityView {
  entity: string;
  label?: string | null;
  /** The field its records are named by. */
  primary_name?: string | null;
  can_create: boolean;
  fields: PortalField[];
}

/** What a sign-in still asks for. */
export interface PortalSignIn {
  /** The portal wants a second step and this account has none yet. */
  mfa_enrollment_required?: boolean;
}

/** Another way to sign in than a password (`GET /{keyword}/api/v1/auth/oidc/providers`). */
export interface PortalProvider {
  key: string;
  display_name: string;
}

/**
 * What a provider's sign-in still needs: the second step's code, or the
 * password of the account it is to be linked to. Any answer uses it up.
 */
export interface PortalPending {
  kind: 'mfa' | 'link';
  id: string;
}

/** The key of a new authenticator, to scan or to type. */
export interface PortalSecondStep {
  secret: string;
  otpauth_uri: string;
}

/** One of the person's privacy requests. */
export interface PortalPrivacyRequest {
  id: string;
  request_type: string;
  status: string;
  requested_at: string;
  due_at: string | null;
  fulfilled_at: string | null;
}

/** What somebody may have to do before the portal opens: each its own page. */
const STEPS = ['login', 'two-step', 'consent'] as const;
export type PortalStep = (typeof STEPS)[number];

/** Where a portal starts. */
function homeOf(keyword: string): string {
  return `/p/${encodeURIComponent(keyword)}`;
}

/** Where somebody goes once a step is done: to the page of this portal they came for, else to its home. */
export function wayBack(route: ActivatedRoute, keyword: string): string {
  const home = homeOf(keyword);
  const url = consumeReturnUrl(route, home);
  return /^[/?]/.test(url.slice(home.length)) && url.startsWith(home) ? url : home;
}

/**
 * G12-T1: one web portal's API (`/{keyword}/api/v1/...`) for the portal
 * app: its session, the signed-in user, consent, its pages and its records.
 * Every call is the portal user's own; the server's role plan decides what
 * they may see and do. A call that needs a session sends whoever has none, or
 * whose session has ended, to sign in, and back to where they were after it.
 */
@Injectable({ providedIn: 'root' })
export class PortalSiteService {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);

  /** The portal the app shows, set by the shell from the route. */
  readonly keyword = signal<string | null>(null);
  /** Somebody looks at the pages for everybody without having signed in. */
  readonly guest = signal(false);
  /** Bumped when consent changes, so the shell reads the session again. */
  readonly changed = signal(0);

  private at(keyword: string, path: string): string {
    return `/${encodeURIComponent(keyword)}/api/v1/${path}`;
  }

  /** Opens the page of a step that comes first, and remembers what the person came for. */
  first(step: PortalStep, keyword = this.keyword() ?? ''): Promise<boolean> {
    const home = homeOf(keyword);
    const here = this.router.url;
    const [path] = here.split('?');
    if (path === `${home}/${step}`) return Promise.resolve(true);
    const wanted: unknown = STEPS.some(each => path === `${home}/${each}`) ? this.router.parseUrl(here).queryParams['returnUrl'] : here;
    return this.router.navigate(['/p', keyword, step], { queryParams: { returnUrl: !wanted || wanted === home ? null : wanted } });
  }

  /** A call only a member may make. */
  private asMember<T>(call: Observable<T>): Observable<T> {
    return call.pipe(catchError((e: ApiError) => {
      if (e.status !== 401) return throwError(() => e);
      void this.first('login');
      return EMPTY;
    }));
  }

  /** What a part of a page asks for: a page for everybody goes without the parts a guest may not see. */
  private asPart<T>(call: Observable<T>): Observable<T> {
    return this.guest()
      ? call.pipe(catchError((e: ApiError) => throwError(() => (e.status === 401 ? apiErrorOf(403, { error: 'forbidden' }, null) : e))))
      : this.asMember(call);
  }

  /** The names in an answer follow the reader's language. */
  private readable(): { query: Record<string, string> } {
    return { query: { locale: this.lang.intlLocale() } };
  }

  // ── Signing in ─────────────────────────────────────────────────────────────

  login(keyword: string, login: string, password: string, code?: string): Observable<PortalSignIn> {
    return this.sdk.post<PortalSignIn>(this.at(keyword, 'auth/login'), { body: { login, password, code: code || undefined } });
  }

  providers(keyword: string): Observable<PortalProvider[]> {
    return this.sdk.get<Page<PortalProvider>>(this.at(keyword, 'auth/oidc/providers')).pipe(map(p => p.items));
  }

  /** Where the browser goes to sign in with a provider. */
  startOf(keyword: string, provider: PortalProvider): string {
    return this.at(keyword, `auth/oidc/${encodeURIComponent(provider.key)}/start`);
  }

  /** Finishes a provider's sign-in. */
  finish(keyword: string, { kind, id: pending }: PortalPending, password: string, code: string): Observable<PortalSignIn> {
    return this.sdk.post<PortalSignIn>(this.at(keyword, `auth/oidc/${kind}`), {
      body: kind === 'mfa' ? { pending, code } : { pending, password, code: code || undefined },
    });
  }

  logout(keyword: string): Observable<unknown> {
    return this.sdk.post(this.at(keyword, 'auth/logout'), { body: {} });
  }

  /** Sends a link for a new password; the answer is the same for every address. */
  askForPassword(keyword: string, email: string): Observable<unknown> {
    return this.sdk.post(this.at(keyword, 'auth/reset-request'), { body: { email } });
  }

  /** The password somebody chose from a reset link, or from their invitation. */
  choosePassword(keyword: string, token: string, password: string, invited: boolean): Observable<unknown> {
    return this.sdk.post(this.at(keyword, invited ? 'auth/invitation/accept' : 'auth/reset-confirm'), { body: { token, password } });
  }

  /** Confirms the address a link was sent to: of a new account, or one added to an account. */
  confirmEmail(keyword: string, token: string, signup: boolean): Observable<unknown> {
    return this.sdk.post(this.at(keyword, signup ? 'auth/signup/verify' : 'auth/email/verify'), { body: { token } });
  }

  startSecondStep(keyword: string): Observable<PortalSecondStep> {
    return this.sdk.post<PortalSecondStep>(this.at(keyword, 'auth/mfa/enroll'), { body: {} });
  }

  /** Turns the second step on; the recovery codes are shown this once. */
  confirmSecondStep(keyword: string, code: string): Observable<string[]> {
    return this.sdk.post<{ recovery_codes: string[] }>(this.at(keyword, 'auth/mfa/confirm'), { body: { code } })
      .pipe(map(answer => answer.recovery_codes ?? []));
  }

  // ── The signed-in person ───────────────────────────────────────────────────

  /** Who is signed in. It fails with 401 for a guest, and with 403 while the account still needs a second step. */
  session(keyword: string): Observable<PortalMe> {
    return this.sdk.get<PortalMe>(this.at(keyword, 'me'), this.readable());
  }

  me(keyword: string): Observable<PortalMe> {
    return this.asMember(this.session(keyword));
  }

  updateProfile(keyword: string, changes: Record<string, unknown>, rowVersion: number): Observable<PortalMe> {
    return this.asMember(this.sdk.patch<PortalMe>(this.at(keyword, 'me'), { ...this.readable(), body: changes, ifMatch: rowVersion }));
  }

  consent(keyword: string): Observable<PortalConsent> {
    return this.asMember(this.sdk.get<PortalConsent>(this.at(keyword, 'me/consent')));
  }

  acceptConsent(keyword: string, { terms_version, privacy_version }: PortalConsent): Observable<unknown> {
    return this.asMember(this.sdk.post(this.at(keyword, 'me/consent'), { body: { terms_version, privacy_version } }));
  }

  privacyRequests(keyword: string): Observable<PortalPrivacyRequest[]> {
    return this.asMember(this.sdk.get<PortalPrivacyRequest[]>(this.at(keyword, 'me/privacy-requests')));
  }

  requestPrivacy(keyword: string, request_type: string, password: string): Observable<PortalPrivacyRequest> {
    return this.asMember(this.sdk.post<PortalPrivacyRequest>(this.at(keyword, 'me/privacy-requests'), { body: { request_type, password } }));
  }

  // ── Pages and records ──────────────────────────────────────────────────────

  /** The pages somebody may open: a guest those for everybody. */
  pages(keyword: string): Observable<PortalPageSummary[]> {
    return this.sdk.get<Page<PortalPageSummary>>(this.at(keyword, 'pages')).pipe(map(p => p.items));
  }

  page(keyword: string, name: string): Observable<PortalPage> {
    return this.asMember(this.sdk.get<PortalPage>(this.at(keyword, `pages/${encodeURIComponent(name)}`)));
  }

  describe(keyword: string, entity: string): Observable<PortalEntityView> {
    return this.asPart(this.sdk.get<PortalEntityView>(this.at(keyword, `metadata/${encodeURIComponent(entity)}`), this.readable()));
  }

  /** The newest records first, unless `query` orders them; its other keys narrow them. */
  records(keyword: string, entity: string, query: Record<string, string>): Observable<Page<PortalRecord>> {
    return this.asPart(this.sdk.get<Page<PortalRecord>>(this.at(keyword, `records/${encodeURIComponent(entity)}`), { query }));
  }

  record(keyword: string, entity: string, id: string): Observable<PortalRecord> {
    return this.asPart(this.sdk.get<PortalRecord>(this.at(keyword, `records/${encodeURIComponent(entity)}/${encodeURIComponent(id)}`)));
  }

  create(keyword: string, entity: string, data: Record<string, unknown>): Observable<unknown> {
    return this.asMember(this.sdk.post(this.at(keyword, `records/${encodeURIComponent(entity)}`), { body: data }));
  }
}
