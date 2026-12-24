import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { AccessService } from '@attome/xrm/core/access/data';
import { type ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import { DataProfileService, SensitivityComponent, fillRate } from '@attome/xrm/core/admin/data';
import { firstValueFrom } from 'rxjs';

import { CatalogWords, assetLink } from './catalog-words';
import type { CatalogField, CatalogPage } from './data-catalog.service';

/** The fields of a record type: what each holds, who may see it and how many records have it filled in. */
@Component({
  selector: 'xrm-asset-fields',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, RowActionsDirective, SensitivityComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <h2>{{ 'dataCatalog.fields' | translate }}</h2>
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="catalog-fields" rowKey="logicalname" [columns]="columns()" [rows]="fields()" [label]="'dataCatalog.fields' | translate" [emptyHeading]="'dataCatalog.noFields' | translate">
      @if (canMeasure()) {
        <button tableFilter type="button" class="btn btn-sm" data-measure [disabled]="busy()" (click)="measure()">
          @if (busy()) { <i class="las la-circle-notch spin" aria-hidden="true"></i> }{{ (busy() ? 'dataCatalog.measuring' : profile() ? 'dataCatalog.measureAgain' : 'dataCatalog.measure') | translate }}</button>
      }
      <ng-template [baseCell]="fields()" column="label" let-row>
        @if (row.hidden) { <span class="muted">{{ 'dataCatalog.hidden' | translate }}</span> } @else if (row.label) { <xrm-sensitivity [label]="row.label" /> } @else { — }
      </ng-template>
      @if (canAsk() && asksFor()) {
        <ng-template [baseRowActions]="fields()" let-row>
          @if (row.hidden && row.asset_id) { <button type="button" class="btn btn-sm" [attr.data-ask-for]="row.logicalname" (click)="ask.emit(row)">{{ 'dataCatalog.ask' | translate }}</button> }
        </ng-template>
      }
    </base-data-table>
    @if (measuredOn(); as text) { <p class="hint" data-measured>{{ text }}</p> }
  `,
})
export class AssetFieldsComponent {
  private readonly access = inject(AccessService);
  private readonly profiles = inject(DataProfileService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(CatalogWords);

  readonly entity = input.required<string>();
  readonly fields = input.required<readonly CatalogField[]>();
  readonly profile = input.required<CatalogPage['profile']>();
  readonly canAsk = input(false);
  readonly ask = output<CatalogField>();
  /** The records were counted anew. */
  readonly measured = output();

  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly canMeasure = computed(() => this.access.hasPrivilege('admin.compliance'));
  protected readonly asksFor = computed(() => this.fields().some(field => field.hidden && field.asset_id));

  protected readonly columns = computed<DataColumn<CatalogField>[]>(() => {
    const { words } = this;
    const filled = new Map(this.profile()?.fields.map(one => [one.field, fillRate(one)]));
    const columns: DataColumn<CatalogField>[] = [
      { key: 'name', label: words.say('name'), link: field => (field.hidden ? null : assetLink(field.asset_id)) },
      { key: 'field_type', label: words.say('holds'), value: field => field.field_type && this.lang.translate(`fieldTypes.${field.field_type}`) },
      { key: 'label', label: words.say('by.label'), value: field => (field.hidden ? words.say('hidden') : field.label && this.lang.translate(`sensitivity.${field.label}`)) },
      { key: 'is_required', label: words.say('required'), kind: 'yes-no', value: field => (field.hidden ? null : field.is_required), wideOnly: true },
    ];
    if (filled.size) {
      columns.push({ key: 'filled', label: words.say('figure.filled'), kind: 'number', value: field => filled.get(field.logicalname), written: field => this.format.percent(filled.get(field.logicalname)! / 100) });
    }
    return columns;
  });

  protected readonly measuredOn = computed(() => {
    const profile = this.profile();
    return profile?.completed_at ? this.words.say('countedOn', { when: this.format.ago(profile.completed_at), count: profile.row_count, n: this.format.number(profile.row_count) }) : null;
  });

  protected async measure(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      if (await firstValueFrom(this.profiles.measure(this.entity()))) this.measured.emit();
      else this.failed.set(this.words.say('notMeasured'));
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
