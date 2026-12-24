import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, viewChild } from '@angular/core';
import { ApiComponents, LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, PopoverComponent } from '@attome/base/ui';
import { FieldSchema } from '@attome/xrm';
import { EntityService, FieldText, fieldShape } from '@attome/xrm/core/entity/data';

type HistoryChange = ApiComponents['schemas']['RecordHistoryChange'];
type HistoryField = ApiComponents['schemas']['RecordHistoryField'];

/** One past value of the field, as the popover lists it. */
export interface FieldHistoryEntry {
  auditId: string;
  changedOn: string;
  who: string | null;
  oldText: string | null;
  newText: string | null;
  /** The stored old value, typed for the form control; absent when masked. */
  restoreValue: unknown;
  masked: boolean;
}

/** The value a field's control takes for a stored history value. */
export function controlValue(fieldType: string | null | undefined, raw: string | null | undefined): unknown {
  if (raw === null || raw === undefined || raw === '') return null;
  switch (fieldType) {
    case 'number':
    case 'currency': {
      const n = Number(raw);
      return Number.isFinite(n) ? n : raw;
    }
    case 'bool':
      return raw === 'true';
    case 'date':
      return raw.slice(0, 10);
    default:
      return raw;
  }
}

/** The entries for one field from a page of the record's history. `words` says a stored value as people read it. */
export function entriesFor(changes: readonly HistoryChange[], fieldName: string, words: (raw: string) => string = raw => raw): FieldHistoryEntry[] {
  const out: FieldHistoryEntry[] = [];
  for (const change of changes) {
    const field: HistoryField | undefined = change.fields.find(f => f.field_name === fieldName);
    if (!field) continue;
    const text = (side: 'old' | 'new') => {
      const raw = side === 'old' ? field.old_value : field.new_value;
      const display = side === 'old' ? field.old_display_value : field.new_display_value;
      const lookup = side === 'old' ? field.old_lookup_name : field.new_lookup_name;
      return lookup || display || (raw ? words(raw) : null);
    };
    out.push({
      auditId: change.audit_id,
      changedOn: change.changed_on,
      who: change.user_display_name ?? null,
      oldText: field.masked ? null : text('old'),
      newText: field.masked ? null : text('new'),
      restoreValue: field.masked ? undefined : controlValue(field.field_type, field.old_value),
      masked: field.masked,
    });
  }
  return out;
}

/**
 * The clock beside a field's name: what the field held before (who changed it,
 * when, from what to what), and a way to put a value back. Saving the form
 * then writes it like any other change.
 */
@Component({
  selector: 'attome-field-history',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MomentPipe, PopoverComponent, TranslatePipe],
  styles: `
    :host { display: inline-flex; }
    .row-list { margin: -.5rem; max-block-size: 20rem; overflow: auto; }
    .change { font-weight: 400; }
    del { color: var(--color-text-secondary); }
  `,
  templateUrl: './field-history.component.html',
})
export class FieldHistoryComponent {
  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();
  readonly field = input.required<FieldSchema>();
  /** The old value the person chose to put back. */
  readonly restored = output<unknown>();

  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly text = inject(FieldText);
  private readonly popover = viewChild.required(PopoverComponent);

  readonly loading = signal(false);
  readonly failed = signal(false);
  private readonly changes = signal<readonly HistoryChange[]>([]);
  readonly entries = computed(() => entriesFor(this.changes(), this.field().name, raw => this.text.of(raw, fieldShape(this.field()))));
  readonly label = computed(() =>
    this.lang.translate('fieldInput.historyOf', { field: this.field().display_name || this.field().name }));

  load(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.entities.fieldHistory(this.entityName(), this.recordId(), this.field().name).subscribe({
      next: page => {
        this.changes.set(page.items);
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      },
    });
  }

  restore(entry: FieldHistoryEntry): void {
    if (entry.masked) return;
    this.restored.emit(entry.restoreValue);
    this.popover().close();
  }
}
