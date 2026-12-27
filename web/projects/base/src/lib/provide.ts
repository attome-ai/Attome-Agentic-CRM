import { EnvironmentProviders, Injector, inject, isDevMode, makeEnvironmentProviders, provideAppInitializer } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { metadataVersionInterceptor } from './metadata-version';
import {
  TRANSLOCO_MISSING_HANDLER,
  provideTransloco,
  translocoConfig,
  TRANSLOCO_TRANSPILER,
} from '@jsverse/transloco';
import { ATTOME_CONFIG, AttomeBaseConfig } from './config';
import { authInterceptor } from './auth.interceptor';
import { impersonationInterceptor } from './impersonation.service';
import { languageInterceptor } from './language.interceptor';
import { workspaceInterceptor } from './workspace-state';
import { AuthService } from './auth.service';
import { ERROR_TEXT } from './sdk.service';
import type { ApiError } from './types';
import { InMemoryTranslocoLoader } from './i18n/transloco.loader';
import { WarnOnceMissingHandler } from './i18n/missing-handler';
import { IcuTranspiler } from './i18n/icu.transpiler';
import { LangService } from './lang.service';
import { ATTOME_LANGUAGES, DEFAULT_LANGUAGES, LanguageDef } from './i18n/languages';

/**
 * P-i18n-a11y §4.1 — the runtime catalog-library wiring (Transloco chosen
 * over `@angular/localize` per that plan's own rationale: this app's
 * LangService.toggle() is already a live in-session switch, which
 * `@angular/localize`'s one-bundle-per-locale model can't reproduce without
 * a page reload). Exported separately from provideAttomeBase() so
 * lang.service.spec.ts/translate.pipe.spec.ts can provide just this,
 * without pulling in HTTP/auth/session-bootstrap providers a pure i18n unit
 * test has no use for.
 *
 * B20-T1: `languages` lists the languages the interface offers (English and
 * Arabic by default); each falls back through its chain to English.
 */
export function provideAttomeI18n(languages: readonly LanguageDef[] = DEFAULT_LANGUAGES): EnvironmentProviders {
  const codes = languages.map(l => l.code);
  return makeEnvironmentProviders([
    { provide: ATTOME_LANGUAGES, useValue: languages },
    provideTransloco({
      config: translocoConfig({
        availableLangs: codes,
        defaultLang: 'en',
        fallbackLang: 'en',
        reRenderOnLangChange: true,
        prodMode: !isDevMode(),
        // NGB-3.5 / OD-10 — an ar-missing key resolves against `en` instead of
        // rendering its own raw key; parity is still enforced by
        // catalog-coverage.spec.ts. `logMissingKey` is off because
        // WarnOnceMissingHandler below is the one warning, and it fires in
        // production too (the default is dev-only).
        missingHandler: { useFallbackTranslation: true, logMissingKey: false },
      }),
      loader: InMemoryTranslocoLoader,
    }),
    { provide: TRANSLOCO_MISSING_HANDLER, useClass: WarnOnceMissingHandler },
    // ICU messages (plurals, select, `{param}`), formatted without `eval`: the
    // Content-Security-Policy forbids it (i18n/icu.transpiler.ts).
    { provide: TRANSLOCO_TRANSPILER, useFactory: () => new IcuTranspiler() },
    {
      provide: ERROR_TEXT,
      useFactory: () => {
        const injector = inject(Injector);
        return (error: ApiError) => injector.get(LangService).errorText(error);
      },
    },
    // The Arabic catalog is a lazy chunk (i18n/catalogs.ts). When the saved
    // language is Arabic, hold the first render until it has landed — a few
    // milliseconds from the same origin — so an Arabic user never sees the
    // English UI flash first. An English session resolves immediately.
    provideAppInitializer(() => inject(LangService).ready),
  ]);
}

/**
 * P-session-refresh-hardening (D-129): resolves the in-memory session from
 * `GET /api/v1/auth/session` — the app never starts from a client-side
 * "logged in" marker.
 *
 * This *starts* the bootstrap and returns immediately rather than awaiting
 * it. Returning the promise (as it originally did) made Angular hold the
 * first paint until the round trip settled, so every page load — including
 * the public landing and login pages, which need no session at all — waited
 * on the backend, and with the backend down the app showed a blank page for
 * however long the browser took to fail the connection (two refused
 * connects, several seconds on a typical dev box).
 *
 * D-129's actual invariant is unchanged: no authorization decision is made
 * from a client-side marker, and none is made before the server has
 * answered. Only the *place* the wait happens moved — from every page load
 * to `authGuard`, which awaits `sessionReady()` on the guarded routes that
 * genuinely need the answer.
 *
 * NGB-4.3 — `provideAppInitializer` (D-308's modern form) replaces the
 * deprecated multi-provider `APP_INITIALIZER` token. Same one-shot, same
 * fire-and-forget semantics: the returned initializer must not be awaited by
 * Angular, and it is not.
 */

/**
 * Call in your app's `providers` array.
 *
 * @example
 * bootstrapApplication(AppComponent, {
 *   providers: [
 *     provideAttomeBase({ apiUrl: 'http://localhost:8080' }),
 *     provideRouter(routes),
 *   ]
 * });
 */
export function provideAttomeBase(config: AttomeBaseConfig): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideHttpClient(withInterceptors([
      ...(config.interceptors ?? []), languageInterceptor, impersonationInterceptor, workspaceInterceptor, authInterceptor,
      metadataVersionInterceptor,
    ])),
    { provide: ATTOME_CONFIG, useValue: config },
    provideAppInitializer(() => { inject(AuthService).sessionReady().subscribe(); }),
    provideAttomeI18n(config.languages),
  ]);
}
