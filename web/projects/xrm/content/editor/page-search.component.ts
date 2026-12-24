import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { OutcomeComponent, pageWork } from '@attome/base/ui';
import { type DesignCheck, DesignChecksComponent } from '@attome/xrm/canvas';
import { answerTo } from '@attome/xrm/core/query/data';

import { type PageSeo, type SeoFinding, SeoService } from '../seo/seo.service';
import { DESCRIPTION_BAND, TITLE_BAND, clip, displayLength, isArabic, lengthState } from '../seo/seo-text';

type Said = 'title' | 'description' | 'canonical_url' | 'og_title' | 'og_description';

/**
 * How search engines and people who are sent a link see a page: what it says
 * there, how that looks, and the check of the page as it was last saved.
 */
@Component({
  selector: 'xrm-page-search',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DesignChecksComponent, OutcomeComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    <div class="found" dir="auto" [attr.dir]="way()" data-testid="found-as">
      <strong>{{ clip(settings().title || title(), 60) }}</strong>
      <span class="address" dir="ltr">{{ settings().canonical_url || address() }}</span>
      <span>{{ clip(settings().description, 160) || ('webPages.search.firstWords' | translate) }}</span>
    </div>
    <label class="field"><span>{{ 'webPages.search.title' | translate }}</span>
      <input type="text" dir="auto" autocomplete="off" maxlength="200" data-search="title" [value]="settings().title ?? ''" (input)="say('title', $event)" (blur)="left.emit()" />
      <span class="hint" data-testid="title-length">{{ titleHint() }}</span></label>
    <label class="field"><span>{{ 'webPages.search.description' | translate }}</span>
      <textarea rows="3" dir="auto" maxlength="400" data-search="description" [value]="settings().description ?? ''" (input)="say('description', $event)" (blur)="left.emit()"></textarea>
      <span class="hint" data-testid="description-length">{{ descriptionHint() }}</span></label>
    <label class="checkbox-row"><input type="checkbox" role="switch" data-search="noindex" [checked]="settings().noindex ?? false" (change)="turn('noindex', $event)" />{{ 'webPages.search.hide' | translate }}</label>
    <label class="checkbox-row"><input type="checkbox" role="switch" data-search="nofollow" [checked]="settings().nofollow ?? false" (change)="turn('nofollow', $event)" />{{ 'webPages.search.noFollow' | translate }}</label>
    <label class="field"><span>{{ 'webPages.search.original' | translate }}</span>
      <input type="url" dir="ltr" autocomplete="off" data-search="canonical_url" [value]="settings().canonical_url ?? ''" (input)="say('canonical_url', $event)" (blur)="left.emit()" />
      <span class="hint">{{ 'webPages.search.originalHint' | translate }}</span></label>

    <h3>{{ 'webPages.search.shared' | translate }}</h3>
    <div class="found" [attr.dir]="way()" data-testid="shared-as">
      <strong>{{ clip(settings().og_title || settings().title || title(), 70) }}</strong>
      <span>{{ clip(settings().og_description || settings().description, 200) }}</span>
    </div>
    <label class="field"><span>{{ 'webPages.search.sharedTitle' | translate }}</span>
      <input type="text" dir="auto" autocomplete="off" maxlength="200" data-search="og_title" [value]="settings().og_title ?? ''" (input)="say('og_title', $event)" (blur)="left.emit()" /></label>
    <label class="field"><span>{{ 'webPages.search.sharedText' | translate }}</span>
      <textarea rows="2" dir="auto" maxlength="400" data-search="og_description" [value]="settings().og_description ?? ''" (input)="say('og_description', $event)" (blur)="left.emit()"></textarea>
      <span class="hint">{{ 'webPages.search.sharedHint' | translate }}</span></label>

    <h3>{{ 'webPages.search.check' | translate }}</h3>
    <base-outcome [work]="work" />
    @if (score() !== null) { <p data-testid="page-score">{{ 'webPages.search.score' | translate: { n: format.number(score()!) } }}</p> }
    <div><button type="button" class="btn" data-check-page [disabled]="work.busy() || unsaved()" (click)="check()">{{ 'webPages.search.run' | translate }}</button></div>
    @if (unsaved()) { <span class="hint">{{ 'webPages.search.saveFirst' | translate }}</span> }
    @if (findings(); as list) {
      @if (list.length) { <xrm-design-checks data-testid="page-findings" [heading]="'webPages.search.toImprove' | translate" [checks]="list" /> }
      @else if (score() !== null) { <p class="muted">{{ 'webPages.search.allGood' | translate }}</p> }
    }
  `,
  styles: `
    h3 { margin: .5rem 0 0; font-size: var(--text-body); }
    p { margin: 0; }
    .found { display: grid; gap: .125rem; padding: .625rem .75rem; border: 1px solid var(--color-border); border-radius: var(--radius); font-size: var(--text-label); overflow-wrap: anywhere; }
    .found strong { color: var(--color-accent-hover); font-size: var(--text-body); }
    .address { color: var(--color-success); font-size: var(--text-note); }
  `,
})
export class PageSearchComponent {
  private readonly seo = inject(SeoService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly page = input.required<string>();
  /** The page's own title and address, used where nothing else is said. */
  readonly title = input.required<string>();
  readonly address = input.required<string>();
  readonly settings = input.required<PageSeo>();
  /** What the check would read is older than what stands here. */
  readonly unsaved = input(false);
  /** One setting changed; `typing` while somebody writes. */
  readonly changed = output<{ settings: PageSeo; typing: boolean }>();
  readonly left = output<void>();
  /** The part a finding is about, by its id. */
  readonly show = output<string>();

  protected readonly clip = clip;
  protected readonly way = computed(() => (isArabic(this.settings().title || this.title()) ? 'rtl' : 'ltr'));
  protected readonly titleHint = computed(() => this.fits('title', this.settings().title, TITLE_BAND));
  protected readonly descriptionHint = computed(() => this.fits('description', this.settings().description, DESCRIPTION_BAND));

  protected readonly work = pageWork();
  protected readonly score = signal<number | null>(null);
  private readonly turnNo = signal(0);
  private readonly found = answerTo(() => ({ page: this.page(), turn: this.turnNo() }), ({ page }) => this.seo.findings(page));
  protected readonly findings = computed<DesignCheck[] | null>(() => this.found.value()?.map(finding => this.worded(finding)) ?? null);

  constructor() {
    // What the check said is about the page as it was then.
    effect(() => {
      this.page();
      untracked(() => { this.score.set(null); this.work.clear(); });
    });
  }

  protected say(key: Said, event: Event): void {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.changed.emit({ settings: { ...this.settings(), [key]: value.trim() ? value : null }, typing: true });
  }
  protected turn(key: 'noindex' | 'nofollow', event: Event): void {
    this.changed.emit({ settings: { ...this.settings(), [key]: (event.target as HTMLInputElement).checked }, typing: false });
  }

  protected async check(): Promise<void> {
    const run = await this.work.run(this.seo.audit(this.page()));
    if (!run) return;
    this.score.set(run.answer.score);
    this.turnNo.update(turn => turn + 1);
  }

  private fits(what: 'title' | 'description', text: string | null | undefined, { min, max }: { min: number; max: number }): string {
    const length = displayLength(text?.trim());
    const state = lengthState(length, min, max);
    return this.lang.translate(state === 'empty' ? `webPages.search.${what}Empty` : `webPages.search.${state}`, { count: length, n: this.format.number(length), most: this.format.number(max) });
  }

  private worded({ rule, severity, block_ref }: SeoFinding): DesignCheck {
    return {
      key: rule, level: severity === 'error' ? 'error' : 'warning', words: this.lang.translate(`webPages.finding.${rule}`),
      ...(block_ref ? { show: () => this.show.emit(block_ref) } : {}),
    };
  }
}
