import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { allLayerCatalogsReady, AuthService, SdkService } from '@attome/base';
import { provideXrmI18n } from '@attome/xrm/core/i18n';
import { RECORD_LINK_ROUTE } from './record-link.route';
import { loadXrmShellRoutes } from './xrm-shell.load';

// Same rule as `authGuard`: wait for the one session bootstrap before
// branching, so /xrm never sends a logged-in user to the login page merely
// because the session round trip hadn't landed yet.
const xrmEntryGuard: CanActivateFn = () => {
  const auth   = inject(AuthService);
  const router = inject(Router);
  return auth.sessionReady().pipe(
    map(() => router.createUrlTree(auth.isLoggedIn() ? ['/xrm/dashboard'] : ['/xrm/login'])),
  );
};

// G12-T3: on a web portal's own domain, `/` opens that portal; anywhere
// else (or when the lookup fails) it opens the staff app as before.
const rootGuard: CanActivateFn = () => {
  const api    = inject(SdkService);
  const router = inject(Router);
  return api.get<{ keyword: string }>('/api/v1/portal-host').pipe(
    map(host => router.createUrlTree(['/p', host.keyword])),
    catchError(() => of(router.createUrlTree(['/xrm']))),
  );
};

// A page of @attome/xrm that opens without signing in: every text it may show
// is loaded before it renders, or it would show their codes.
const publicXrm = { providers: [provideXrmI18n()], canActivate: [allLayerCatalogsReady] };

export const routes: Routes = [
  {
    // The guard always answers with a redirect, so nothing renders here.
    path: '',
    pathMatch: 'full',
    canActivate: [rootGuard],
    children: [],
  },
  {
    // The guard always answers with a redirect (dashboard or login), so
    // nothing renders here.
    path: 'xrm',
    pathMatch: 'full',
    canActivate: [xrmEntryGuard],
    children: [],
  },
  {
    path: 'xrm/login',
    loadComponent: () => import('./pages/login/login.component').then(m => m.LoginComponent),
  },
  {
    path: 'register',
    loadComponent: () => import('./pages/register/register.component').then(m => m.RegisterComponent),
  },
  {
    // P-account-lifecycle — these three ship from `@attome/base/account`, their
    // own entry point (NGB-5.1a, D-760), so they load per route instead of
    // sitting in `main` (D-311 item 1: a dynamic import of the root barrel
    // could not tree-shake, a secondary entry point can).
    path: 'forgot-password',
    loadComponent: () => import('@attome/base/account').then(m => m.ForgotPasswordPageComponent),
    data: { backRoute: '/xrm/login' },
  },
  {
    path: 'reset-password',
    loadComponent: () => import('@attome/base/account').then(m => m.ResetPasswordPageComponent),
    data: { backRoute: '/xrm/login', successRoute: '/xrm/login' },
  },
  {
    path: 'verify-email',
    loadComponent: () => import('@attome/base/account').then(m => m.VerifyEmailPageComponent),
    data: { backRoute: '/xrm/login', successRoute: '/xrm/login' },
  },
  {
    // Where the server sends the browser back to after linking a sign-in or
    // stepping up through a provider; the page itself is inside the app.
    path: 'settings/security',
    redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/xrm/me/security'], { queryParams }),
  },
  {
    // Bundle-size follow-up: split into its own lazy-loaded routes file
    // (xrm-shell.routes.ts) specifically so `provideXrmEntityForms()` can be
    // a route-scoped provider instead of living in the root ApplicationConfig
    // — see that file's header comment for why.
    path: 'xrm',
    // AA14-T6: its downloads start together (`loadXrmShellRoutes`); the
    // sign-in page prefetches them when idle (AA12-T1).
    loadChildren: () => loadXrmShellRoutes(),
  },
  {
    // Solution 7 Phase 2 (design §10.5): the post-apply notification's route
    // is `/admin/release-reports/{id}` (`attome_api::changeset::report::
    // report_route`), and the notification bell navigates to it verbatim.
    // The page lives under `/xrm/admin`; without these redirects the link
    // would fall through to the Content Management catch-all below.
    path: 'admin/release-reports',
    pathMatch: 'full',
    redirectTo: '/xrm/admin/release-reports',
  },
  {
    path: 'admin/release-reports/:id',
    redirectTo: '/xrm/admin/release-reports/:id',
  },
  {
    // F5-T15: the hosted payment page a payment link opens. Public, no
    // session; ahead of the Content Management catch-all below.
    path: 'pay/:token',
    loadComponent: () => import('./pages/pay/pay-page.component').then(m => m.PayPageComponent),
  },
  {
    // Where the payment gateway sends the payer once they are through.
    path: 'pay/:token/return',
    data: { returned: true },
    loadComponent: () => import('./pages/pay/pay-page.component').then(m => m.PayPageComponent),
  },
  {
    // D9-T3: a quote's guest link. Public, no session; ahead of the Content
    // Management catch-all below.
    path: 'quote/:token',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/portal/quote-accept').then(m => m.QuoteAcceptComponent),
  },
  {
    // D20-T2: a booking page and the reschedule/cancel page its email links
    // to. Public, no session; ahead of the Content Management catch-all below.
    path: 'book/manage/:token',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/portal/booking').then(m => m.BookManageComponent),
  },
  {
    path: 'book/:slug',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/portal/booking').then(m => m.BookPageComponent),
  },
  {
    // M9-T3: the page an emailed approval link opens; the token is in the
    // fragment. Public, no session; ahead of the Content Management
    // catch-all below.
    path: 'approval-link',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/core/approvals').then(m => m.ApprovalLinkPageComponent),
  },
  {
    // K4-T1: the signer's page an emailed signing link opens. Public, no
    // session; ahead of the Content Management catch-all below.
    path: 'esign/:token',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/portal/esign').then(m => m.SignPageComponent),
  },
  {
    // What the other side of a contract opens from their review link. Public, no session.
    path: 'contract-review/:token',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/portal/contract-review').then(m => m.ContractReviewComponent),
  },
  // B16-T11: a record's QR link, `/r/{entity}/{id}`: sign in, then the record.
  RECORD_LINK_ROUTE,
  {
    // G12-T1: a web portal, `/p/:keyword/...`, with its shop and community.
    // Public route; the portal's own session authorizes every call. Ahead
    // of the Content Management catch-all below.
    path: 'p',
    ...publicXrm,
    loadChildren: () => import('@attome/xrm/portal/portal-shell').then(m => m.PORTAL_SITE_ROUTES),
  },
  {
    // E26-T2: the contact's preference page from a signed email link.
    // Public, no session; ahead of the Content Management catch-all below.
    path: 'preferences',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/portal/preferences').then(m => m.PreferencesComponent),
  },
  {
    // Work Intake self-service portal (M70, D-423): what is offered, asking
    // for it, and how a request stands. No session. Ahead of the Content
    // Management catch-all below.
    path: 'portal',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/service/portal').then(m => m.ServicePortalComponent),
  },
  {
    // Content Management (D-NNN) — lowest-priority catch-all. A published
    // page's custom URL (e.g. `/guide/templates`) is resolved here against
    // the public, anonymous `GET /api/v1/content/view` endpoint; the
    // component itself renders a real "Page not found" message when that
    // 404s, replacing the previous silent `redirectTo: ''`.
    path: '**',
    ...publicXrm,
    loadComponent: () => import('@attome/xrm/content/view').then(m => m.ContentPageViewComponent),
  },
];
