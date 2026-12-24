import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe, UnsavedWork } from '@attome/base';
import { ComboComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { SiteWords, WAYS, ofWay, wayOf } from './site-words';
import { type HowOften, type Site, type SiteSettings, SitesService } from './sites.service';

const settingsOf = ({ max_depth, include_patterns, exclude_patterns, languages, import_mode, watch_only, schedule, sitemap_url, allow_host, credential_ref }: Site): SiteSettings =>
  ({ max_depth, include_patterns, exclude_patterns, languages, import_mode, watch_only, schedule, sitemap_url: sitemap_url ?? '', allow_host, credential_ref: credential_ref ?? '' });

/** What is read of a site, what becomes of it, and what the crawl may reach. */
@Component({
  selector: 'xrm-site-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  template: `
    @if (said()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'webcrawl.saved' | translate }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <form class="page-stack" data-testid="site-settings" (submit)="$event.preventDefault(); save()">
      <section class="card field-stack">
        <fieldset class="choice-cards"><legend>{{ 'webcrawl.wayAsk' | translate }}</legend>
          @for (one of ways; track one) {
            <label><input type="radio" name="way" [value]="one" [checked]="way() === one" (change)="change(ofWay(one))" /><strong>{{ words.say('way.' + one) }}</strong><span class="hint">{{ words.say('wayHint.' + one) }}</span></label>
          }
        </fieldset>
        <label class="field"><span>{{ 'webcrawl.oftenAsk' | translate }}</span>
          <select data-often (change)="change({ schedule: $any($event.target).value })">
            @for (one of rhythms; track one) { <option [value]="one" [selected]="now().schedule === one">{{ words.say('often.' + one) }}</option> }
          </select></label>
      </section>

      <section class="card field-stack">
        <div class="section-header"><h2>{{ 'webcrawl.whichPages' | translate }}</h2>
          @if (site().pages_found) { <button type="button" class="btn btn-sm" data-suggest [disabled]="busy()" (click)="suggest()"><i class="las la-magic" aria-hidden="true"></i>{{ 'webcrawl.suggest' | translate }}</button> }</div>
        @if (suggested(); as text) { <p class="notice" data-tone="info" role="status" data-suggested><i class="las la-info-circle" aria-hidden="true"></i>{{ text }}</p> }
        <div class="form-row-2">
          <label class="field"><span>{{ 'webcrawl.include' | translate }}</span>
            <textarea rows="4" dir="ltr" spellcheck="false" data-include [value]="now().include_patterns" (input)="change({ include_patterns: $any($event.target).value })"></textarea>
            <span class="hint">{{ 'webcrawl.includeHint' | translate }}</span></label>
          <label class="field"><span>{{ 'webcrawl.exclude' | translate }}</span>
            <textarea rows="4" dir="ltr" spellcheck="false" data-exclude [value]="now().exclude_patterns" (input)="change({ exclude_patterns: $any($event.target).value })"></textarea>
            <span class="hint">{{ 'webcrawl.excludeHint' | translate }}</span></label>
        </div>
        <div class="form-row-2">
          <label class="field"><span>{{ 'webcrawl.levels' | translate }}</span>
            <input type="number" min="1" max="20" required data-levels [value]="now().max_depth" (input)="change({ max_depth: $any($event.target).valueAsNumber })" /></label>
          <label class="field"><span>{{ 'webcrawl.sitemap' | translate }}</span>
            <input type="url" dir="ltr" autocomplete="off" data-sitemap [value]="now().sitemap_url" (input)="change({ sitemap_url: $any($event.target).value })" />
            <span class="hint">{{ 'webcrawl.sitemapHint' | translate }}</span></label>
        </div>
        <fieldset class="bare"><legend>{{ 'webcrawl.languages' | translate }}</legend>
          @for (one of languages; track one) {
            <label class="checkbox-row"><input type="checkbox" [attr.data-language]="one" [checked]="now().languages.includes(one)" (change)="toggle(one)" /><span>{{ words.language(one) }}</span></label>
          }
          <p class="hint">{{ 'webcrawl.languagesHint' | translate }}</p>
        </fieldset>
      </section>

      @if (connects()) {
        <section class="card field-stack">
          <h2>{{ 'webcrawl.reach' | translate }}</h2>
          <div class="form-row-2">
            <label class="field"><span>{{ 'webcrawl.ownHost' | translate }}</span>
              <input dir="ltr" autocomplete="off" spellcheck="false" maxlength="253" data-host [value]="now().allow_host" (input)="change({ allow_host: $any($event.target).value })" />
              <span class="hint">{{ 'webcrawl.ownHostHint' | translate }}</span></label>
            <div class="field"><label for="site-system">{{ 'webcrawl.signIn' | translate }}</label>
              <base-combo inputId="site-system" testId="site-system" [options]="systems()" [text]="now().credential_ref ?? ''" [value]="now().credential_ref || null" (valueChange)="change({ credential_ref: $event ?? '' })" />
              <span class="hint">{{ 'webcrawl.signInHint' | translate }}</span></div>
          </div>
        </section>
      }
      <div class="btn-row-inline">
        <button type="submit" class="btn btn-primary" data-save [disabled]="busy() || !dirty() || !(now().max_depth >= 1)">{{ 'webcrawl.save' | translate }}</button>
        @if (dirty()) { <button type="button" class="btn" data-drop [disabled]="busy()" (click)="drop()">{{ 'webcrawl.drop' | translate }}</button> }
        <span class="muted" data-rights>{{ 'webcrawl.worksFor' | translate: { name: words.person(site().acts_as) } }}</span>
      </div>
    </form>
  `,
  styles: ':host { display: contents; } h2, p { margin: 0; }',
})
export class SiteSettingsComponent {
  private readonly service = inject(SitesService);
  protected readonly words = inject(SiteWords);

  readonly site = input.required<Site>();
  /** May decide what the crawl reaches. */
  readonly connects = input(false);
  readonly changed = output();

  protected readonly ways = WAYS;
  protected readonly ofWay = ofWay;
  protected readonly rhythms: readonly HowOften[] = ['manual', 'daily', 'weekly'];
  protected readonly languages = ['ar', 'en'];

  /** What somebody is changing, and the version of the settings they began with. */
  private readonly draft = signal<{ version: number; settings: SiteSettings } | null>(null);
  protected readonly now = computed(() => this.draft()?.settings ?? settingsOf(this.site()));
  protected readonly way = computed(() => wayOf(this.now()));
  protected readonly dirty = computed(() => { const draft = this.draft(); return !!draft && JSON.stringify(draft.settings) !== JSON.stringify(settingsOf(this.site())); });

  private readonly names = answerTo(() => this.connects() || null, () => this.service.systems());
  protected readonly systems = computed(() => (this.names.value() ?? []).map(name => ({ value: name, label: name })));

  protected readonly busy = signal(false);
  protected readonly said = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly suggested = signal<string | null>(null);

  constructor() {
    inject(UnsavedWork).watch(() => this.dirty());
  }

  protected change(part: Partial<SiteSettings>): void {
    this.said.set(false);
    this.draft.update(draft => ({ version: draft?.version ?? this.site().row_version, settings: { ...this.now(), ...part } }));
  }

  protected toggle(language: string): void {
    const { languages } = this.now();
    this.change({ languages: this.languages.filter(one => (one === language) !== languages.includes(one)) });
  }

  protected drop(): void {
    this.draft.set(null);
    this.failed.set(null);
    this.suggested.set(null);
    this.changed.emit();
  }

  protected async suggest(): Promise<void> {
    await this.run(async () => {
      const paths = await firstValueFrom(this.service.suggest(this.site().id));
      const { include_patterns = '', exclude_patterns = '' } = paths ?? {};
      const useful = !!(include_patterns || exclude_patterns);
      if (useful) this.change({ include_patterns, exclude_patterns });
      this.suggested.set(this.words.say(useful ? 'suggested' : 'nothingToSuggest'));
    });
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    if (!draft || !this.dirty()) return;
    await this.run(async () => {
      const { allow_host, credential_ref, ...settings } = draft.settings;
      await firstValueFrom(this.service.save(this.site().id, { ...settings, ...(this.connects() && { allow_host, credential_ref }) }, draft.version));
      this.draft.set(null);
      this.suggested.set(null);
      this.said.set(true);
      this.changed.emit();
    });
  }

  private async run(what: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.said.set(false);
    this.failed.set(null);
    try {
      await what();
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
    }
  }
}
