import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe, inRow } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { DuplicatesService, MergePicks, MergePreview, MergeResponse } from '@attome/xrm/core/admin/data';
import { EntityRecordResponse, EntityService, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { forkJoin } from 'rxjs';

/** One field row of the side-by-side view. */
export interface MergeFieldRow {
  name: string;
  label: string;
  survivor: string;
  merged: string;
  /** Both records hold the same value: nothing to pick. */
  same: boolean;
}

type Side = 'survivor' | 'merged';

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * A15-T10: merges two records attribute by attribute. The records sit side by
 * side with a radio per field that differs; the defaults are what the
 * entity's survivorship rules would keep (the server's merge preview with no
 * picks), and every change of a pick asks the preview again, so the result
 * column, the related rows that move, the flows the merge starts and the
 * merge mode are always the server's own answer before Confirm. Confirm
 * sends the picks with the merge (`POST /{entity}/{id}/merge`, `picks`).
 * Swap makes the other record the survivor.
 *
 * The API merges a pair; three or more duplicates are merged one pair at a
 * time into the same survivor.
 */
@Component({
  selector: 'xrm-merge-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, RecordNameComponent, TranslatePipe],
  styles: '.merge-effects { margin: 1rem 0; padding-inline-start: 1.125rem; }',
  templateUrl: './merge-dialog.component.html',
})
export class MergeDialogComponent {
  private readonly entities = inject(EntityService);
  private readonly duplicates = inject(DuplicatesService);
  private readonly lang = inject(LangService);
  private readonly words = inject(FieldText);
  private readonly names = inject(RecordNames);

  readonly entity = input.required<string>();
  readonly survivorId = input.required<string>();
  readonly mergedId = input.required<string>();
  /** The queue row this merge settles, when it came from one. */
  readonly candidateId = input<string | null>(null);

  readonly merged = output<MergeResponse>();
  readonly cancelled = output<void>();

  /** The record that survives (Swap flips it). */
  readonly survivor = signal<string>('');
  readonly other = signal<string>('');
  readonly records = signal<{ survivor: EntityRecordResponse; merged: EntityRecordResponse } | null>(null);
  readonly fields = signal<FieldSchema[]>([]);
  readonly picks = signal<Record<string, Side>>({});
  readonly preview = signal<MergePreview | null>(null);
  readonly loading = signal(true);
  readonly merging = signal(false);
  readonly error = signal<string | null>(null);

  /** Every field either record holds, in schema order. */
  readonly rows = computed<MergeFieldRow[]>(() => {
    const recs = this.records();
    if (!recs) return [];
    const a = recs.survivor.data as Record<string, unknown>;
    const b = recs.merged.data as Record<string, unknown>;
    return this.fields()
      .map(field => ({
        name: field.name,
        label: this.label(field.name),
        survivor: this.read(recs.survivor, field),
        merged: this.read(recs.merged, field),
        same: same(a[field.name], b[field.name]),
      }))
      .filter(row => row.survivor !== '' || row.merged !== '');
  });

  /** What the survivor will hold, per field, after the merge. */
  readonly result = computed<Record<string, string>>(() => {
    const recs = this.records();
    if (!recs) return {};
    const out: Record<string, string> = {};
    for (const row of this.rows()) {
      out[row.name] = this.picks()[row.name] === 'merged' ? row.merged : row.survivor;
    }
    return out;
  });

  readonly movedTotal = computed(() => (this.preview()?.moved ?? []).reduce((n, m) => n + m.count, 0));
  /** How many of each record type move; the server names the lookup (`note.regarding`). */
  readonly moved = computed(() => {
    const counts = new Map<string, number>();
    for (const { relationship, count } of this.preview()?.moved ?? []) {
      const entity = relationship.split('.')[0];
      if (count) counts.set(entity, (counts.get(entity) ?? 0) + count);
    }
    return this.inRow([...counts].map(([entity, count]) => `${this.names.type(entity)?.name ?? entity} (${count})`));
  });
  /** The fields nobody chose a value for yet. */
  readonly undecided = computed(() => this.inRow((this.preview()?.conflicts ?? []).map(name => this.label(name))));
  protected inRow(names: readonly string[]): string { return inRow(names, this.lang); }

  constructor() {
    effect(() => {
      const survivor = this.survivorId();
      const merged = this.mergedId();
      untracked(() => {
        this.survivor.set(survivor);
        this.other.set(merged);
        this.load();
      });
    });
  }

  private label(name: string): string {
    return this.fields().find(field => field.name === name)?.display_name || name;
  }

  /** A value of one of the two records, the way a person reads it. */
  private read(record: EntityRecordResponse, field: FieldSchema): string {
    const lookup = (record as { lookups?: Record<string, { name?: string | null } | undefined> }).lookups?.[field.name];
    const values = record.data as Record<string, unknown>;
    return lookup?.name || this.words.of(values[field.name], fieldShape(field), values);
  }

  swap(): void {
    const s = this.survivor();
    this.survivor.set(this.other());
    this.other.set(s);
    this.load();
  }

  pick(field: string, side: Side): void {
    this.picks.update(p => ({ ...p, [field]: side }));
    this.refreshPreview();
  }

  private load(): void {
    const entity = this.entity();
    this.loading.set(true);
    this.error.set(null);
    this.preview.set(null);
    forkJoin({
      schema: this.entities.getSchema(entity),
      survivor: this.entities.get(entity, this.survivor()),
      merged: this.entities.get(entity, this.other()),
      preview: this.duplicates.mergePreview(entity, this.survivor(), this.other()),
    }).subscribe({
      next: ({ schema, survivor, merged, preview }) => {
        const fields = [...schema.fields].sort((x, y) => x.sort_order - y.sort_order);
        this.fields.set(fields);
        this.records.set({ survivor, merged });
        // Defaults: what the survivorship rules keep.
        const picks: Record<string, Side> = {};
        const mergedData = merged.data as Record<string, unknown>;
        const survivorData = survivor.data as Record<string, unknown>;
        for (const { name } of fields) {
          if (same(survivorData[name], mergedData[name])) continue;
          picks[name] = name in preview.result && same(preview.result[name], mergedData[name]) ? 'merged' : 'survivor';
        }
        this.picks.set(picks);
        this.preview.set(preview);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  /** The picks the merge sends: only the fields where the records differ. */
  private wirePicks(): MergePicks {
    const out: MergePicks = {};
    for (const row of this.rows()) {
      if (!row.same && this.picks()[row.name]) out[row.name] = this.picks()[row.name];
    }
    return out;
  }

  private refreshPreview(): void {
    this.duplicates.mergePreview(this.entity(), this.survivor(), this.other(), this.wirePicks()).subscribe({
      next: p => this.preview.set(p),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  confirm(): void {
    const recs = this.records();
    if (!recs || !this.preview()) return;
    this.merging.set(true);
    this.error.set(null);
    this.duplicates.mergeRecords(this.entity(), this.survivor(), this.other(), {
      picks: this.wirePicks(),
      candidateId: this.candidateId() ?? undefined,
      rowVersion: recs.survivor.row_version,
    }).subscribe({
      next: r => {
        this.merging.set(false);
        this.merged.emit(r);
      },
      error: (e: ApiError) => {
        this.merging.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
