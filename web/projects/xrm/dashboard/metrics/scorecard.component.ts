import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, concatMap, forkJoin, from, last, map, of } from 'rxjs';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { ChooseRecordsComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames, ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { MetricService, Scorecard, ScorecardItem } from '@attome/xrm/dashboard/data';
import { DashboardWords, metricTone } from '../viewer/words/dashboard-words';
import { METRIC, MetricValuesComponent } from './metric-values.component';
import { SCORECARD } from './scorecards.component';
import { TargetSpreadDialogComponent } from './target-spread-dialog.component';

const LINE = 'metric_scorecard_item';

/** What keeps a value from being the newest there could be, if anything. Pure. */
export function freshness({ freshness: { failed, is_stale } }: Pick<ScorecardItem, 'freshness'>): 'failed' | 'stale' | null {
  if (failed) return 'failed';
  return is_stale ? 'stale' : null;
}

/** How a metric is doing; nothing without a target to hold it against. Pure. */
export function standing({ status, target }: Pick<ScorecardItem, 'status' | 'target'>): string {
  if (!status || !metricTone(status)) return '';
  return status === 'failed' || status === 'no_data' || (target !== null && target !== undefined) ? status : '';
}

/**
 * One scorecard: each metric's newest value beside its target, how it is doing,
 * and what was written about it. A metric opens its past values; its target
 * can be divided among a field's choices from here.
 */
@Component({
  selector: 'xrm-scorecard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CellDirective, ChooseRecordsComponent, DataTableComponent, MessageComponent, MetricValuesComponent, PageHeaderComponent, RouterLink, RowActionsDirective,
    ShippedNamePipe, TargetSpreadDialogComponent, TranslatePipe,
  ],
  template: `
    <div class="page-stack">
      @if (fault(); as text) {
        <base-page-header [heading]="'metricViews.scorecard.title' | translate" [crumb]="'metricViews.scorecards.title' | translate" crumbLink="/xrm/metric/scorecard" />
        <base-message kind="error" [text]="text" (retry)="load()" />
      } @else if (card(); as shown) {
        <base-page-header [heading]="shown.name || ('metricViews.scorecard.title' | translate)" [lead]="shown.description"
                          [crumb]="'metricViews.scorecards.title' | translate" crumbLink="/xrm/metric/scorecard">
          @if (mayAdd()) {
            <button type="button" class="btn" data-testid="add-metrics" (click)="adding.set(true)">
              <i class="las la-plus" aria-hidden="true"></i>{{ 'metricViews.scorecard.add' | translate }}
            </button>
          }
          @if (mayEdit()) {
            <a class="btn" data-testid="edit-scorecard" [routerLink]="['/xrm/entity', entity, 'form']" [queryParams]="{ id: shown.id }">
              <i class="las la-pen" aria-hidden="true"></i>{{ 'xrmForm.edit' | translate }}
            </a>
          }
        </base-page-header>
        <base-data-table testId="scorecard" rowKey="metric_id" [label]="shown.name ?? ''" [columns]="columns()" [rows]="shown.items" [selected]="open()?.metric_id ?? null"
                         [emptyHeading]="'metricViews.scorecard.empty' | translate" [emptyText]="'metricViews.scorecard.emptyText' | translate">
          <ng-template [baseCell]="shown.items" column="name" let-item>
            <span class="cell-body">
              <button type="button" class="btn-link" [attr.data-metric]="item.key" (click)="open.set(item)">{{ item.name | shippedName }}</button>
              @if (freshness(item); as why) {
                <span class="badge" [attr.data-tone]="why === 'failed' ? 'danger' : 'warning'" [attr.data-testid]="'badge-' + why">{{ 'metricViews.scorecard.' + why | translate }}</span>
              }
            </span>
          </ng-template>
          @if (maySpread()) {
            <ng-template [baseRowActions]="shown.items" let-item>
              @if (item.period_start) {
                <button type="button" class="btn btn-sm" data-testid="spread" (click)="spreading.set(item)">{{ 'metricViews.scorecard.spread' | translate }}</button>
              }
            </ng-template>
          }
        </base-data-table>
      } @else { <base-message kind="loading" /> }
    </div>

    @if (open(); as item) {
      <xrm-metric-values [metricId]="item.metric_id" [name]="item.name" (closed)="open.set(null)" (changed)="load()" />
    }
    @if (spreading(); as item) {
      <xrm-target-spread-dialog [item]="item" (closed)="spreading.set(null); $event && load()" />
    }
    <xrm-choose-records [open]="adding()" [entity]="metric" [heading]="'metricViews.scorecard.add' | translate" [without]="shownIds()" [busy]="busy()"
                        [problem]="problem()" (chosen)="add($event)" (closed)="adding.set(false)" />
  `,
  styles: '.cell-body > .badge { align-self: start; }',
})
export class ScorecardComponent implements OnInit {
  private readonly metrics = inject(MetricService);
  private readonly entities = inject(EntityService);
  private readonly access = inject(AccessService);
  private readonly names = inject(EntityNames);
  private readonly words = inject(DashboardWords);
  private readonly lang = inject(LangService);
  private readonly destroyed = inject(DestroyRef);

