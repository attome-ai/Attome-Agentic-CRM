import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ATTOME_CONFIG, type ApiError, BrandService, LangService, LocalFormat, SdkService, TranslatePipe, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, ModalComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { catchError, debounceTime, firstValueFrom, of, switchMap } from 'rxjs';

import { BrandPreviewComponent } from './brand-preview.component';
import { COLOUR_TOKENS, type ColourToken, HEX, MAX_RADIUS, OWN_RADIUS, type ThemeTokens, colourOf, readable, trimmed, variablesOf } from './theme-tokens';

/** `attome_core::theme_store::ThemeRow`. */
export interface ThemeRow {
  id: string;
  scope_kind: string;
  scope_ref: string;
  version: number;
  status: 'draft' | 'published' | 'retired';
  tokens: ThemeTokens;
  created_at: string;
  published_at: string | null;
  row_version: number;
}

/** `attome_core::theme_tokens::ContrastReport`. */
export interface ContrastReport {
  passed: boolean;
  failures: { pair: string; mode: string; ratio: number; required: number }[];
}

/** A pair of colours that cannot be told apart, in words, and the shade that would do. */
interface Fault { key: string; words: string; token: ColourToken | null; shade: string }

/** The files a brand can have, with what the server takes for each. */
const PICTURES = ['logo', 'logo_dark', 'favicon'] as const;
const FONTS = ['font_latin', 'font_arabic'] as const;
type FileKind = typeof PICTURES[number] | typeof FONTS[number];
const ACCEPTS: Record<FileKind, string> = {
  logo: 'image/png,image/svg+xml', logo_dark: 'image/png,image/svg+xml', favicon: 'image/png,image/svg+xml,image/x-icon,.ico', font_latin: '.woff2,font/woff2', font_arabic: '.woff2,font/woff2',
};
const THEMES = '/api/v1/admin/themes';

/**
 * Branding (B13-T9): the company's name, logo and colours on every page, with
 * a small page that shows them before anybody else sees them. What is saved
 * is a draft; publishing it changes the look for everybody, and any earlier
 * one can be used again. Colours that cannot be read are refused by the
 * server; the page says so in words and offers the nearest shade that can.
 */
