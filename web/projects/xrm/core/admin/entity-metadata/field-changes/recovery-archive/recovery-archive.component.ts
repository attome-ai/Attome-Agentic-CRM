import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, ComboComponent, type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';
import {
  ARCHIVE_REASONS, FieldChangeService, structureErrorText, type ArchiveReason, type ArchiveRow, type RestoreCounts,
} from '@attome/xrm/core/admin/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

/**
 * What a record type's field changes put aside for 30 days: values of deleted
 * fields and values a change of type emptied. It lists where they belong,
 * never the values themselves. Restoring fills only empty fields; a deleted
 * field has to be added again first.
 */
@Component({
  selector: 'xrm-recovery-archive',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, ComboComponent, DataTableComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  templateUrl: './recovery-archive.component.html',
  host: { class: 'page-stack' },
})
export class RecoveryArchiveComponent implements OnInit {
  private readonly svc = inject(FieldChangeService);
  private readonly lang = inject(LangService);
  private readonly destroyRef = inject(DestroyRef);

  /** The record type's API name. */
  readonly entity = input.required<string>();
  /** Its fields now; a deleted field's name can be typed as well. */
  readonly fields = input<readonly { name: string; label: string }[]>([]);
  readonly initialField = input('');

  readonly reasons = ARCHIVE_REASONS;
  readonly pageSize = 25;

  readonly field = signal<string | null>(null);
  readonly reason = signal<ArchiveReason | ''>('');
  readonly includeRestored = signal(false);

  readonly rows = signal<ArchiveRow[] | null>(null);
  readonly total = signal(0);
  readonly page = signal(1);
  readonly error = signal<string | null>(null);
  /** Why a restore was refused. */
  readonly refused = signal<string | null>(null);
  readonly busyId = signal<string | null>(null);
  readonly notice = signal<string | null>(null);

  readonly choices = computed(() => this.fields().map(field => ({ value: field.name, label: field.label })));
  readonly columns = computed<DataColumn<ArchiveRow>[]>(() => [
    { key: 'record_id', label: this.lang.translate('fieldChange.archive.record') },
    { key: 'field_logicalname', label: this.lang.translate('fieldChange.archive.field'), value: row => this.fields().find(field => field.name === row.field_logicalname)?.label ?? row.field_logicalname },
    { key: 'reason', label: this.lang.translate('fieldChange.archive.reason'), value: row => this.lang.translate(`fieldChange.archive.reasons.${row.reason}`) },
    { key: 'archived_at', label: this.lang.translate('fieldChange.archive.archivedAt'), kind: 'moment' },
    { key: 'expires_at', label: this.lang.translate('fieldChange.archive.expiresAt'), kind: 'day' },
  ]);

  ngOnInit(): void {
    this.field.set(this.initialField() || null);
    this.load();
  }

  /** The filter changed: from the first page again. */
  apply(): void {
    this.load(1);
  }

  load(page = this.page()): void {
    this.error.set(null);
    this.svc.listArchive({
      entity: this.entity(),
      field: this.field()?.trim() || undefined,
      reason: this.reason() || undefined,
      include_restored: this.includeRestored(),
    }, page, this.pageSize).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: answer => { this.rows.set(answer.items); this.total.set(answer.total); this.page.set(page); },
      error: (e: ApiError) => this.error.set(structureErrorText(this.lang, e)),
    });
  }

  restoreOne(row: ArchiveRow): void {
    this.restore(row.id, this.svc.restoreArchived(row.id), false);
  }

  /** Every value of the chosen field, a batch at a time. */
  restoreAll(): void {
    const field = this.field()?.trim();
    if (field) this.restore('*', this.svc.restoreField(this.entity(), field), true);
  }

  private restore(id: string, call: ReturnType<FieldChangeService['restoreArchived']>, wholeField: boolean): void {
    if (this.busyId()) return;
    this.busyId.set(id);
    this.notice.set(null);
    this.refused.set(null);
    call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: counts => { this.busyId.set(null); this.notice.set(this.inWords(counts, wholeField)); this.load(); },
      error: (e: ApiError) => { this.busyId.set(null); this.refused.set(structureErrorText(this.lang, e)); },
    });
  }

  private inWords(counts: RestoreCounts, wholeField: boolean): string {
    const t = (key: string, count: number) => this.lang.translate(`fieldChange.archive.${key}`, { count });
    return [
      t('restoredCount', counts.restored),
      counts.skipped_filled ? t('filledCount', counts.skipped_filled) : '',
      counts.skipped_not_convertible ? t('notConvertibleCount', counts.skipped_not_convertible) : '',
      counts.missing_records ? t('missingCount', counts.missing_records) : '',
      wholeField && counts.remaining ? t('remaining', counts.remaining) : '',
    ].filter(Boolean).join(' ');
  }
}
