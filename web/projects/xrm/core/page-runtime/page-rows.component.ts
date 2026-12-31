import {
  ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, linkedSignal, untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent, PagerComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { listRecord, richTextToPlainText } from '@attome/xrm/core/entity/data';
import { CellText, ListCellComponent, ListColumn, listColumns } from '@attome/xrm/core/entity/list';
import { answerTo } from '@attome/xrm/core/query/data';
import { DashboardChartComponent, TimeNames, chartColor } from '@attome/xrm/dashboard/chart';

import { PageContext } from './page-context';
import { PAGE_ROWS, PageDataService, listAddress } from './page-data.service';
import { OUTCOME_ICONS, PageEvents } from './page-events';
import { PageNode, staysInside, textProp } from './page-model';
import { LIST_ROWS, chartOf, shownColumns, storyDate, storyOf } from './page-parts';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * A part of a page that shows records: as a list, as one figure, as a chart
 * or as what happened in order. It reads them under the person's own rights,
 * names every column and value as a list does, and leaves itself out when the
 * server does not give them to this person. Anything else that goes wrong is
 * said in its own place, and the rest of the page stands.
 */
@Component({
  selector: 'xrm-page-rows',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, DashboardChartComponent, ListCellComponent, MessageComponent, PagerComponent, RouterLink, TranslatePipe],
  providers: [PageEvents],
  template: `
    @if (node().type === 'metric') {
      <div class="figure">
        <span class="figure-name" dir="auto">{{ heading() }}</span>
        @if (answer.error(); as text) {
          <span class="figure-note" role="alert" data-node-error>{{ text }}
            <button type="button" class="btn-text" (click)="ctx.again()">{{ 'ui.tryAgain' | translate }}</button></span>
        } @else if (!rows()) {
          <span class="skeleton" role="status" [attr.aria-label]="'ui.loading' | translate"></span>
        } @else if (all(); as address) {
          <a class="figure-value cell-link" data-metric [attr.aria-label]="heading() + ': ' + figure()" [routerLink]="$any(address | address)">{{ figure() }}</a>
        } @else {
          <span class="figure-value" data-metric>{{ figure() }}</span>
        }
      </div>
    } @else {
      <section class="card">
        @if ((heading() && !bare()) || more()) {
          <div class="section-header">
            @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> } @else { <span></span> }
            @if (more(); as address) {
              <a class="btn btn-sm" data-all [routerLink]="$any(address | address)">{{ 'pageRuntime.all' | translate: { n: format.number(rows()?.total) } }}</a>
            }
          </div>
        }
        @if (events.outcome(); as came) {
          <p class="notice" [attr.data-tone]="came.tone" [attr.role]="came.tone === 'danger' ? 'alert' : 'status'"><i [class]="outcomeIcon[came.tone]" aria-hidden="true"></i>{{ came.text }}</p>
        }
        @if (answer.error(); as text) {
          <base-message kind="error" [text]="text" data-node-error (retry)="ctx.again()" />
        } @else if (!rows()) {
          <base-message kind="loading" [rows]="4" />
        } @else if (!records().length) {
          <p class="muted" data-empty>{{ 'pageRuntime.empty' | translate }}</p>
        } @else if (chart(); as drawn) {
          <attome-dashboard-chart class="chart" [kind]="drawn.kind" [title]="heading()" [categories]="drawn.categories" [series]="drawn.series" [unit]="drawn.percent ? 'percent' : null" />
        } @else if (node().type === 'timeline') {
          <ol class="timeline">
            @for (entry of story(); track entry.record.id) {
              <li>
                <div class="what">
                  @if (entry.title; as column) { <strong><xrm-list-cell [entity]="entity()" [record]="entry.record" [column]="column" [opens]="opens()" /></strong> }
                  @if (entry.state; as column) { <xrm-list-cell [entity]="entity()" [record]="entry.record" [column]="column" [opens]="false" /> }
                </div>
                @if (entry.text) { <p dir="auto">{{ entry.text }}</p> }
                <div class="row-note what">
                  <span>{{ entry.when }}</span>
                  @if (entry.who; as column) { <xrm-list-cell [entity]="entity()" [record]="entry.record" [column]="column" [opens]="false" /> }
                </div>
              </li>
            }
          </ol>
        } @else {
          <div class="card-table">
            <table class="cards-on-phone" [attr.aria-label]="heading() || null">
              <thead>
                <tr>
                  @for (column of columns(); track column.name) { <th scope="col" [class.num]="column.figure">{{ column.label }}</th> }
                  @if (starts()) { <th scope="col"><span class="visually-hidden">{{ 'ui.actions' | translate }}</span></th> }
                </tr>
              </thead>
              <tbody>
                @for (record of records(); track $index) {
                  <tr>
                    @for (column of columns(); track column.name; let first = $first) {
                      <td [class.num]="column.figure" [attr.data-label]="column.label">
                        <xrm-list-cell [entity]="entity()" [record]="record" [column]="column" [opens]="first && opens()" />
                      </td>
                    }
                    @if (starts()) {
                      <td class="actions">
                        <button type="button" class="btn btn-sm" data-start [disabled]="events.busy()" (click)="events.fire(node(), 'select', record.id, rows()?.entity)">
                          {{ action() || ('pageRuntime.run' | translate) }}
                        </button>
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (paged()) {
            <base-pager [page]="page()" [pageSize]="given()" [total]="rows()?.total ?? 0" (pageChange)="page.set($event)" />
          }
        }
      </section>
    }
  `,
  styles: `
    :host { display: contents; }
    .figure { max-inline-size: 24rem; }
    :host-context(.figures) .figure { max-inline-size: none; }
    .card { min-inline-size: 0; }
    .chart { display: block; block-size: 18rem; }
    .what { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; }
    .timeline p { margin: 0; white-space: pre-line; }
    base-pager { display: block; margin: 0 -1rem -1rem; }
  `,
})
export class PageRowsComponent {
  protected readonly ctx = inject(PageContext);
  protected readonly events = inject(PageEvents);
  protected readonly outcomeIcon = OUTCOME_ICONS;
  protected readonly format = inject(LocalFormat);
  private readonly data = inject(PageDataService);
  private readonly words = inject(CellText);
  private readonly times = inject(TimeNames);
  private readonly lang = inject(LangService);

