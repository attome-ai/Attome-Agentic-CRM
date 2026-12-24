import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { FieldValueComponent } from '@attome/xrm/core/entity/fields';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom, map } from 'rxjs';

import { MasterDataService, type MasterProvenance } from './master-data.service';
import { SystemVersionsComponent } from './system-versions.component';

/** One field: its value, and why it is that one. */
interface SourceRow extends MasterProvenance { field: FieldSchema; value: unknown }

/**
 * The Sources tab of a record that several systems send: which system each
 * value came from and why, a pin to keep a value whatever they send, and
 * what each of them sent (docs/master-data.md).
 */
@Component({
  selector: 'xrm-golden-record-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, FieldValueComponent, RowActionsDirective, SystemVersionsComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'golden-panel' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <h3>{{ 'masterData.sources' | translate }}</h3>
    <p class="muted">{{ 'masterData.sourcesText' | translate }}</p>
    <base-data-table rowKey="attribute" testId="golden-values" [columns]="columns()" [rows]="rows()" [error]="error()" [label]="'masterData.sources' | translate"
                     [emptyHeading]="'masterData.none' | translate" [emptyText]="'masterData.noneText' | translate" (retry)="reload()">
      <ng-template [baseCell]="rows()" column="value" let-row><xrm-field-value [field]="row.field" [value]="row.value" [row]="values()" /></ng-template>
      <ng-template [baseRowActions]="rows()" let-row>
        @if (type()?.may_act) {
          <button type="button" class="btn btn-sm" [attr.data-pin]="row.attribute" [disabled]="busy()" [attr.aria-label]="(row.pinned ? 'masterData.unpinOf' : 'masterData.pinOf') | translate: { field: row.field.display_name }" (click)="pin(row)">
            <i class="las la-thumbtack" aria-hidden="true"></i>{{ (row.pinned ? 'masterData.unpin' : 'masterData.pin') | translate }}</button>
        }
      </ng-template>
    </base-data-table>
    <h3>{{ 'masterData.versions' | translate }}</h3>
    <xrm-system-versions [entityName]="entityName()" [recordId]="recordId()" [mayAct]="type()?.may_act ?? false" (changed)="reload()" />
  `,
})
export class GoldenRecordPanelComponent {
  private readonly lang = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly master = inject(MasterDataService);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  private readonly turn = signal(0);
  private readonly schema = answerTo(() => this.entityName(), entity => this.entities.getSchema(entity));
  private readonly record = answerTo(() => ({ entity: this.entityName(), id: this.recordId(), turn: this.turn() }), one => this.entities.get(one.entity, one.id));
  private readonly sources = answerTo(() => ({ entity: this.entityName(), id: this.recordId(), turn: this.turn() }), one => this.master.provenance(one.entity, one.id));
  protected readonly type = answerTo(() => this.entityName(), entity => this.master.types().pipe(map(page => page.items.find(one => one.entity === entity) ?? null))).value;

  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly error = computed(() => this.schema.error() ?? this.record.error() ?? this.sources.error());
  protected readonly values = computed(() => this.record.value()?.data ?? null);
  /** The fields in the order of the form. */
  protected readonly rows = computed<SourceRow[] | null>(() => {
    const [schema, values, sources] = [this.schema.value(), this.values(), this.sources.value()];
    if (!schema || !values || !sources) return null;
    const from = new Map(sources.items.map(one => [one.attribute, one]));
    return schema.fields.flatMap(field => {
      const source = from.get(field.name);
      return source ? [{ ...source, field, value: values[field.name] }] : [];
    });
  });
  protected readonly columns = computed<DataColumn<SourceRow>[]>(() => {
    const say = (key: string) => this.lang.translate(`masterData.${key}`);
    return [
      { key: 'attribute', label: say('field'), value: row => row.field.display_name || row.attribute, sortable: false },
      { key: 'value', label: say('value'), sortable: false },
      { key: 'source_system', label: say('from'), value: row => row.source_system || say('byPerson'), note: row => row.external_id, sortable: false },
      { key: 'received_at', label: say('since'), kind: 'moment', value: row => row.received_at ?? row.chosen_at, sortable: false },
      { key: 'rule', label: say('why'), value: row => say(`rule.${row.pinned ? 'pinned' : row.rule}`), sortable: false },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async pin(row: SourceRow): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    const [entity, id, field] = [this.entityName(), this.recordId(), row.field.display_name || row.attribute];
    try {
      await firstValueFrom(row.pinned ? this.master.unpin(entity, id, row.attribute) : this.master.pin(entity, id, row.attribute), { defaultValue: null });
      this.done.set(this.lang.translate(row.pinned ? 'masterData.unpinned' : 'masterData.pinned', { field }));
      this.reload();
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
