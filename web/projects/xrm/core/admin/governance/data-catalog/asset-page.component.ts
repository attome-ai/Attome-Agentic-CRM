import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { SensitivityComponent, definitionAddress, fillRate } from '@attome/xrm/core/admin/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom, map } from 'rxjs';

import { OpenablePages } from '../openable-pages';
import { AskAccessComponent } from './ask-access.component';
import { AssetAboutComponent } from './asset-about.component';
import { AssetFieldsComponent } from './asset-fields.component';
import { AssetUsesComponent } from './asset-uses.component';
import { CatalogWords, fieldOf } from './catalog-words';
import { type AssetAddress, type CatalogAsset, type CatalogPage, DataCatalogService } from './data-catalog.service';
import { DescriptionFormComponent } from './description-form.component';
import { FieldChoicesComponent } from './field-choices.component';
import { FieldProfileComponent } from './field-profile.component';

/** One thing of the catalogue: what it is, what it holds, what uses it and who looks after it. */
@Component({
  selector: 'xrm-asset-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddressPipe, AskAccessComponent, AssetAboutComponent, AssetFieldsComponent, AssetUsesComponent, DescriptionFormComponent, FieldChoicesComponent, FieldProfileComponent,
    MessageComponent, PageHeaderComponent, RouterLink, SensitivityComponent, StatusComponent, TranslatePipe,
  ],
  host: { class: 'page-stack' },
  template: `
    @if (page(); as page) {
      @let asset = page.asset;
      <base-page-header [heading]="words.name(asset)" [lead]="words.description(asset)" [crumb]="'dataCatalog.title' | translate" crumbLink="/xrm/admin/data/catalog">
        <ng-container titleNote>
          <span class="chip" data-kind>{{ 'dataCatalog.kind.' + asset.kind | translate }}</span>
          @if (asset.label) { <xrm-sensitivity [label]="asset.label" /> }
          @if (page.certification?.status === 'certified') { <base-status tone="good" [label]="'dataCatalog.trusted' | translate" /> }
          @if (page.usage?.unused) { <span class="chip" data-unused>{{ 'dataCatalog.unused' | translate }}</span> }
        </ng-container>
        @if (own(); as address) { <a class="btn btn-primary" data-open [routerLink]="address | address">{{ (asset.kind === 'entity' ? 'dataCatalog.records' : 'dataCatalog.open') | translate }}</a> }
        <button type="button" class="btn" data-describe (click)="describing.set(true)">{{ (asset.description_status === 'missing' ? 'dataCatalog.describe' : 'dataCatalog.redescribe') | translate }}</button>
        @if (mayAsk()) { <button type="button" class="btn" data-ask (click)="asking.set({ id: asset.id, name: words.name(asset) })">{{ 'dataCatalog.ask' | translate }}</button> }
      </base-page-header>
      @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (page.my_request; as request) {
        <p class="notice" data-my-request><i class="las la-info-circle" aria-hidden="true"></i>{{ 'dataCatalog.askedOn' | translate: { day: format.day(request.created_at) } }}</p>
      }
      @if (figures().length) {
        <div class="figures" data-figures>
          @for (one of figures(); track one.key) {
            <div class="figure" [attr.data-figure]="one.key"><span class="figure-name">{{ 'dataCatalog.figure.' + one.key | translate }}</span><span class="figure-value">{{ one.value }}</span><span class="figure-note">{{ one.note }}</span></div>
          }
        </div>
      }
      <div class="with-aside">
        <div class="page-stack">
          @if (page.fields; as fields) {
            <xrm-asset-fields [entity]="asset.ref" [fields]="fields" [profile]="page.profile" [canAsk]="!admin()" (ask)="asking.set({ id: $event.asset_id!, name: $event.name })" (measured)="reload()" />
          }
          @if (choices(); as values) { <xrm-field-choices [entity]="asset.parent_ref!" [field]="field()" [choices]="values" [profile]="profile()" /> }
          @if (profile(); as held) { <xrm-field-profile [entity]="asset.parent_ref!" [profile]="held" [at]="page.profile?.completed_at ?? null" [choices]="!!choices()" /> }
          @if (page.lineage; as uses) { <xrm-asset-uses [asset]="asset" [uses]="uses" /> }
        </div>
        <xrm-asset-about class="page-stack" [page]="page" [canApprove]="compliance()" [busy]="busy()" (approve)="approve(asset)" />
      </div>
      @if (describing()) { <xrm-description-form [asset]="asset" [canApprove]="compliance()" (saved)="described()" (stale)="reload()" (closed)="describing.set(false)" /> }
    } @else {
      <base-page-header [heading]="'dataCatalog.title' | translate" [crumb]="'dataCatalog.title' | translate" crumbLink="/xrm/admin/data/catalog" />
      @if (gone()) { <div class="card"><base-message kind="empty" icon="las la-book" [heading]="'dataCatalog.missing' | translate" [text]="'dataCatalog.missingText' | translate" /></div> }
      @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else { <base-message kind="loading" /> }
    }
    @if (asking(); as what) { <xrm-ask-access [asset]="what.id" [name]="what.name" (sent)="asked()" (closed)="asking.set(null)" /> }
  `,
})
export class AssetPageComponent {
  private readonly service = inject(DataCatalogService);
  private readonly access = inject(AccessService);
  private readonly pages = inject(OpenablePages);
  private readonly fields = inject(FieldNames);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(CatalogWords);

