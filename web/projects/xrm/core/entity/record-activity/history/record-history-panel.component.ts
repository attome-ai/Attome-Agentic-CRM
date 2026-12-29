import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AgoPipe, ApiError, LangService, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { XRM_FIELD_POLICY } from '@attome/xrm/core/entity/rules';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import type { Subscription } from 'rxjs';
import { Happenings } from '../happenings';
import { RecordHistoryChange, RecordHistoryField, RecordTimelineService } from '../timeline/record-timeline.service';

/** One field of a save the way the panel shows it. */
export interface ChangedField { field: string; name: string; from: string; to: string; masked: boolean }

/** One save: what was done, who did it, and what it changed. */
export interface Save { change: RecordHistoryChange; fields: ChangedField[] }

/**
 * What was saved together as one entry: a save may be written down in several
 * steps, the latest first. A field they changed twice went from its first
 * value to its last. Pure.
 */
export function together(changes: readonly RecordHistoryChange[]): RecordHistoryChange[] {
  const out: RecordHistoryChange[] = [];
  for (const change of changes) {
    const last = out.at(-1);
    if (!last || last.group_id !== change.group_id || last.operation !== change.operation) {
      out.push(change);
      continue;
    }
    const fields = new Map(last.fields.map(field => [field.field_name, field]));
    for (const field of change.fields) {
      const later = fields.get(field.field_name);
      fields.set(field.field_name, later
        ? { ...later, old_value: field.old_value, old_display_value: field.old_display_value, old_lookup_name: field.old_lookup_name }
        : field);
    }
    out[out.length - 1] = { ...last, fields: [...fields.values()] };
  }
  return out;
}

/** Fields shown of one save before the rest has to be asked for. */
const SHOWN = 8;

/**
 * A record's change history over `GET /api/v1/{entity}/{id}/history`: one
 * entry for each save, with its fields from the old value to the new one. The
 * server has already dropped every field this person cannot read and withheld
 * the values of sensitive ones (`masked`).
 */
@Component({
  selector: 'xrm-record-history-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MessageComponent, MomentPipe, RecordNameComponent, TranslatePipe],
  styleUrls: ['./record-history-panel.component.css'],
  templateUrl: './record-history-panel.component.html',
})
export class RecordHistoryPanelComponent {
  readonly entityName = input.required<string>();
  readonly recordId   = input.required<string>();

  private readonly service    = inject(RecordTimelineService);
  private readonly lang       = inject(LangService);
  private readonly names      = inject(FieldNames);
  private readonly words      = inject(Happenings);
  private readonly destroyRef = inject(DestroyRef);
  /** The form of the record, when the panel stands in it. */
  private readonly form       = inject(XRM_FIELD_POLICY, { optional: true });

  private readonly changes = signal<readonly RecordHistoryChange[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  private asking?: Subscription;

  protected readonly SHOWN = SHOWN;
  /** Saves whose fields are all shown. */
  protected readonly open = signal<ReadonlySet<string>>(new Set());

  protected readonly saves = computed<Save[]>(() => together(this.changes())
    .map(change => ({ change, fields: change.fields.map(field => this.shown(field)).filter(field => field.masked || field.from !== field.to) }))
    // A save that left everything as it was says nothing.
    .filter(({ change, fields }) => fields.length > 0 || change.operation !== 'updated'));

  constructor() {
    effect(() => {
      this.entityName();
      this.recordId();
      untracked(() => {
        this.changes.set([]);
        this.nextCursor.set(null);
        this.load();
      });
    });
  }

  /** The first page, or the one after what is shown. */
  protected load(): void {
    this.asking?.unsubscribe();
    this.loading.set(true);
    this.error.set(null);
    this.asking = this.service.history(this.entityName(), this.recordId(), this.nextCursor()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: page => {
        this.changes.update(list => [...list, ...page.items]);
        this.nextCursor.set(page.next_cursor ?? null);
        this.loading.set(false);
      },
      error: (problem: ApiError) => {
        this.error.set(this.lang.errorText(problem));
        this.loading.set(false);
      },
    });
  }

  protected title({ change }: Save): string {
    return this.words.operation(change.operation);
  }

  /** How it was made, when not by hand. */
  protected way({ change }: Save): string {
    const way = change.source === 'workflow' ? 'run' : /^(?:batch|agent)(?=:)/.exec(change.group_id)?.[0];
    return way ? this.lang.translate(`recordHistory.group_${way}`) : '';
  }

  protected icon({ change }: Save): string {
    switch (change.operation) {
      case 'created': return 'las la-plus';
      case 'soft_deleted':
      case 'hard_deleted': return 'las la-trash';
      case 'restored': return 'las la-undo';
      default: return 'las la-pen';
    }
  }

  protected showAll(id: string): void {
    this.open.update(all => new Set(all).add(id));
  }

  private shown(field: RecordHistoryField): ChangedField {
    const entity = this.entityName();
    const side = (name?: string | null, value?: string | null) => name || this.words.value(entity, field.field_name, value, this.form?.record?.());
    return {
      field: field.field_name,
      name: this.names.of(entity, field.field_name),
      from: field.masked ? '' : side(field.old_lookup_name, field.old_value),
      to: field.masked ? '' : side(field.new_lookup_name, field.new_value),
      masked: field.masked,
    };
  }
}