  readonly node = input.required<PageNode>();
  /** Its title stands above it already: on its tab. */
  readonly bare = input(false, { transform: booleanAttribute });

  protected readonly page = linkedSignal({ source: this.node, computation: () => 1 });
  /** The date the records are asked for by, once a first answer showed there are more than fit. */
  private readonly latest = linkedSignal<PageNode, string | null>({ source: this.node, computation: () => null });

  protected readonly size = computed(() => {
    const { type, props } = this.node();
    if (type === 'metric') return 1;
    if (type === 'chart') return PAGE_ROWS;
    return Math.min(Math.max(Math.trunc(Number(props?.rows)) || LIST_ROWS, 1), PAGE_ROWS);
  });

  protected readonly answer = answerTo(computed(() => {
    const { binding } = this.node();
    const recordId = binding?.related_by ? this.ctx.recordId() : null;
    return binding ? { binding, recordId, page: this.page(), size: this.size(), latest: this.latest(), turn: this.ctx.turn() } : null;
  }, { equal: same }), asked => this.data.rows(asked.binding, asked.recordId, asked));
  protected readonly rows = this.answer.value;

  protected readonly heading = computed(() => textProp(this.node().props, 'title', this.ctx.arabic()));
  protected readonly action = computed(() => textProp(this.node().props, 'label', this.ctx.arabic()));
  protected readonly entity = computed(() => this.rows()?.entity ?? '');
  private readonly schema = computed(() => this.ctx.types().get(this.entity()) ?? null);
  protected readonly records = computed<EntityRecord[]>(() => (this.rows()?.records ?? []).map(listRecord));
  private readonly offered = computed<readonly ListColumn[]>(() => listColumns(this.rows()?.columns ?? [], this.schema(), this.lang));