@Component({
  selector: 'xrm-branding',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandPreviewComponent, MessageComponent, ModalComponent, NgTemplateOutlet, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'brandingPage.title' | translate" [lead]="'brandingPage.lead' | translate">
        @if (versions()?.length) { <button type="button" class="btn" data-testid="versions" (click)="history.set(true)">{{ 'brandingPage.versions' | translate }}</button> }
        <button type="button" class="btn" data-testid="save-draft" [disabled]="busy() || !dirty()" (click)="save()">{{ 'brandingPage.saveDraft' | translate }}</button>
        <button type="button" class="btn btn-primary" data-testid="publish" [disabled]="busy() || !publishable()" (click)="publish()">{{ 'brandingPage.publish' | translate }}</button>
      </base-page-header>
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      @if (unread(); as text) {
        <base-message kind="error" [text]="text" (retry)="load()" />
      } @else if (!versions()) {
        <base-message kind="loading" />
      } @else {
        @if (base()?.status === 'draft') { 
          <div class="notice" data-tone="info" data-testid="is-draft"><i class="las la-info-circle" aria-hidden="true"></i><p>{{ 'brandingPage.isDraft' | translate }}</p>
            <button type="button" class="btn btn-sm" data-testid="back-to-use" (click)="backToUse()">{{ 'brandingPage.backToUse' | translate }}</button></div>
        }
        <div class="with-aside">
          <div>
            <section class="card field-stack">
              <h2>{{ 'brandingPage.identity' | translate }}</h2>
              <label class="field"><span>{{ 'brandingPage.name' | translate }}</span>
                <input type="text" maxlength="60" placeholder="Attome" data-testid="brand-name" [value]="tokens().app_name ?? ''" (input)="set({ app_name: $any($event.target).value })" />
                <span class="hint">{{ 'brandingPage.nameHint' | translate }}</span></label>
              <label class="checkbox-row"><input type="checkbox" role="switch" data-testid="hide-vendor" [disabled]="!tokens().app_name?.trim()" [checked]="!!tokens().hide_vendor_name"
                                                 (change)="set({ hide_vendor_name: $any($event.target).checked })" />
                <span>{{ 'brandingPage.hideVendor' | translate }}</span></label>
              @for (kind of pictures; track kind) { <ng-container [ngTemplateOutlet]="file" [ngTemplateOutletContext]="{ $implicit: kind }" /> }
            </section>

            <section class="card field-stack">
              <h2>{{ 'brandingPage.colours' | translate }}</h2>
              <ng-container [ngTemplateOutlet]="shade" [ngTemplateOutletContext]="{ $implicit: 'primary' }" />
              <p class="hint">{{ 'brandingPage.companyHint' | translate }}</p>
              @for (fault of faults(); track fault.key) {
                <div class="notice" data-tone="warning" [attr.data-fault]="fault.key"><i class="las la-exclamation-triangle" aria-hidden="true"></i><p>{{ fault.words }}</p>
                  @if (fault.token; as token) { <button type="button" class="btn btn-sm" (click)="paint(token, fault.shade)"><span class="swatch" [style.background]="fault.shade" aria-hidden="true"></span>{{ 'brandingPage.takeShade' | translate }}</button> }</div>
              }
              <details><summary>{{ 'brandingPage.moreColours' | translate }}</summary>
                <div class="field-stack more">
                  @for (token of others; track token) { <ng-container [ngTemplateOutlet]="shade" [ngTemplateOutletContext]="{ $implicit: token }" /> }
                </div></details>
            </section>

            <section class="card field-stack">
              <h2>{{ 'brandingPage.shape' | translate }}</h2>
              <label class="field"><span>{{ 'brandingPage.corners' | translate: { n: radius() } }}</span>
                <input type="range" min="0" [max]="maxRadius" data-testid="corners" [value]="radius()" (input)="set({ radius_px: $any($event.target).valueAsNumber })" /></label>
              <details><summary>{{ 'brandingPage.fonts' | translate }}</summary>
                <div class="field-stack more">
                  <p class="hint">{{ 'brandingPage.fontsHint' | translate }}</p>
                  @for (font of fonts; track font) {
                    <label class="field"><span>{{ 'brandingPage.font.' + font | translate }}</span>
                      <input type="text" maxlength="64" pattern="[\\p{L}\\p{N} \\-]+" [value]="tokens()[font] ?? ''" (input)="setFont(font, $any($event.target).value)" /></label>
                    <ng-container [ngTemplateOutlet]="file" [ngTemplateOutletContext]="{ $implicit: font }" />
                  }
                </div></details>
            </section>
          </div>
          <aside class="card"><h2>{{ 'brandingPage.preview' | translate }}</h2>
            <xrm-brand-preview [variables]="variables()" [name]="tokens().app_name?.trim() || 'Attome'" [logo]="source('logo')" [logoDark]="source('logo_dark')" /></aside>
        </div>
      }

      <base-modal side testId="brand-versions" [open]="history()" [heading]="'brandingPage.versions' | translate" [lead]="'brandingPage.versionsLead' | translate" (closed)="history.set(false)">
        <ul class="row-list">
          @for (row of versions(); track row.id) {
            <li [attr.data-version]="row.version"><span class="swatch" [style.background]="colourOf(row.tokens, 'primary')" aria-hidden="true"></span>
              <div class="row-text"><strong>{{ 'brandingPage.version' | translate: { n: row.version } }}</strong><span class="row-note">{{ about(row) }}</span></div>
              <base-status [state]="row.status" [label]="'brandingPage.state.' + row.status | translate" />
              @if (row.status === 'retired') { <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="useAgain(row)">{{ 'brandingPage.useAgain' | translate }}</button> }</li>
          }
        </ul>
      </base-modal>
    </section>

    <ng-template #shade let-token>
      <div class="shade" [attr.data-token]="token"><label [for]="'shade-' + token">{{ 'brandingPage.token.' + token | translate }}</label>
        <input type="color" [id]="'shade-' + token" [value]="colourOf(tokens(), token)" (input)="paint(token, $any($event.target).value)" />
        <input #code type="text" class="mono-input" size="8" maxlength="7" [attr.aria-label]="'brandingPage.code' | translate: { name: ('brandingPage.token.' + token | translate) }"
               [value]="colourOf(tokens(), token)" (change)="write(token, code)" />
        @if (isSet(token)) { <button type="button" class="btn-link" [attr.data-reset]="token" (click)="paint(token, null)">{{ 'brandingPage.reset' | translate }}</button> }</div>
    </ng-template>

    <ng-template #file let-kind>
      <div class="brand-file" [attr.data-kind]="kind">
        <span class="thumb" [attr.data-dark]="kind === 'logo_dark' || null">
          @if (isPicture(kind) && source(kind); as src) { <img [src]="src" alt="" /> } @else { <i class="las" [class.la-image]="isPicture(kind)" [class.la-font]="!isPicture(kind)" aria-hidden="true"></i> }</span>
        <div class="row-text"><strong>{{ 'brandingPage.file.' + kind | translate }}</strong><span class="row-note">{{ (source(kind) ? 'brandingPage.fileThere' : 'brandingPage.fileHint.' + kind) | translate }}</span></div>
        <input #field type="file" class="visually-hidden" [id]="'brand-' + kind" [accept]="accepts(kind)" [disabled]="busy()" (change)="choose(kind, field.files?.[0]); field.value = ''" />
        <label class="btn btn-sm" [for]="'brand-' + kind">{{ (source(kind) ? 'brandingPage.replace' : 'brandingPage.choose') | translate }}<span class="visually-hidden"> {{ 'brandingPage.file.' + kind | translate }}</span></label>
      </div>
    </ng-template>
  `,
  styles: `
    .brand-file, .shade { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
    .shade > label { flex: 1 1 12rem; }
    .shade > .btn-link { inline-size: 100%; text-align: end; }
    .thumb { display: grid; place-items: center; flex: none; overflow: hidden; inline-size: 4.5rem; block-size: 3rem; border: 1px solid var(--color-border); border-radius: var(--radius); background: #ffffff; color: #5b6170; font-size: 1.25rem; }
    .thumb[data-dark] { background: #141728; color: #a1a6c8; }
    .thumb img { max-inline-size: 100%; max-block-size: 100%; object-fit: contain; }
    .swatch { flex: none; inline-size: 1.25rem; block-size: 1.25rem; border: 1px solid var(--color-border); border-radius: var(--radius); }
    .more { margin-block-start: 1rem; }
    aside { position: sticky; inset-block-start: 1rem; }
  `,
})
export class BrandingComponent {
  private readonly sdk = inject(SdkService);
  private readonly brand = inject(BrandService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly config = inject(ATTOME_CONFIG);

  protected readonly pictures = PICTURES;
  protected readonly fonts = FONTS;
  protected readonly others = COLOUR_TOKENS.filter(token => token !== 'primary');
  protected readonly maxRadius = MAX_RADIUS;
  protected readonly colourOf = colourOf;

  /** The deployment's own versions, newest first; null until they came. */
  protected readonly versions = signal<ThemeRow[] | null>(null);
  protected readonly unread = signal<string | null>(null);
  protected readonly history = signal(false);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  private readonly inUse = computed(() => this.versions()?.find(row => row.status === 'published') ?? null);
  /** What this page starts from: the draft somebody left, else the look in use. */
  protected readonly base = computed(() => {
    const versions = this.versions() ?? [];
    return versions.at(0)?.status === 'draft' ? versions[0] : this.inUse();
  });
  private readonly edited = signal<ThemeTokens | null>(null);
  protected readonly tokens = computed(() => this.edited() ?? trimmed(this.base()?.tokens ?? {}));
  protected readonly dirty = computed(() => !!this.edited() && !same(this.tokens(), this.base()?.tokens ?? {}));
  protected readonly variables = computed(() => variablesOf(this.tokens()));
  protected readonly radius = computed(() => this.tokens().radius_px ?? OWN_RADIUS);
  /** The files of `base`, each with its fingerprint. */
  private readonly files = signal<Partial<Record<FileKind, string>>>({});

  /** What the server says about reading these colours; null while it has not answered. */
  private readonly report = toSignal(toObservable(this.tokens).pipe(
    debounceTime(300),
    switchMap(tokens => this.sdk.post<ContrastReport>(`${THEMES}/preview-check`, { body: { tokens: trimmed(tokens) } }).pipe(catchError(() => of(null)))),
  ), { initialValue: null });
  protected readonly publishable = computed(() => (this.dirty() || this.base()?.status === 'draft') && this.report()?.passed !== false);
  protected readonly faults = computed(() => this.words(this.report()?.failures ?? []));

  constructor() {
    inject(UnsavedWork).watch(() => this.dirty());
    void this.load();
  }

  protected async load(): Promise<void> {
    this.unread.set(null);
    try {
      const all = await firstValueFrom(this.sdk.getAllPages<ThemeRow>(THEMES));
      const versions = all.filter(row => row.scope_kind === 'deployment').sort((a, b) => b.version - a.version);
      const from = versions.at(0)?.status === 'draft' ? versions[0] : versions.find(row => row.status === 'published');
      const files = from ? await firstValueFrom(this.sdk.get<{ items: { kind: FileKind; sha256: string }[] }>(`${THEMES}/${from.id}/assets`)) : { items: [] };
      this.files.set(Object.fromEntries(files.items.map(file => [file.kind, file.sha256.slice(0, 12)])));
      this.versions.set(versions);
      this.edited.set(null);
    } catch (error) {
      if (this.versions()) this.failed.set(this.lang.errorText(error as ApiError));
      else this.unread.set(this.lang.errorText(error as ApiError));
    }
  }

  protected isPicture(kind: FileKind): boolean { return !kind.startsWith('font_'); }
  protected accepts(kind: FileKind): string { return ACCEPTS[kind]; }

  /** Where a file of the version on screen can be seen. */
  protected source(kind: FileKind): string | null {
    const print = this.files()[kind];
    const row = this.base();
    return print && row ? `${this.config.apiUrl}${THEMES}/${row.id}/assets/${kind}?v=${print}` : null;
  }

  protected set(change: Partial<ThemeTokens>): void {
    this.done.set(null);
    this.edited.set({ ...this.tokens(), ...change });
  }

  /** A colour, or null for the product's own. */
  protected paint(token: ColourToken, value: string | null): void { this.set({ [token]: value?.toLowerCase() ?? null }); }

  /** The words and colours of the look in use; the draft keeps its files. */
  protected backToUse(): void { this.edited.set(trimmed(this.inUse()?.tokens ?? {})); }

  protected isSet(token: ColourToken): boolean { return !!this.tokens()[token]; }

  protected setFont(font: typeof FONTS[number], name: string): void { this.set({ [font]: name.trim() }); }

  /** A colour typed as a code; anything else is put back. */
  protected write(token: ColourToken, field: HTMLInputElement): void {
    const code = `#${field.value.trim().replace(/^#/, '')}`;
    if (HEX.test(code)) this.paint(token, code);
    field.value = colourOf(this.tokens(), token);
  }

  /** Each pair that cannot be read once, in words, with the shade that can. */
  private words(failures: ContrastReport['failures']): Fault[] {
    const tokens = this.tokens();
    const name = (token: string): string => this.lang.translate(`brandingPage.token.${token}`);
    // Links take the company colour: one fault, not two.
    const shown = failures.filter(fault => !(fault.pair === 'primary/surface' && !tokens.accent));
    return shown.map(({ pair, mode, required }) => {
      const [one, other] = pair.split('/');
      if (mode === 'distinct') return { key: pair, token: null, shade: '', words: this.lang.translate('brandingPage.alike', { one: name(one), other: name(other) }) };
      const token = (one === 'accent' && !tokens.accent ? 'primary' : one) as ColourToken;
      const words = this.lang.translate(mode === 'dark' ? 'brandingPage.faintDark' : 'brandingPage.faint', { name: name(token) });
      return { key: pair, token, words, shade: readable(colourOf(tokens, token), colourOf(tokens, other as ColourToken), required) };
    });
  }

  /** When it was in use or saved, and what is different from the look in use. */
  protected about(row: ThemeRow): string {
    const say = (key: string, values?: Record<string, unknown>): string => this.lang.translate(`brandingPage.${key}`, values);
    const inUse = trimmed(this.inUse()?.tokens ?? {});
    const own = trimmed(row.tokens);
    const other = [...new Set([...Object.keys(own), ...Object.keys(inUse)])].filter(key => own[key as ColourToken] !== inUse[key as ColourToken]);
    const parts = other.filter(key => key !== 'density' && key !== 'arabic_line_height')
      .map(key => (COLOUR_TOKENS as readonly string[]).includes(key) ? say(`token.${key}`) : say(`part.${key}`));
    return [
      say(row.status === 'published' ? 'since' : row.published_at ? 'from' : 'saved', { day: this.format.day(row.published_at ?? row.created_at) }),
      ...(row.status !== 'published' && parts.length ? [say('differs', { parts: this.format.list(parts) })] : []),
    ].join(' · ');
  }

  protected async save(): Promise<void> {
    await this.run('draftSaved', async () => { await this.draft(); });
  }

  protected async publish(): Promise<void> {
    await this.run('published', async () => {
      const draft = await this.draft();
      await firstValueFrom(this.sdk.post<ThemeRow>(`${THEMES}/${draft.id}/publish`, { body: {} }, { ifMatch: draft.row_version }));
      this.brand.loadMine();
    });
  }

  protected async useAgain(row: ThemeRow): Promise<void> {
    const say = (key: string): string => this.lang.translate(`brandingPage.${key}`, { n: row.version });
    if (!await this.dialogs.confirm({ title: say('useAgainTitle'), message: say(this.dirty() ? 'useAgainLoses' : 'useAgainText'), confirmText: say('useAgain') })) return;
    await this.run('published', async () => {
      await firstValueFrom(this.sdk.post<ThemeRow>(`${THEMES}/rollback`, { body: { scope_kind: row.scope_kind, scope_ref: row.scope_ref, version: row.version } }));
      this.brand.loadMine();
      this.history.set(false);
    });
  }

  /** A file goes to the draft, which is made first where there is none. */
  protected async choose(kind: FileKind, file: File | undefined): Promise<void> {
    if (!file) return;
    if (!this.isPicture(kind) && !this.tokens()[kind as typeof FONTS[number]]) {
      this.setFont(kind as typeof FONTS[number], file.name.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} -]+/gu, ' ').slice(0, 64));
    }
    await this.run('fileSaved', async () => {
      const draft = await this.draft();
      // Not every system knows what a font file is.
      const body = this.isPicture(kind) ? file : new Blob([file], { type: 'font/woff2' });
      await firstValueFrom(this.sdk.post<unknown>(`${THEMES}/${draft.id}/assets?kind=${kind}`, { body }));
    });
  }

  /** The draft that holds what is on screen. */
  private async draft(): Promise<ThemeRow> {
    const row = this.base();
    const name = this.tokens().app_name?.trim();
    const body = { tokens: trimmed({ ...this.tokens(), app_name: name, hide_vendor_name: !!name && this.tokens().hide_vendor_name }) };
    if (row?.status !== 'draft') return firstValueFrom(this.sdk.post<ThemeRow>(THEMES, { body: { scope_kind: 'deployment', scope_ref: '', ...body } }));
    return this.dirty() ? firstValueFrom(this.sdk.patch<ThemeRow>(`${THEMES}/${row.id}`, { body, ifMatch: row.row_version })) : row;
  }

  private async run(words: string, work: () => Promise<void>): Promise<void> {
    this.done.set(null);
    this.failed.set(null);
    this.busy.set(true);
    try {
      await work();
      await this.load();
      this.done.set(this.lang.translate(`brandingPage.${words}`));
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}

function same(one: ThemeTokens, other: ThemeTokens): boolean { return JSON.stringify(trimmed(one)) === JSON.stringify(trimmed(other)); }
