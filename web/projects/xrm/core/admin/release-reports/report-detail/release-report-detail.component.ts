import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { LangService, LocalFormat, MomentPipe, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, PagerComponent, StatusComponent } from '@attome/base/ui';
import { REPORT_ITEM_KINDS, REPORT_ITEM_STATUSES, ReleaseReportService, type ReportItemKind, type ReportItemStatus, type ReportItemView } from '@attome/xrm/core/admin/data';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

import { ReportItemComponent } from '../report-item/report-item.component';
import { ReportWords, changesOf } from '../report-text';

const PAGE_SIZE = 25;

/**
 * One release (design §10): what it brought, and what it did that somebody
 * should know about, what waits for a decision first. Nothing here runs out or
 * holds anything up.
 */
@Component({
  selector: 'xrm-release-report-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, MomentPipe, PageHeaderComponent, PagerComponent, ReportItemComponent, StatusComponent, TranslatePipe, TypePickerComponent],
  template: `
    <section class="page-stack">
      <base-page-header crumbLink="/xrm/admin/release-reports" [crumb]="'releaseReport.title' | translate" [heading]="heading()" [lead]="'releaseReport.noDeadline' | translate" />
      @if (report.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (report.value(); as one) {
        <dl class="card facts" data-testid="report">
          <dt>{{ 'releaseReport.waiting' | translate }}</dt><dd>{{ 'releaseReport.openOf' | translate: { open: format.number(one.items_open), total: format.number(one.items_total) } }}</dd>
          <dt>{{ 'releaseReport.applied' | translate }}</dt><dd>{{ one.created_at | moment }}</dd>
          <dt>{{ 'releaseReport.by' | translate }}</dt><dd>{{ 'releaseReport.source.' + one.source | translate }}</dd>
          @if (parts().version; as version) { <dt>{{ 'releaseReport.version' | translate }}</dt><dd dir="ltr">{{ version }}</dd> }
          @if (parts().changes.length > 1) { <dt>{{ 'releaseReport.brought' | translate }}</dt><dd>{{ format.list(names()) }}</dd> }
          @if (one.backup_ref; as name) { <dt>{{ 'releaseReport.backup' | translate }}</dt><dd><code>{{ name }}</code>@if (one.backup_retain_until; as until) { <span class="row-note">{{ 'releaseReport.backupUntil' | translate: { day: format.day(until) } }}</span> }</dd> }
        </dl>
        @if (one.status === 'building') { <p class="notice" data-tone="info" role="status"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'releaseReport.notReady' | translate }}</p> }
      } @else { <base-message kind="loading" [rows]="3" /> }

      @if (report.value()?.items_total) {
        <div class="filter-bar">
          <select data-testid="status" [attr.aria-label]="'releaseReport.filters.status' | translate" [value]="status()" (change)="choose(status, $any($event.target).value)">
            <option value="">{{ 'releaseReport.filters.anyStatus' | translate }}</option>
            @for (one of statuses; track one) { <option [value]="one" [selected]="one === status()">{{ 'releaseReport.itemStatus.' + one | translate }}</option> }
          </select>
          <select data-testid="kind" [attr.aria-label]="'releaseReport.filters.kind' | translate" [value]="kind()" (change)="choose(kind, $any($event.target).value)">
            <option value="">{{ 'releaseReport.filters.anyKind' | translate }}</option>
            @for (one of kinds; track one) { <option [value]="one" [selected]="one === kind()">{{ 'releaseReport.kinds.' + one | translate }}</option> }
          </select>
          <xrm-type-picker class="search" [label]="'releaseReport.filters.type' | translate" [placeholder]="'releaseReport.filters.anyType' | translate" [value]="type() || null" (chosen)="choose(type, $event?.value ?? '')" />
        </div>
        @if (moved()) { <p class="notice" data-tone="info" role="status" data-testid="moved"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'releaseReport.reloaded' | translate }}</p> }
        @if (items.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
        @else if (items.value()) {
          @for (one of shown(); track one.id) { <attome-report-item [item]="one" (changed)="replace($event)" (stale)="moved.set(true); reload()" /> }
          @empty { <base-message kind="empty" icon="las la-check-circle" [heading]="(status() === 'open' && !kind() && !type() ? 'releaseReport.allDecided' : 'releaseReport.noItems') | translate" /> }
          <base-pager [page]="page()" [pageSize]="pageSize" [total]="items.value()?.total ?? 0" (pageChange)="page.set($event)" />
        } @else { <base-message kind="loading" [rows]="4" /> }
      }
    </section>
  `,
})
export class ReleaseReportDetailComponent {
  private readonly service = inject(ReleaseReportService);
  private readonly lang = inject(LangService);
  private readonly words = inject(ReportWords);
  protected readonly format = inject(LocalFormat);

  readonly id = input.required<string>();
  protected readonly pageSize = PAGE_SIZE;
  protected readonly kinds = REPORT_ITEM_KINDS;
  protected readonly statuses = REPORT_ITEM_STATUSES;

  private readonly turn = signal(0);
  protected readonly report = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.getReport(id));
  protected readonly parts = computed(() => changesOf(this.report.value()?.release ?? ''));
  protected readonly names = computed(() => this.parts().changes.map(change => change.name));
  protected readonly heading = computed(() => {
    const report = this.report.value();
    return report ? this.words.release(report.release) : this.lang.translate('releaseReport.one');
  });

  /** What waits for a decision comes first: that is what one came for. */
  protected readonly status = signal<ReportItemStatus | ''>('open');
  protected readonly kind = signal<ReportItemKind | ''>('');
  protected readonly type = signal('');
  protected readonly page = signal(1);
  protected readonly items = answerTo(
    () => ({ id: this.id(), status: this.status() || undefined, kind: this.kind() || undefined, entity: this.type() || undefined, page: this.page(), turn: this.turn() }),
    ({ id, page, status, kind, entity }) => this.service.listItems(id, { status, kind, entity }, page, PAGE_SIZE));
  /** What was decided on this page stays on it, with its new state. */
  private readonly decided = signal<ReadonlyMap<string, ReportItemView>>(new Map());
  protected readonly shown = computed(() => (this.items.value()?.items ?? []).map(item => this.decided().get(item.id) ?? item));
  protected readonly moved = signal(false);

  constructor() {
    // The same page is used again when a notification opens another report.
    effect(() => {
      this.id();
      untracked(() => { this.page.set(1); this.moved.set(false); this.decided.set(new Map()); });
    });
  }

  protected choose<T>(what: { set(value: T): void }, value: T): void {
    what.set(value);
    this.page.set(1);
    this.moved.set(false);
  }

  protected replace(item: ReportItemView): void {
    this.decided.update(all => new Map(all).set(item.id, item));
  }

  protected reload(): void {
    this.decided.set(new Map());
    this.turn.update(turn => turn + 1);
  }
}
