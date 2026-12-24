export { ShellComponent }             from './shell/shell.component';
export { DashboardComponent }         from './dashboard/dashboard.component';
export { MyJobsComponent }            from './my-jobs/my-jobs.component';
export type { MyJob }                 from './my-jobs/my-jobs.component';
export { WebPushService }             from './services/web-push.service';
// What somebody keeps at hand; the page over it is `@attome/xrm/shell/favourites-page`.
export { FavouritesService, MAX_PINNED } from './favourites/favourites.service';
export type { FavouriteItem, FavouriteList, RecentItem } from './favourites/favourites.service';
export { ModuleComingSoonComponent }  from './module-coming-soon/module-coming-soon.component';
// B11-T2 — the signed-in person's own settings, applied live.
// Q13-T2: who has seen or acted as me, and who may.
export {
  PERSONAL_KEYS, PersonalSettingsService, REDUCED_MOTION_CLASS, SIMPLE_MODE_CLASS, TEXT_LARGE_CLASS,
} from './settings/personal-settings.service';
export type { PersonalKey } from './settings/personal-settings.service';
// AA14-T6: the personal-settings and impersonation-access pages are their own
// entries (@attome/xrm/shell/settings-page, /impersonation-access), so the
// shell chunk every screen loads does not carry them.
// AA12-T1 — page speed (LCP, INP) to the metrics store.
export { WebVitals, vitalArea }             from './services/web-vitals.service';