  readonly id = input.required<string>();

  protected readonly entity = SCORECARD;
  protected readonly metric = METRIC;
  protected readonly freshness = freshness;
  readonly card = signal<Scorecard | null>(null);
  protected readonly fault = signal('');
  /** What was last written about each metric in the period shown. */
  private readonly comments = signal<ReadonlyMap<string, string>>(new Map());
  readonly open = signal<ScorecardItem | null>(null);
  readonly spreading = signal<ScorecardItem | null>(null);

  protected readonly adding = signal(false);
  protected readonly busy = signal(false);
  protected readonly problem = signal('');
  protected readonly mayAdd = signal(false);
  protected readonly mayEdit = signal(false);
  protected readonly maySpread = signal(false);
  protected readonly shownIds = computed(() => (this.card()?.items ?? []).map(item => item.metric_id));

  protected readonly columns = computed<DataColumn<ScorecardItem>[]>(() => {
    const say = (key: string) => this.lang.translate(key);
    const comments = this.comments();
    return [
      { key: 'name', label: say('metricViews.catalogue.metric'), value: item => this.names.shipped(item.name) },
      { key: 'actual', label: say('metricViews.scorecard.value'), kind: 'number', value: item => item.actual, written: item => this.words.metric(item.actual, item.unit), note: item => this.words.period(item) },
      { key: 'target', label: say('metricViews.scorecard.target'), kind: 'number', value: item => item.target, written: item => this.words.metric(item.target, item.unit) },
      { key: 'status', label: say('metricViews.scorecard.state'), kind: 'status', tone: item => metricTone(item.status) ?? 'neutral',
        value: item => (standing(item) ? say(`metricViews.status.${standing(item)}`) : '') },
      ...(comments.size ? [{ key: 'comment', label: say('metricViews.scorecard.comment'), sortable: false, value: (item: ScorecardItem) => comments.get(item.metric_id) }] : []),
      { key: 'computed_at', label: say('dashboard.explain.computed'), kind: 'ago', wideOnly: true, value: item => item.freshness.computed_at },
    ];
  });

  ngOnInit(): void {
    this.load();
    this.may(LINE, 'create', yes => this.mayAdd.set(yes));
    this.may(SCORECARD, 'update', yes => this.mayEdit.set(yes));
    this.access.ready().pipe(takeUntilDestroyed(this.destroyed)).subscribe(() => this.maySpread.set(this.access.hasPrivilege('attome_metric.set_target')));
  }

  private may(entity: string, action: string, then: (yes: boolean) => void): void {
    this.entities.getSchema(entity).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: schema => then(actionAllowed(schema.allowed_actions, action)), error: () => then(false),
    });
  }

  load(): void {
    this.fault.set('');
    this.metrics.scorecard(this.id()).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: card => {
        this.card.set(card);
        this.readComments(card.items);
      },
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }

  /** The newest comment on each value; a metric whose comments cannot be read has none. */
  private readComments(items: readonly ScorecardItem[]): void {
    const asked = items.flatMap(({ metric_id, period_start }) => period_start ? [this.metrics.comments(metric_id, period_start).pipe(
      map(page => [metric_id, page.items[0]?.body ?? ''] as const),
      catchError(() => of([metric_id, ''] as const)),
    )] : []);
    forkJoin(asked).pipe(takeUntilDestroyed(this.destroyed)).subscribe(found => this.comments.set(new Map(found.filter(([, text]) => text))));
  }

  /** Puts metrics on the scorecard, after the ones that are there. */
  protected add(ids: readonly string[]): void {
    const after = Math.max(0, ...(this.card()?.items ?? []).map(item => item.sort_order ?? 0));
    this.busy.set(true);
    this.problem.set('');
    from(ids.map((id, at) => ({ scorecard_ref: this.id(), metric_ref: id, sort_order: after + at + 1 }))).pipe(
      concatMap(line => this.entities.create(LINE, line)), last(null, null), takeUntilDestroyed(this.destroyed),
    ).subscribe({
      next: () => {
        this.busy.set(false);
        this.adding.set(false);
        this.load();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.problem.set(this.lang.errorText(e));
        this.load();
      },
    });
  }
}
