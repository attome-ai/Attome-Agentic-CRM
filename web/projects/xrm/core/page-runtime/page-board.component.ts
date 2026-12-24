import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, inject, input, untracked } from '@angular/core';
import { MessageComponent } from '@attome/base/ui';
import { ListQuery } from '@attome/xrm/core/entity/list';
import { CalendarViewComponent, KanbanBoardComponent, MapViewComponent, TimelineViewComponent } from '@attome/xrm/core/entity/views';
import { ViewKind, answerTo } from '@attome/xrm/core/query/data';

import { PageContext } from './page-context';
import { PageDataService } from './page-data.service';
import { PageNode, bindingFilters, textProp } from './page-model';
import { PageRowsComponent } from './page-rows.component';

/** The views that are drawn as something else than a list. */
const DRAWN: ReadonlySet<ViewKind> = new Set<ViewKind>(['kanban', 'map', 'timeline', 'calendar']);

/**
 * The records of a page as the board, the map or the time board their own
 * list has: the same drawing with the same rights, narrowed as the part says.
 * Records of a type nobody made such a view for are shown as a list.
 */
@Component({
  selector: 'xrm-page-board',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CalendarViewComponent, KanbanBoardComponent, MapViewComponent, MessageComponent, PageRowsComponent, TimelineViewComponent],
  providers: [ListQuery],
  template: `
    @if (plain()) {
      <xrm-page-rows [node]="node()" [bare]="bare()" />
    } @else {
      <section class="page-stack">
        @if (heading() && !bare()) { <h2 dir="auto">{{ heading() }}</h2> }
        @if (answer.error() || query.problem(); as text) {
          <div class="card"><base-message kind="error" [text]="text" data-node-error (retry)="ctx.again()" /></div>
        } @else if (!query.views()) {
          <div class="card"><base-message kind="loading" [rows]="5" /></div>
        } @else {
          @switch (query.kind()) {
            @case ('kanban') { <xrm-kanban-board [query]="query" /> }
            @case ('map') { <xrm-map-view [query]="query" /> }
            @case ('timeline') { <xrm-timeline-view [query]="query" /> }
            @case ('calendar') { <xrm-calendar-view [query]="query" /> }
          }
        }
      </section>
    }
  `,
  styles: `:host { display: contents; }`,
})
export class PageBoardComponent {
  protected readonly ctx = inject(PageContext);
  protected readonly query = inject(ListQuery);
  private readonly data = inject(PageDataService);

  readonly node = input.required<PageNode>();
  /** Its title stands above it already: on its tab. */
  readonly bare = input(false, { transform: booleanAttribute });

  protected readonly heading = computed(() => textProp(this.node().props, 'title', this.ctx.arabic()));
  private readonly recordId = computed(() => this.node().binding?.related_by ? this.ctx.recordId() : null);

  /** One row tells whose records a view shows, and how it is drawn. */
  protected readonly answer = answerTo(
    computed(() => {
      const { binding } = this.node();
      return binding ? { binding, recordId: this.recordId(), turn: this.ctx.turn() } : null;
    }, { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) }),
    ({ binding, recordId }) => this.data.rows(binding, recordId, { size: 1 }));

  protected readonly plain = computed(() => {
    const rows = this.answer.value();
    if (!rows) return false;
    if (!rows.entity) return true;
    // The records of a type: drawn this way once somebody made such a view of them.
    return rows.kind ? !DRAWN.has(rows.kind) : !!this.query.views() && !this.query.kinds().includes(this.node().type as ViewKind);
  });

  constructor() {
    effect(() => {
      const rows = this.answer.value();
      untracked(() => {
        const { binding } = this.node();
        if (!rows?.entity || !binding) return;
        this.query.fixed.set(bindingFilters(binding, this.recordId()));
        this.query.open(rows.entity, binding.view ?? null);
      });
    });
    effect(() => {
      const kind = this.node().type as ViewKind;
      if (!this.answer.value()?.kind && this.query.kinds().includes(kind)) untracked(() => this.query.showAs(kind));
    });
    effect(() => {
      const status = this.answer.problem()?.status;
      if (status !== 403 && status !== 404) return;
      untracked(() => { if (!this.ctx.designing()) this.ctx.refuse(this.node().id); });
    });
  }
}
