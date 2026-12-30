import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import {
  type BackupStatus, MenuService, type SettingValueView, SettingsService, menuPages, plainDescription, settingHelp, settingMatches, settingName,
} from '@attome/xrm/core/admin/data';
import { Observable, catchError, forkJoin, map, of } from 'rxjs';
import type { DependencyReport } from '../data/services/dependencies.service';
import { partName } from '../dependencies/part-names';
import { type HealthCheck, type HealthFacts, attention } from './attention';

/** The pages an area shows at first; the rest come with "Show all". */
const FIRST_PAGES = 6;
/** The settings a search shows; System settings has them all. */
const FIRST_SETTINGS = 20;

/**
 * U10-T3 — the first page of Administration: one search over every admin page
 * and every setting, what needs attention now, and a card for each area. The
 * areas and pages are the menu's own, so a new admin page appears here with
 * its menu entry and nobody sees a page that is not in their menu.
 */
@Component({
  selector: 'xrm-admin-console',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  styles: `
    .area { display: flex; flex-direction: column; }
    .area > h2 { display: flex; align-items: center; gap: .5rem; }
    .area > h2 > i { color: var(--color-accent); font-size: 1.25rem; }
    .area-pages { display: grid; gap: .5rem; margin: 0; padding: 0; list-style: none; }
    .area-more { align-self: flex-start; margin-block-start: .75rem; }
    li[data-tone='danger'] > i { color: var(--color-danger); }
    li[data-tone='warning'] > i { color: var(--color-warning); }
    .row-list > li > i { flex: none; font-size: 1.25rem; }
  `,
  template: `
    <section class="page-stack" data-admin-console>
      <base-page-header [heading]="'adminConsole.title' | translate" [lead]="'adminConsole.lead' | translate" />
      <input type="search" class="search" [value]="query()" (input)="ask($event)" [placeholder]="'adminConsole.search' | translate"
             [attr.aria-label]="'adminConsole.search' | translate" data-console-search />

      @if (query().trim()) {
        @if (foundPages().length) {
          <section class="card">
            <h2>{{ 'adminConsole.pages' | translate }}</h2>
            <ul class="row-list">
              @for (page of foundPages(); track page.route) {
                <li>
                  <i [class]="page.icon" aria-hidden="true"></i>
                  <span class="row-text">
                    <a class="cell-link" [routerLink]="$any(page.route | address)" [attr.data-page]="page.route">{{ page.name }}</a>
                    <span class="row-note">{{ page.where.join(' › ') }}</span>
                  </span>
                </li>
              }
            </ul>
          </section>
        }
        @if (foundSettings().length) {
          <section class="card">
            <h2>{{ 'adminConsole.settings' | translate }}</h2>
            <ul class="row-list">
              @for (setting of foundSettings(); track setting.key) {
                <li>
                  <i class="las la-cog" aria-hidden="true"></i>
                  <span class="row-text">
                    <a class="cell-link" routerLink="/xrm/admin/settings" [queryParams]="{ q: setting.key }" [attr.data-setting]="setting.key">{{ name(setting) }}</a>
                    <span class="row-note" dir="auto">{{ describe(setting) }}</span>
                  </span>
                </li>
              }
            </ul>
          </section>
        }
        @if (settingsError(); as error) { <base-message kind="error" [text]="error" (retry)="askSettings()" /> }
        @else if (!foundPages().length && !foundSettings().length) {
          @if (settings() === null) { <base-message kind="loading" [rows]="3" /> }
          @else { <base-message icon="las la-search" [heading]="'adminConsole.noMatch' | translate" [text]="'adminConsole.noMatchText' | translate" /> }
        }
      } @else {
        @if (unanswered().length) {
          <p class="notice" data-tone="warning" role="alert" data-testid="unanswered"><i class="las la-exclamation-triangle" aria-hidden="true"></i>
            <span>{{ 'adminConsole.unanswered' | translate: { checks: named() } }}</span>
            <button type="button" class="btn btn-sm" (click)="check()">{{ 'ui.tryAgain' | translate }}</button>
          </p>
        }
        @if (lines().length) {
          <section class="card" data-testid="attention">
            <h2>{{ 'adminConsole.attention' | translate }}</h2>
            <ul class="row-list">
              @for (line of lines(); track line.id) {
                <li [attr.data-tone]="line.tone" [attr.data-line]="line.id">
                  <i [class]="line.icon" aria-hidden="true"></i>
                  <span class="row-text">
                    <span>{{ 'adminConsole.lines.' + line.id | translate: line.params }}</span>
                    <span class="row-note">{{ 'adminConsole.lineHelp.' + line.id | translate }}</span>
                  </span>
                  <a class="btn btn-sm" [routerLink]="line.route">{{ 'adminConsole.look' | translate }}</a>
                </li>
              }
            </ul>
          </section>
        }
        @switch (menu.state()) {
          @case ('loading') { <base-message kind="loading" /> }
          @case ('error') { <base-message kind="error" (retry)="menu.load()" /> }
          @default {
            <div class="card-grid">
              @for (area of areas(); track area.id) {
                <section class="card area" [attr.data-area]="area.name">
                  <h2><i [class]="area.icon" aria-hidden="true"></i>{{ area.name }}</h2>
                  <ul class="area-pages">
                    @for (page of area.pages; track page.route) {
                      <li><a [routerLink]="$any(page.route | address)">{{ page.name }}</a></li>
                    }
                  </ul>
                  @if (area.more) {
                    <button type="button" class="btn-link area-more" (click)="open(area.id)">
                      {{ 'adminConsole.showAll' | translate: { count: format.number(area.count) } }}
                    </button>
                  }
                </section>
              } @empty { <base-message kind="denied" /> }
            </div>
          }
        }
      }
    </section>
  `,
})
export class AdminConsoleComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly settingsApi = inject(SettingsService);
  protected readonly format = inject(LocalFormat);
  readonly menu = inject(MenuService);

  readonly query = signal('');
  /** Every setting, asked for with the first word typed; null until it came. */
  readonly settings = signal<SettingValueView[] | null>(null);
  readonly settingsError = signal<string | null>(null);
  private readonly facts = signal<HealthFacts | null>(null);
  /** What the server could not say just now: silence must not pass for "all is well". */
  readonly unanswered = signal<readonly HealthCheck[]>([]);
  protected readonly named = computed(() => this.format.list(this.unanswered().map(one => this.lang.translate(`adminConsole.check.${one}`))));
  readonly lines = computed(() => {
    const facts = this.facts();
    return facts ? attention(facts).map(line => ({ ...line, params: { ...line.params, n: this.format.number(line.params.count) } })) : [];
  });
  private readonly opened = signal<ReadonlySet<string>>(new Set());
  private askedSettings = false;

  /** The areas of Administration as the menu has them, each with all the pages below it. */
  readonly areas = computed(() => (this.menu.administration()?.child ?? []).map(area => {
    const pages = menuPages([area]);
    const all = pages.length <= FIRST_PAGES + 1 || this.opened().has(area.id);
    return { id: area.id, name: area.name, icon: area.icon, count: pages.length, more: !all, pages: all ? pages : pages.slice(0, FIRST_PAGES) };
  }).filter(area => area.count > 0));

  readonly foundPages = computed(() => {
    const administration = this.menu.administration();
    const words = this.query().trim().toLowerCase().split(/\s+/);
    return menuPages(administration?.child ?? [])
      .filter(page => words.every(word => [page.name, ...page.where].join(' ').toLowerCase().includes(word)));
  });
  readonly foundSettings = computed(() =>
    (this.settings() ?? []).filter(setting => settingMatches(setting, this.query())).slice(0, FIRST_SETTINGS));

  constructor() { this.check(); }

  check(): void {
    const unanswered = new Set<HealthCheck>();
    // Whoever may not ask about a part hears nothing of it.
    const asked = <T>(what: HealthCheck, answer: Observable<T>): Observable<T | null> => answer.pipe(catchError((error: ApiError) => {
      if (error.kind !== 'forbidden' && error.kind !== 'not_found') unanswered.add(what);
      return of(null);
    }));
    const count = (what: HealthCheck, path: string, query: Record<string, string>): Observable<number> =>
      asked(what, this.sdk.get<{ total: number }>(path, { query: { page: '1', page_size: '1', ...query } })).pipe(map(page => page?.total ?? 0));
    forkJoin({
      backup: asked('backup', this.sdk.get<BackupStatus>('/api/v1/admin/backup')),
      fast: count('jobs', '/api/v1/admin/jobs/dead-letter', { queue: 'fast' }),
      batch: count('jobs', '/api/v1/admin/jobs/dead-letter', { queue: 'batch' }),
      conflicts: count('upgrades', '/api/v1/admin/metadata/conflicts', { status: 'open' }),
      health: asked('connections', this.sdk.get<DependencyReport>('/health/dependencies')),
    }).subscribe(({ backup, fast, batch, conflicts, health }) => {
      this.unanswered.set([...unanswered]);
      this.facts.set({
        backup, conflicts, failedJobs: fast + batch,
        silent: [
          ...(health?.capabilities?.gated_routes ?? []).filter(part => part.state === 'unavailable').map(part => partName(part.capability, this.lang)),
          ...(health?.outbound ?? []).filter(service => service.state === 'open').map(service => partName(service.service, this.lang)),
        ],
      });
    });
  }

  ask(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    if (this.askedSettings) return;
    this.askedSettings = true;
    this.askSettings();
  }

  askSettings(): void {
    this.settingsError.set(null);
    this.settingsApi.listAdminSettings().subscribe({
      next: ({ items }) => this.settings.set(items),
      error: (error: ApiError) => {
        this.settings.set([]);
        if (error.kind !== 'forbidden') this.settingsError.set(this.lang.errorText(error));
      },
    });
  }

  open(id: string): void {
    this.opened.update(open => new Set(open).add(id));
  }

  name(setting: SettingValueView): string {
    return settingName(setting.key, this.lang.current());
  }

  describe(setting: SettingValueView): string {
    const lang = this.lang.current();
    return settingHelp(setting.key, lang) ?? plainDescription(lang === 'ar' && setting.description_ar ? setting.description_ar : setting.description);
  }
}
