// Public API surface of @attome/base

// P-api-contract Phase 2 — generated from the backend's OpenAPI document by
// `npm run generate:api` — re-run it after any wire-type change, because
// nothing else catches drift. Prefer these over hand-written
// interfaces for any new call site: `ApiComponents['schemas']['<Name>']` is the
// backend's actual wire shape, checked by the compiler instead of by review.
// The hand-written types below are being migrated incrementally, not in one
// pass (P-api-contract §4).
export type {
  paths as ApiPaths,
  components as ApiComponents,
  operations as ApiOperations,
} from './lib/generated/api-types';

export { ATTOME_CONFIG, AttomeBaseConfig } from './lib/config';
export { BACKGROUND_HEADER, MAX_ALL_PAGES_ITEMS, apiErrorOf } from './lib/api.service';
export { absentAs } from './lib/absent-as';
// Y9-T3: the generated SDK through HttpClient, for data services moving off ApiService.
export { SdkService, httpClientFetch } from './lib/sdk.service';
// Q13-T2: the view-as / act-as session this tab works in.
export {
  IMPERSONATION_HEADER, IMPERSONATION_ROUTES, ImpersonationService, impersonationInterceptor,
} from './lib/impersonation.service';
export type { ImpersonationSession } from './lib/impersonation.service';
export type { Page } from './lib/api.service';
export { ConditionalCache } from './lib/conditional-cache';
export { ChangesetState } from './lib/changeset-state';
// T5-T7: the Develop workspace this tab works in.
export {
  WORKSPACE_HEADER, WORKSPACE_ROUTES, WorkspaceState, workspaceHeaderApplies, workspaceInterceptor,
} from './lib/workspace-state';
export type { ChosenWorkspace } from './lib/workspace-state';
export type { ConditionalEntry } from './lib/conditional-cache';
// Solution 7 (D-785) — the changeset header and the 409 refusal codes.
export { CHANGESET_HEADER, refusalCode } from './lib/api.service';
export { AuthService }                     from './lib/auth.service';
// Q8-T9: the idle sign-out and its warning.
export { IdleSessionService, IDLE_WARNING_SECS, ACTIVITY_THROTTLE_MS } from './lib/idle-session.service';
export { IdleWarningComponent }            from './lib/idle-warning.component';
// Q6-T2: the browser half of a passkey ceremony.
export {
  createPasskey, getPasskey, passkeysSupported, creationOptions, requestOptions, credentialJson,
  PASSKEY_BROWSER, isPasskeyCancelled, type PasskeyBrowser,
  fromBase64Url, toBase64Url,
} from './lib/passkey';
export { authInterceptor }                 from './lib/auth.interceptor';
export { authGuard }                       from './lib/auth.guard';
export { provideAttomeBase, provideAttomeI18n } from './lib/provide';
export { ThemeService, contrast, lookOf }  from './lib/theme.service';
export { ProductName }                     from './lib/product-name';
export { ShortcutRegistry, isTypingTarget } from './lib/shortcut-registry.service';
export { CommandRegistry }                  from './lib/command-registry.service';
export { ScreenService }                    from './lib/screen.service';
export { UnsavedWork }                      from './lib/unsaved-work';
export { LiveChannel }                      from './lib/live-channel.service';
export { UiTextOverrides }                  from './lib/ui-text-overrides.service';
export { MetadataVersion, METADATA_VERSION_HEADER, metadataVersionInterceptor } from './lib/metadata-version';
export type { LiveRecordChange, LiveRecords } from './lib/live-channel.service';
export type { PaletteCommand }             from './lib/command-registry.service';
export type { Shortcut }                   from './lib/shortcut-registry.service';
export { BrandService, initialsOf }        from './lib/brand.service';
export type { Branding }                   from './lib/brand.service';
export { CurrencyService }                 from './lib/currency.service';
export { PRICE_DECIMALS, amountStep, formatAmount } from './lib/currency.service';
export type { CurrencyInfo }               from './lib/currency.service';
export { Exact }                           from './lib/exact';
export { newId }                           from './lib/new-id';
export { saveFile }                        from './lib/save-file';
export { asciiDigits, plainCode }          from './lib/digits';
export { countryChoices, countryCodes }    from './lib/countries';
export { LangService }                     from './lib/lang.service';
export { compareText, textCollator, textDirection } from './lib/text-direction';
// AA12-T1: the next screens' code loads while the browser is idle.
export { prefetchWhenIdle, IDLE_PRELOAD_TIMEOUT_MS, preloadAllowed } from './lib/idle-preloading';
// B16-T2: GS1 element strings and GTIN check digits, for scanning.
export { FNC1, isValidGtinCheckDigit, parseGs1 } from './lib/scan/gs1';
export type { Gs1Fields } from './lib/scan/gs1';
export { TranslatePipe }                   from './lib/translate.pipe';
export { LocalDatePipe, dateText, inOneCalendar, localeTag, localDay } from './lib/local-date.pipe';
export type { DateReader }                 from './lib/local-date.pipe';
// Calendar days as plain text, and the instant a clock shows on one.
export { addDays, atMinute, daysBetween, weekStart } from './lib/days';
// One way to write each kind of value: dates, money, sizes.
export { AgoPipe, BytesPipe, DayPipe, LocalFormat, MomentPipe, MoneyPipe } from './lib/local-format.service';
export { inRow }                           from './lib/in-row';
export type { DateValue }                  from './lib/local-format.service';
export {
  HIJRI_FIRST_YEAR, HIJRI_LAST_YEAR, HIJRI_MONTHS_AR, HIJRI_MONTHS_EN,
  formatHijri, fromHijri, hijriMonthName, toHijri,
} from './lib/hijri';
export type { HijriParts } from './lib/hijri';
export { LocalNumberPipe }                 from './lib/local-number.pipe';
export { UserPreferencesService, isValidTimeZone } from './lib/user-preferences.service';
export type { DisplayCalendar, DisplayDigits } from './lib/user-preferences.service';
export { initGoogleIdentityOnce }          from './lib/google-identity';
export type { GoogleIdentityGlobal }       from './lib/google-identity';

