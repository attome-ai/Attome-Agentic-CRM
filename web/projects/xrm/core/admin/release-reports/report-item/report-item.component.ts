import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { type ApiError, DayPipe, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { StatusComponent, type Tone } from '@attome/base/ui';
import {
  ARCHIVE_BACKED_KINDS, type ItemRestoreResult, ReleaseReportService, type ReportItem, type ReportItemKind, type ReportItemView, stableErrorCode, structureErrorText,
} from '@attome/xrm/core/admin/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

import { ReportWords } from '../report-text';

const TONES: Record<string, Tone> = { open: 'warning', info: 'info', expired: 'neutral', superseded: 'neutral', dismissed: 'neutral' };

/**
 * One thing a release did that somebody should know about (design §10.2): what
 * happened in a sentence, the two values when they differ, and what can be
 * decided. Every decision sends the version of the item that was read; when
 * somebody else was faster the page is asked to read it again (`stale`).
 */
@Component({
  selector: 'attome-report-item',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, RecordNameComponent, StatusComponent, TranslatePipe],
  template: `
    @let one = item();
    <article class="card field-stack" [attr.aria-labelledby]="'item-' + one.id">
      <div class="section-header"><h3 [id]="'item-' + one.id">{{ 'releaseReport.kinds.' + one.kind | translate }}</h3><base-status [state]="one.status" [label]="'releaseReport.itemStatus.' + one.status | translate" [tone]="tone()" /></div>
      <p>{{ words.sentence(one) }}</p>
      @if (one.record_id || conflict()) {
        <dl class="facts" data-testid="facts">
          @if (one.record_id; as id) { <dt>{{ 'releaseReport.record' | translate }}</dt><dd><xrm-record-name link [entity]="one.entity_logicalname" [id]="id" /></dd> }
          @if (one.values; as values) {
            <dt>{{ 'releaseReport.yours' | translate }}</dt><dd dir="auto">{{ words.value(values.theirs) }}</dd>
            <dt>{{ 'releaseReport.theirs' | translate }}</dt><dd dir="auto">{{ words.value(values.ours) }}</dd>
          }
          @if (one.decided_at; as day) { <dt>{{ 'releaseReport.decided' | translate }}</dt><dd>{{ day | day }}</dd> }
        </dl>
      }
      @if (conflict() && !one.values) { <p class="hint" data-testid="no-values">{{ (one.values_hidden ? 'releaseReport.valuesHidden' : 'releaseReport.valuesMissing') | translate }}</p> }
      @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert" data-testid="item-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (open() || one.status === 'info') {
        <div class="btn-row-inline">
          @if (open() && conflict()) {
            <button type="button" class="btn btn-sm" data-testid="keep" [disabled]="busy()" (click)="keep()">{{ 'releaseReport.keep' | translate }}</button>
            @if (one.has_values && !one.values_hidden) { <button type="button" class="btn btn-sm" data-testid="take" [disabled]="busy() || (!!one.record_id && seen() === null)" (click)="take()">{{ 'releaseReport.take' | translate }}</button> }
          }
          @if (open() && archived()) { <button type="button" class="btn btn-sm" data-testid="restore" [disabled]="busy()" (click)="restore()">{{ 'releaseReport.restore' | translate }}</button> }
          <button type="button" class="btn btn-sm btn-text" data-testid="dismiss" [disabled]="busy()" (click)="dismiss()">{{ 'releaseReport.dismiss' | translate }}</button>
        </div>
      }
    </article>
  `,
})
export class ReportItemComponent {
  private readonly service = inject(ReleaseReportService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(ReportWords);

  readonly item = input.required<ReportItemView>();
  /** The item after a decision. */
  readonly changed = output<ReportItemView>();
  /** Somebody else was faster: it has to be read again. */
  readonly stale = output<void>();

  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  /**
   * The record's version when this was shown. The new value is written only
   * over that one, so it is never read again at the click.
   */
  protected readonly seen = signal<number | null>(null);

  protected readonly open = computed(() => this.item().status === 'open');
  protected readonly conflict = computed(() => this.item().kind === 'conflict');
  protected readonly archived = computed(() => ARCHIVE_BACKED_KINDS.includes(this.item().kind as ReportItemKind));
  protected readonly tone = computed<Tone>(() => TONES[this.item().status] ?? 'good');
  /** The record whose version is needed, while there is something to decide about it. */
  private readonly record = computed(() => {
    const { record_id, entity_logicalname, has_values, values_hidden } = this.item();
    return this.open() && this.conflict() && has_values && !values_hidden && record_id ? `${entity_logicalname}/${record_id}` : '';
  });

  constructor() {
    effect(onCleanup => {
      const [entity, id] = this.record().split('/');
      untracked(() => this.seen.set(null));
      if (!id) return;
      const request = this.service.recordRowVersion(entity, id).subscribe({
        next: version => this.seen.set(version),
        // The record is gone or cannot be read: keeping one's own value still works.
        error: (e: ApiError) => this.failed.set(structureErrorText(this.lang, e)),
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected keep(): void { this.decide(this.service.accept(this.item()), 'kept'); }

  protected take(): void { this.decide(this.service.useMine(this.item(), this.seen() ?? undefined), 'taken'); }

  protected dismiss(): void { this.decide(this.service.dismiss(this.item()), 'dismissed'); }

  protected restore(): void {
    this.run(this.service.restore(this.item().id), (answer: ItemRestoreResult) => {
      const { restored, skipped_filled, skipped_not_convertible, missing_records } = answer.restore;
      const n = (value: number) => this.format.number(value);
      const left = answer.remaining > 0 ? ` ${this.lang.translate('releaseReport.results.remaining', { count: answer.remaining, n: n(answer.remaining) })}` : '';
      this.done.set(this.lang.translate('releaseReport.results.restored', { restored: n(restored), filled: n(skipped_filled), unfit: n(skipped_not_convertible), missing: n(missing_records) }) + left);
      this.tell(answer.item);
    });
  }

  private decide(call: Observable<ReportItem>, result: string): void {
    this.run(call, item => {
      this.done.set(this.lang.translate(`releaseReport.results.${result}`));
      this.tell(item);
    });
  }

  private tell(item: ReportItem): void {
    const { values, values_hidden } = this.item();
    this.changed.emit({ ...this.item(), ...item, values, values_hidden });
  }

  private run<T>(call: Observable<T>, then: (answer: T) => void): void {
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    call.subscribe({
      next: answer => {
        this.busy.set(false);
        then(answer);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.failed.set(structureErrorText(this.lang, e));
        if (['version_conflict', 'report_item_decided'].includes(stableErrorCode(e) ?? '')) this.stale.emit();
      },
    });
  }
}
