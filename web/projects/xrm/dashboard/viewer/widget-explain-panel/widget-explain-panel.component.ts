import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { EntityNamePipe, ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { DashboardService, WidgetExplanation, WidgetInputs } from '@attome/xrm/dashboard/data';
import { AppliedFiltersComponent } from '../words/applied-filters.component';
import { DashboardWords, metricTone } from '../words/dashboard-words';
import { TypeWords } from '../words/type-words';

/**
 * How a number came about: what it shows, of which records, under which
 * conditions and for whom. A metric is counted once for everybody and says
 * what it is worked out from. Expressions, versions and clocks, which only a
 * builder asks for, stand folded away at the end.
 */
@Component({
  selector:   'xrm-widget-explain-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AppliedFiltersComponent, EntityNamePipe, MessageComponent, ModalComponent, NgTemplateOutlet, ShippedNamePipe, TranslatePipe,
  ],
  templateUrl: './widget-explain-panel.component.html',
  styles: `
    .panel { display: grid; gap: 1rem; }
    .panel > section { display: grid; gap: .5rem; }
    h3, p { margin: 0; }
    h3 { font-size: var(--text-section); }
    details > .facts { margin-block-start: .75rem; }
    .parts { display: grid; gap: .25rem; margin: 0; padding-inline-start: 1.125rem; }
  `,
})
export class WidgetExplainPanelComponent implements OnInit {
  private readonly api = inject(DashboardService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(DashboardWords);

  readonly dashboardId = input.required<string>();
  readonly widgetId    = input.required<string>();
  readonly widgetName  = input('');
  /** The filters and choices the number was counted with. */
  readonly inputs      = input<WidgetInputs>({});
  readonly closed      = output<void>();

  protected readonly fault = signal('');
  readonly answer = signal<WidgetExplanation | null>(null);

  protected readonly type = new TypeWords(() => this.answer()?.structured?.entity_logical_name);
  protected readonly waiting = computed(() => !this.answer() || this.type.schema() === undefined);
  protected readonly tone = metricTone;

  protected readonly measures = computed(() => (this.answer()?.structured?.measures ?? []).map(({ label, aggregation, field, paired_field }) =>
    label || this.words.measure(aggregation, this.type.label(field), this.type.label(paired_field))));
  protected readonly filters = computed(() =>
    (this.answer()?.filters ?? []).map(({ field, op, value, origin }) => ({ filter: { field, op, value }, origin })));
  /** What a builder looks for: the expressions as they ran, and the queries by name. */
  protected readonly expressions = computed(() => {
    const answer = this.answer();
    return [
      ...(answer?.structured?.measures ?? []).map(measure => measure.expression),
      ...(answer?.kpi?.metrics ?? []).map(metric => metric.formula ?? ''),
    ].filter(Boolean);
  });
  protected readonly queries = computed(() => {
    const answer = this.answer();
    return [answer?.query?.query_name ?? '', ...(answer?.kpi?.metrics ?? []).map(metric => metric.query_name ?? '')].filter(Boolean);
  });

  ngOnInit(): void { this.load(); }

  protected load(): void {
    this.fault.set('');
    this.api.widgetExplain(this.dashboardId(), this.widgetId(), this.inputs()).subscribe({
      next: answer => this.answer.set(answer),
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }
}
