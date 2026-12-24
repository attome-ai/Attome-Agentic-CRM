import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { type ReleaseReport, ReleaseReportService, appName } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { ReportWords, changesOf } from '../report-text';

const PAGE_SIZE = 25;

/**
 * Every release that did something somebody should know about, the newest
 * first, and how much still waits for a decision (design §10). A release that
 * changed nothing of that kind is left out until it is asked for.
 */
@Component({
  selector: 'xrm-release-report-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'releaseReport.title' | translate" [lead]="'releaseReport.lead' | translate" />
      @if (summary.value(); as sum) {
        <p class="notice" role="status" data-testid="summary" [attr.data-tone]="sum.open_items ? 'warning' : 'good'"><i [class]="'las ' + (sum.open_items ? 'la-exclamation-triangle' : 'la-check-circle')" aria-hidden="true"></i><span>{{ 'releaseReport.openItems' | translate: { count: sum.open_items, n: format.number(sum.open_items) } }}@if (byKind(); as kinds) { {{ kinds }}}</span></p>
      }
      <base-data-table testId="reports" [columns]="columns()" [rows]="reports.value()?.items" [error]="reports.error()" [total]="reports.value()?.total ?? 0" [at]="page()" [pageSize]="pageSize" (turned)="page.set($event)"
                       [label]="'releaseReport.title' | translate" [emptyHeading]="'releaseReport.none' | translate" [emptyText]="(all() ? '' : 'releaseReport.noneText') | translate" (retry)="turn.set(turn() + 1)">
        <label tableFilter class="checkbox-row"><input type="checkbox" role="switch" data-testid="all" [checked]="all()" (change)="all.set($any($event.target).checked); page.set(1)" />{{ 'releaseReport.showAll' | translate }}</label>
      </base-data-table>
    </section>
  `,
})
export class ReleaseReportListComponent {
  private readonly service = inject(ReleaseReportService);
  private readonly lang = inject(LangService);
  private readonly words = inject(ReportWords);
  protected readonly format = inject(LocalFormat);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly turn = signal(0);
  protected readonly page = signal(1);
  protected readonly all = signal(false);
  protected readonly reports = answerTo(() => ({ page: this.page(), withItems: !this.all(), turn: this.turn() }), ({ page, withItems }) => this.service.listReports({ withItems }, page, PAGE_SIZE));
  protected readonly summary = answerTo(() => this.turn() + 1, () => this.service.summary());
  /** `Conflict 2, Field deleted 1`: what waits, by kind. */
  protected readonly byKind = computed(() => {
    const kinds = Object.entries(this.summary.value()?.by_kind ?? {}).filter(([, count]) => count > 0);
    return kinds.map(([kind, count]) => `${this.lang.translate(`releaseReport.kinds.${kind}`)}: ${this.format.number(count)}`).join(' · ');
  });

  protected readonly columns = computed<DataColumn<ReleaseReport>[]>(() => {
    const say = (key: string) => this.lang.translate(`releaseReport.${key}`);
    return [
      { key: 'release', label: say('release'), value: one => this.words.release(one.release), note: one => this.from(one.release), link: one => ['/xrm/admin/release-reports', one.id], sortable: false },
      { key: 'items_open', label: say('waiting'), kind: 'status', value: one => one.status === 'building' ? say('building') : one.items_open ? this.format.number(one.items_open) : one.items_total ? say('decidedAll') : say('nothing'),
        tone: one => one.status === 'building' ? 'info' : one.items_open ? 'warning' : one.items_total ? 'good' : 'neutral', sortable: false },
      { key: 'source', label: say('by'), value: one => say(`source.${one.source}`), sortable: false, wideOnly: true },
      { key: 'created_at', label: say('applied'), kind: 'moment', sortable: false },
    ];
  });

  /** `Fulfilment · 0.1.2`: the app a release came from and the version of Attome. */
  private from(release: string): string {
    const { version, changes } = changesOf(release);
    const scopes = [...new Set(changes.map(change => change.scope).filter(Boolean))].map(scope => appName(scope, this.lang));
    return [scopes.length ? this.format.list(scopes) : '', version].filter(Boolean).join(' · ');
  }
}