  /** Where a row leads by its event; a part without one opens the record itself, in the app. */
  private readonly route = computed(() => {
    const event = (this.node().events ?? []).find(each => each.on === 'select' && each.do === 'navigate');
    return event && staysInside(event.target) ? this.data.route(event.target) : null;
  });
  protected readonly opens = computed(() => !this.route() && this.data.inApp && !!this.entity());
  /** A row starts a flow or runs an action. */
  protected readonly starts = computed(() => (this.node().events ?? []).some(each => each.on === 'select' && each.do !== 'navigate'));

  protected readonly columns = computed(() => this.leading(shownColumns(this.offered(), this.node())));

  /** The same records on the list of their type. */
  protected readonly all = computed(() => this.data.inApp ? listAddress(this.node().binding, this.rows()) : null);
  /** The rows of one page: as many as asked for, unless the server gives fewer at once. */
  protected readonly given = computed(() => this.rows()?.size ?? this.size());
  protected readonly paged = computed(() => (this.rows()?.total ?? 0) > this.given());
  protected readonly more = computed(() => this.node().type !== 'chart' && this.paged() ? this.all() : null);

  /** One number: how many records there are, or what a query worked out. */
  protected readonly figure = computed(() => {
    const rows = this.rows();
    if (!this.node().binding?.query) return this.format.number(rows?.total ?? rows?.records.length ?? 0);
    const [chosen] = this.node().props?.fields ?? [];
    const figures = this.offered().filter(column => column.figure && column.name !== 'id');
    const column = figures.find(each => each.name === chosen) ?? figures.at(0);
    const record = this.records().at(0);
    return (column && record && this.words.of(record, column)) || '—';
  });

  protected readonly chart = computed(() => this.node().type !== 'chart' ? null : chartOf(this.records(), this.offered(), this.node(), {
    text: (record, column) => this.words.of(record, column),
    time: value => this.times.read(value),
    color: chartColor,
  }));

  private readonly date = computed(() => storyDate(this.offered(), this.node()));
  protected readonly story = computed(() => {
    const { title, state, who, text } = storyOf(this.offered(), this.schema());
    const [linked] = title ? this.leading([title]) : [null];
    const date = this.date();
    const dated = this.offered().find(column => column.name === date);
    const said = (record: EntityRecord, column: ListColumn | null) => column && this.words.of(record, column) ? column : null;
    const at = (record: EntityRecord) => String(record.data[date] ?? record.created_at);
    return [...this.records()].sort((a, b) => at(b).localeCompare(at(a))).map(record => ({
      record,
      title: said(record, linked),
      state: said(record, state),
      who: said(record, who),
      text: text ? richTextToPlainText(String(record.data[text] ?? '')) : '',
      when: (dated && this.words.of(record, dated)) || this.format.moment(record.created_at),
    }));
  });

  constructor() {
    effect(() => {
      const entity = this.node().binding?.entity ?? this.rows()?.entity;
      untracked(() => this.ctx.learn(entity));
    });
    effect(() => {
      const status = this.answer.problem()?.status;
      if (status !== 403 && status !== 404) return;
      untracked(() => { if (!this.ctx.designing()) this.ctx.refuse(this.node().id); });
    });
    // The last row of the last page is gone.
    effect(() => {
      const rows = this.rows();
      const last = Math.max(1, Math.ceil((rows?.total ?? 0) / this.given()));
      if (rows && !rows.records.length && this.page() > last) untracked(() => this.page.set(last));
    });
    // What happened last comes first, also when there is more of it than fits.
    effect(() => {
      const date = this.date();
      if (this.node().type === 'timeline' && this.paged() && this.offered().some(column => column.name === date && column.sortable)) {
        untracked(() => this.latest.set(date));
      }
    });
  }

  /** The first column takes the row's address. */
  private leading(columns: ListColumn[]): ListColumn[] {
    const route = this.route();
    return route ? columns.map((column, at) => at ? column : { ...column, route }) : columns;
  }
}
