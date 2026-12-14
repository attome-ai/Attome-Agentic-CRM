import { ApplicationConfig, inject, isDevMode, provideAppInitializer, provideZonelessChangeDetection } from '@angular/core';
import { provideServiceWorker } from '@angular/service-worker';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideAnimationsAsync } from '@angular/platform-browser/animations/async';
import { BrandService, provideAttomeBase } from '@attome/base';
import { environment } from '../environments/environment';
import { routes } from './app.routes';
import { provideHostI18n } from './i18n/provide-host-i18n';
import { offlineShimInterceptor } from './offline-shim.interceptor';

// XRM form providers live in the lazy XRM route tree to keep them out of the
// website's eager bundle.
export const appConfig: ApplicationConfig = {
  providers: [
    // Redundant on Angular v21+ — `bootstrapApplication` already prepends the
    // zoneless scheduler and nothing here overrides it — but stated explicitly
    // so the intent survives. It is also a tripwire: adding
    // `provideZoneChangeDetection()` alongside it logs NG0408 in dev instead of
    // silently dragging zone.js scheduling back in.
    provideZonelessChangeDetection(),
    // No router view transitions: while one captures, the browser pauses
    // rendering and a fast second sidebar click could be lost. Pages and list
    // rows fade in with plain CSS animations instead (styles.css), which never
    // touch input.
    // No route preloader (AA14-T6): it built every route's injector after
    // the first navigation, and their catalogs pulled in every module. The
    // sign-in page prefetches the signed-in app instead (AA12-T1).
    provideRouter(routes, withComponentInputBinding()),
    provideAnimationsAsync(),
    // Guards and logout return XRM users to the canonical XRM login. The
    // public website keeps its separate, root-owned sign-in modal.
    provideAttomeBase({
      apiUrl: environment.apiUrl, portalKey: 'xrm', loginRoute: '/xrm/login',
      // B18-T8: entity reads and writes served on the device while offline.
      interceptors: [offlineShimInterceptor],
    }),
    provideHostI18n(),
    // B13-T8: the deployment's published brand colours, for the sign-in page
    // and everything after it. Not awaited: the product's own colours show
    // until it arrives, and a failure leaves them in place.
    provideAppInitializer(() => inject(BrandService).loadPublic()),
    // B19-T1: the installable app. The service worker caches the shell and
    // hash-named render plans, fetches a new version in the background and
    // applies it on the next open (or a reload from the update notice).
    // B19-T2: sw.js adds the share target to Angular's worker (ngsw-worker.js).
    provideServiceWorker('sw.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:30000',
    }),
  ],
};