  readonly address = input.required<AssetAddress>();

  private readonly turn = signal(0);
  protected readonly found = answerTo(
    () => ({ address: this.address(), turn: this.turn(), locale: this.lang.intlLocale() }),
    ({ address }) => this.service.open(address).pipe(map(page => ({ address, page }))));
  /** Of the thing the address names; the one before it stays away while this one loads. */
  protected readonly page = computed<CatalogPage | null>(() => { const found = this.found.value(); return found?.address === this.address() ? found.page : null; });
  protected readonly gone = computed(() => this.found.problem()?.kind === 'not_found' || (!this.found.problem() && this.found.value()?.address === this.address()));

  protected readonly admin = computed(() => this.access.hasPrivilege('system.admin'));
  protected readonly compliance = computed(() => this.access.hasPrivilege('admin.compliance'));
  protected readonly mayAsk = computed(() => !this.admin() && !this.page()?.my_request);
  /** Where the thing itself opens: a record type's records, or the page of a view, a report or a flow. */
  protected readonly own = computed(() => {
    const asset = this.page()?.asset;
    return asset ? this.pages.only(asset.kind === 'entity' ? `/xrm/entity/${asset.ref}/list` : definitionAddress(asset.kind, asset.ref)) : null;
  });

  /** The field a page of a field, or of its choices, is about. */
  protected readonly field = computed(() => { const asset = this.page()?.asset; return asset && (asset.kind === 'attribute' || asset.kind === 'option_set') ? fieldOf(asset.ref) : ''; });
  protected readonly profile = computed(() => (this.field() ? this.page()?.profile?.fields.find(one => one.field === this.field()) ?? null : null));
  protected readonly choices = computed(() => {
    const [field, type] = [this.field(), this.page()?.asset.parent_ref];
    const values = field && type ? this.fields.choices(type, field) : null;
    return values?.length ? values : null;
  });

  protected readonly figures = computed(() => {
    const page = this.page();
    const { format, words } = this;
    const [usage, profile] = [page?.usage, this.profile()];
    const figures = usage ? [
      { key: 'records', value: format.number(usage.record_count), note: usage.last_write_at ? words.say('lastWrite', { when: format.ago(usage.last_write_at) }) : '' },
      { key: 'searches', value: format.number(usage.search_impressions_30d), note: words.say('days30') },
    ] : [];
    const quality = page?.quality ?? [];
    if (quality.length) {
      const overall = quality.find(one => one.dimension === 'overall')?.score ?? quality.reduce((sum, one) => sum + one.score, 0) / quality.length;
      const parts = quality.filter(one => one.dimension !== 'overall').sort((a, b) => a.score - b.score);
      figures.push({
        key: 'quality', value: format.percent(overall / 100),
        note: parts.length ? words.say('weakest', { part: this.lang.translate(`dataQuality.dimension.${parts[0].dimension}`), score: format.percent(parts[0].score / 100) }) : '',
      });
    }
    if (profile) {
      figures.push(
        { key: 'filled', value: format.percent(fillRate(profile) / 100), note: words.say('ofRecords', { done: format.number(profile.rows - profile.nulls - profile.blanks), count: profile.rows, n: format.number(profile.rows) }) },
        { key: 'different', value: format.number(profile.distinct_count), note: profile.distinct_is_lower_bound ? words.say('atLeast') : '' });
    }
    return figures;
  });

  protected readonly describing = signal(false);
  /** What access is asked for. */
  protected readonly asking = signal<{ id: string; name: string } | null>(null);
  protected readonly busy = signal(false);
  /** What was just done, said on the page it was done on. */
  private readonly done = signal<{ at: AssetAddress; words: string } | null>(null);
  protected readonly said = computed(() => (this.done()?.at === this.address() ? this.done()!.words : null));
  private readonly refused = signal<{ at: AssetAddress; words: string } | null>(null);
  protected readonly failed = computed(() => (this.refused()?.at === this.address() ? this.refused()!.words : null));

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected described(): void {
    this.describing.set(false);
    this.say(this.compliance() ? 'saved' : 'savedDraft');
  }

  protected asked(): void {
    this.asking.set(null);
    this.say('asked');
  }

  protected async approve(asset: CatalogAsset): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.service.approve(asset));
      this.say('approved');
    } catch (error) {
      this.done.set(null);
      this.refused.set({ at: this.address(), words: this.words.fault(error, 'changedMeanwhile') });
      this.reload();
    } finally {
      this.busy.set(false);
    }
  }

  private say(key: string): void {
    this.refused.set(null);
    this.done.set({ at: this.address(), words: this.words.say(key) });
    this.reload();
  }
}