// NGB-5.2a / D-761 — each layer (base, xrm, the host) owns its catalog and
// registers it where it mounts; base's catalog holds base's own copy only.
export {
  provideLayerCatalog, provideDeferredLayerCatalog, layerCatalogsReady, allLayerCatalogsReady,
} from './lib/i18n/layer-catalog';
export type { LayerCatalog }                       from './lib/i18n/layer-catalog';
export { BASE_LANGUAGE, ATTOME_LANGUAGES, DEFAULT_LANGUAGES, fallbackChain } from './lib/i18n/languages';
export type { LanguageDef }                        from './lib/i18n/languages';

// Used by `@attome/base/dialog` and `@attome/base/step-up` (NGB-5.1b/c, D-760):
// one modal stack for the whole app, so it has to be one module instance.
export { trapFocus }                       from './lib/a11y/focus-trap';
export { Announcer, ANNOUNCE_DELAY_MS, ANNOUNCER_ATTR } from './lib/announcer.service';
export type { Politeness }                 from './lib/announcer.service';
export { pushModal }                       from './lib/a11y/modal-stack';
export type { ModalHandle }                from './lib/a11y/modal-stack';

// The account pages, the dialog and the step-up flow live in their own entry
// points — `@attome/base/account`, `/dialog`, `/step-up` (NGB-5.1, D-760) —
// and are not re-exported here: a primary→secondary re-export is a cycle.

export { isMfaChallenge } from './lib/types';
export type {
  ApiError, ApiErrorKind, DuplicateMatchRef, ConflictChange, VersionConflictState,
  AuthResponse, GoogleAuthRequest, LoginRequest, RegisterRequest,
  OidcProviderInfo, IdentityLinkInfo,
  MfaChallenge, MfaVerifyBody, MfaPendingEnrollBody, MfaEnrollResponse,
  MfaPendingConfirmResponse, MfaStatus, MfaRecoveryCodes,
  ResetRequestBody, ResetConfirmBody, VerifyEmailConfirmBody, Ack,
  ListMeta, ListResponse,
  Session,
  StepUpStatus, StepUpChallenge, StepUpVerifyRequest, StepUpElevation,
  CreateApiKeyRequest, ApiKeyCreated,
} from './lib/types';

// NGB-1.3 / OD-5 — the one sanctioned reader of the guard/interceptor's
// `?returnUrl=`, and the validator it (and the step-up flow) uses.
export { consumeReturnUrl, isSafeReturnUrl } from './lib/return-url';
export type { ColorScheme, ColorPalette, ThemeMode } from './lib/theme.service';
export type { Lang }                                 from './lib/lang.service';
export type { Translation }                          from '@jsverse/transloco';

// B14-T1: guided tours (the overlay that shows them lives in @attome/xrm/shell).
export { TourService }                                from './lib/tours/tour.service';
export type { ActiveTour }                            from './lib/tours/tour.service';
export { TOURS_SEEN_SETTING, autoTour, localText, routeMatches, tourFor } from './lib/tours/tour';
export type { LocalText, Tour, TourPlacement, TourStep } from './lib/tours/tour';
// Z11-T13: the server's expression evaluator, built to WebAssembly.
export { RULES_WASM_SOURCE, RulesEvaluatorService }  from './lib/rules/rules-evaluator.service';
export type { CalendarAnswer, CalendarDefinition, RulesAnswer, RulesContext, RulesDiagnostic, RulesSchema } from './lib/rules/rules-evaluator.service';
export { TEMPLATE_WASM_SOURCE, TemplateRendererService } from './lib/rules/template-renderer.service';
export type { TemplateAnswer } from './lib/rules/template-renderer.service';
