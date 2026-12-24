// @attome/xrm/portal/portal-shell — G12-T1: a web portal at `/p/:keyword`,
// its pages drawn by the page runtime through the portal's own API, with its
// shop and its community. Lazy-loaded by the host's `/p` route.
import type { Routes } from '@angular/router';

import { PortalConfirmEmailComponent, PortalForgotPasswordComponent, PortalNewPasswordComponent } from './portal-account.component';
import { PortalConsentComponent } from './portal-consent.component';
import { PortalHereComponent, PortalPageHostComponent } from './portal-pages.component';
import { PortalCommunityComponent, PortalShopComponent } from './portal-places.component';
import { PortalPrivacyComponent } from './portal-privacy.component';
import { PortalProfileComponent } from './portal-profile.component';
import { PortalShellComponent } from './portal-shell.component';
import { PortalLoginComponent, PortalTwoStepComponent } from './portal-sign-in.component';

export { PortalShellComponent, navigation } from './portal-shell.component';
export { PortalLoginComponent, PortalTwoStepComponent } from './portal-sign-in.component';
export { PortalConfirmEmailComponent, PortalForgotPasswordComponent, PortalNewPasswordComponent } from './portal-account.component';
export { PortalHereComponent, PortalPageHostComponent, STORE_PAGE_BLOCKS, replyOf } from './portal-pages.component';
export type { ReplyTarget } from './portal-pages.component';
export { PortalCommunityComponent, PortalShopComponent } from './portal-places.component';
export { PortalProfileComponent } from './portal-profile.component';
export { PortalConsentComponent } from './portal-consent.component';
export { PRIVACY_REQUEST_TYPES, PortalPrivacyComponent } from './portal-privacy.component';
export { PortalCreateFormComponent, createOf, formFields } from './portal-create-form.component';
export type { CreateTarget } from './portal-create-form.component';
export { PortalFieldComponent, valueFor } from './portal-field.component';
export { PortalPageData, portalFilters, schemaOf } from './portal-page-data';
export { PortalSiteService, wayBack } from './portal-site.service';
export type {
  PortalConsent, PortalEntityView, PortalField, PortalMe, PortalPage, PortalPageSummary, PortalPrivacyRequest, PortalStep,
} from './portal-site.service';

/** The routes under the host's `p`. The emailed links of `attome-portal` open the pages before the shell. */
export const PORTAL_SITE_ROUTES: Routes = [
  // A page's navigate target names the portal as `-` (it cannot know the keyword).
  { path: '-', children: [{ path: '**', component: PortalHereComponent }] },
  { path: ':keyword/login', component: PortalLoginComponent },
  { path: ':keyword/two-step', component: PortalTwoStepComponent },
  { path: ':keyword/forgot-password', component: PortalForgotPasswordComponent },
  { path: ':keyword/reset-password', component: PortalNewPasswordComponent },
  { path: ':keyword/accept-invitation', component: PortalNewPasswordComponent, data: { invited: true } },
  { path: ':keyword/verify-email', component: PortalConfirmEmailComponent },
  { path: ':keyword/verify-signup', component: PortalConfirmEmailComponent, data: { signup: true } },
  {
    path: ':keyword',
    component: PortalShellComponent,
    children: [
      { path: '', component: PortalPageHostComponent },
      { path: 'profile', component: PortalProfileComponent },
      { path: 'consent', component: PortalConsentComponent },
      { path: 'privacy', component: PortalPrivacyComponent },
      { path: 'shop', component: PortalShopComponent },
      { path: 'community', component: PortalCommunityComponent },
      { path: ':page', component: PortalPageHostComponent },
      { path: ':page/:id', component: PortalPageHostComponent },
    ],
  },
];
