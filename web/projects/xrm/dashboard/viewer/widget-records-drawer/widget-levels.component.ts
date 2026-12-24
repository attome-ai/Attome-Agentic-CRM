import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { BucketKey, DashboardService, WidgetDrillDownResponse, WidgetInputs } from '@attome/xrm/dashboard/data';
import { DashboardWords } from '../words/dashboard-words';
import type { TypeWords } from '../words/type-words';
import type { DrillLevel } from '../dashboard-widget-view/widget-config';

/** One group taken apart by the next field, and each of its parts again, as far as the widget's levels go. */
@Component({
  selector: 'xrm-widget-levels',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  template: `
    @if (crumbs().length > 1) {
      <nav [attr.aria-label]="'dashboard.records.breadcrumb' | translate">
        @for (crumb of crumbs(); track $index; let last = $last) {
          @if (last) { <span aria-current="true">{{ crumb }}</span> }
          @else {
            <button type="button" class="btn-link" (click)="open(path().slice(0, $index + 1))">{{ crumb }}</button>
            <i class="las la-angle-right flip-rtl" aria-hidden="true"></i>
          }
        }
      </nav>
    }
    @if (fault(); as text) {
      <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p>
    }
    @if (level(); as shown) {
      <div class="table-wrap" data-testid="drill-level">
        <table>
          <thead><tr><th scope="col">{{ type().label(shown.attribute) }}</th><th scope="col" class="num">{{ measure() || ('dashboard.chart.value' | translate) }}</th></tr></thead>
          <tbody>
            @for (row of rows(); track $index) {
              <tr>
                <td dir="auto">
                  @if (deeper() && row.opens) { <button type="button" class="btn-link" (click)="open([...path(), row.key])">{{ row.label }}</button> }
                  @else { {{ row.label }} }
                </td>
                <td class="num">{{ row.value }}</td>
              </tr>
            } @empty { <tr><td colspan="2" class="muted">{{ 'dashboard.viewer.noRowsReturned' | translate }}</td></tr> }
          </tbody>
        </table>
      </div>
    } @else if (!fault()) { <base-message kind="loading" /> }
  `,
  styles: `
    :host { display: grid; gap: .75rem; }
    nav { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem; }
    .notice { margin: 0; }
  `,
})
export class WidgetLevelsComponent implements OnInit {
  private readonly api = inject(DashboardService);
  private readonly lang = inject(LangService);
  private readonly words = inject(DashboardWords);

  readonly dashboardId = input.required<string>();
  readonly widgetId = input.required<string>();
  readonly inputs = input.required<WidgetInputs>();
  readonly type = input.required<TypeWords>();
  readonly levels = input.required<readonly DrillLevel[]>();
  /** The group that was clicked, and its name. */
  readonly group = input.required<BucketKey>();
  readonly groupName = input('');
  readonly measure = input('');
  readonly currency = input<string | null>(null);

  /** The groups opened so far; the first is the one that was clicked. */
  readonly path = signal<readonly BucketKey[]>([]);
  readonly level = signal<WidgetDrillDownResponse | null>(null);
  protected readonly fault = signal('');
  protected readonly deeper = computed(() => this.path().length < this.levels().length - 1);

  protected readonly crumbs = computed(() => [
    this.groupName(),
    ...(this.level()?.breadcrumb ?? []).slice(1).map(({ attribute, key }, at) => this.nameOf(key, null, attribute, this.levels().at(at + 1)?.grain)),
  ]);
  protected readonly rows = computed(() => {
    const shown = this.level();
    return (shown?.buckets ?? []).map(({ key, label, value }) => ({
      key,
      label: this.nameOf(key, label, shown?.attribute, shown?.grain),
      value: this.words.amount(value, this.currency()),
      opens: key.kind !== 'other' && key.kind !== 'total',
    }));
  });

  ngOnInit(): void { this.open([this.group()]); }

  open(path: readonly BucketKey[]): void {
    this.fault.set('');
    this.api.drillDown(this.dashboardId(), this.widgetId(), { ...this.inputs(), path: [...path] }).subscribe({
      next: level => { this.path.set(path); this.level.set(level); },
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }

  private nameOf(key: BucketKey, told: string | null | undefined, attribute: string | undefined, stretch: DrillLevel['grain']): string {
    return this.words.group(key, told, { field: this.type().shape(attribute), stretch, timeZone: this.level()?.timezone }).label;
  }
}
