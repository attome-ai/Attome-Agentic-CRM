import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LangService, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { EntityService, type FieldShape, fieldShape, targetOf } from '@attome/xrm/core/entity/data';
import { conditionFields } from '@attome/xrm/core/entity/shared';
import { PERSON } from '@attome/xrm/core/shipped-names';

/** A field that can stand in a column. A field of a linked record is named by its path: `account_ref.city`. */
export interface ColumnField { name: string; label: string; shape: FieldShape }

/** The columns every record has beside the fields of its type. */
const OF_EVERY_RECORD: readonly FieldShape[] = [
  { name: 'owner_ref', type: 'lookup', target: PERSON }, { name: 'created_at', type: 'date_time' }, { name: 'created_by', type: 'lookup', target: PERSON },
  { name: 'modified_at', type: 'date_time' }, { name: 'modified_by', type: 'lookup', target: PERSON },
];
/** Marks the choice that opens the fields of a linked record. */
const THROUGH = '>';

export function everyRecordColumns(lang: LangService): ColumnField[] {
  return OF_EVERY_RECORD.map(shape => ({ name: shape.name, label: lang.translate(`recordList.columns.${shape.name}`), shape }));
}

/** A field of the record type itself, or of the one `link` leads to. */
export function columnField(field: FieldSchema, link?: { name: string; label: string } | null): ColumnField {
  const label = field.display_name || field.name;
  const shape = { ...fieldShape(field), target: targetOf(field) };
  return link ? { name: `${link.name}.${field.name}`, label: `${link.label} \u203a ${label}`, shape } : { name: field.name, label, shape };
}

/** Finds a field by its name and hands it over as a column; a link offers the fields of the record it leads to as well. */
@Component({
  selector: 'xrm-add-column',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  template: `
    <!-- A fresh box after every field that was added. -->
    @for (turn of [turn()]; track turn) {
      @let words = link() ? ('queryBuilder.fieldOf' | translate: { link: link()!.label }) : ('queryBuilder.addColumn' | translate);
      <div class="field">
        <span>{{ words }}</span>
        <div class="with-buttons">
          <base-combo adds class="grow" [options]="options()" [loading]="loading()" [failed]="failed()" (retry)="again()" [label]="words" testId="add-column"
                      [placeholder]="'recordList.filter.field' | translate" (chosen)="take($event)" />
          @if (link()) {
            <button type="button" class="icon-btn" [attr.aria-label]="'ui.close' | translate" (click)="leave()"><i class="las la-times" aria-hidden="true"></i></button>
          }
        </div>
      </div>
    }
  `,
  styles: ':host { display: block; max-inline-size: 26rem; }',
})
export class AddColumnComponent {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly destroyed = inject(DestroyRef);

  readonly fields = input.required<readonly FieldSchema[]>();
  /** The names that are columns already. */
  readonly taken = input<readonly string[]>([]);
  /** What else can be shown, such as a value the query works out. */
  readonly more = input<readonly ColumnField[]>([]);
  readonly added = output<ColumnField>();

  protected readonly turn = signal(0);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly link = signal<{ name: string; label: string; entity: string } | null>(null);
  private readonly linked = signal<readonly FieldSchema[]>([]);

  private readonly offered = computed(() => {
    const link = this.link();
    const taken = new Set(this.taken());
    const offered = new Map<string, { label: string; column?: ColumnField; leadsTo?: string }>();
    for (const field of conditionFields(link ? this.linked() : this.fields(), null, this.lang.intlLocale())) {
      const column = columnField(field, link);
      const label = field.display_name || field.name;
      if (!taken.has(column.name)) offered.set(column.name, { label, column });
      const leadsTo = field.field_type === 'lookup' && !link ? column.shape.target : null;
      if (leadsTo) offered.set(THROUGH + field.name, { label: this.lang.translate('queryBuilder.through', { link: label }), column, leadsTo });
    }
    if (link) return offered;
    for (const column of [...this.more(), ...everyRecordColumns(this.lang)]) {
      if (!taken.has(column.name) && !offered.has(column.name)) offered.set(column.name, { label: column.label, column });
    }
    return offered;
  });
  protected readonly options = computed<ComboOption[]>(() => [...this.offered()].map(([value, { label }]) => ({ value, label })));

  take(option: ComboOption | null): void {
    const chosen = option && this.offered().get(option.value);
    if (!chosen?.column) return;
    if (chosen.leadsTo) { this.open(chosen.column, chosen.leadsTo); return; }
    this.leave();
    this.added.emit(chosen.column);
  }

  protected leave(): void {
    this.link.set(null);
    this.turn.update(turn => turn + 1);
  }

  protected again(): void {
    const link = this.link();
    if (link) this.open(link, link.entity);
  }

  private open({ name, label }: Pick<ColumnField, 'name' | 'label'>, entity: string): void {
    this.link.set({ name, label, entity });
    this.linked.set([]);
    this.failed.set(false);
    this.loading.set(true);
    this.turn.update(turn => turn + 1);
    this.entities.getSchema(entity).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: schema => { this.linked.set(schema.fields); this.loading.set(false); },
      error: () => { this.loading.set(false); this.failed.set(true); },
    });
  }
}
