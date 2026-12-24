import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TranslatePipe } from '@attome/base';

import { DashboardDesign } from './dashboard-design';
import { type Look, type SortOrder, without } from './dashboard-doc';
import { isScale } from './widget-kinds';

const ORDERS: readonly SortOrder[] = ['value_desc', 'value_asc', 'key_asc', 'key_desc'];
/** How old numbers may be, in minutes. */
const AGES: readonly number[] = [1, 5, 15, 60, 360, 1440];
const MOST_GROUPS = 200;
const FEWEST_SMOOTHED = 2;
const MOST_SMOOTHED = 90;

/**
 * How a chart lays its groups out: in which order and how many, what is
 * worked out from them, a line for a target, and how fresh they have to be.
 */
@Component({
  selector: 'xrm-widget-look',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <details class="more" data-testid="widget-look" [open]="chosen()">
      <summary>{{ 'dashboardDesigner.look' | translate }}</summary>
      <div class="field-stack">
        @if (ordered()) {
          <label class="field"><span>{{ 'dashboardDesigner.order' | translate }}</span>
            <select data-look="sort" (change)="set({ sort: $any($event.target).value || undefined })">
              <option value="" [selected]="!look().sort">{{ 'dashboardDesigner.orders.usual' | translate }}</option>
              @for (order of orders; track order) { <option [value]="order" [selected]="order === look().sort">{{ 'dashboardDesigner.orders.' + order | translate }}</option> }
            </select>
          </label>
          @if (!split()) {
            <label class="field"><span>{{ 'dashboardDesigner.limit' | translate }}</span>
              <input type="number" min="1" [max]="mostGroups" data-look="limit" [value]="look().limit ?? ''" [placeholder]="'dashboardDesigner.all' | translate" (change)="setNumber('limit', $any($event.target), 1, mostGroups)" />
            </label>
            @if (look().limit) {
              <label class="checkbox-row"><input type="checkbox" data-look="other_bucket" [checked]="look().other_bucket === true" (change)="set({ other_bucket: $any($event.target).checked })" />{{ 'dashboardDesigner.others' | translate }}</label>
            }
          }
        }
        @if (scale()) {
          <label class="checkbox-row"><input type="checkbox" data-look="cumulative" [checked]="look().cumulative === true" (change)="set({ cumulative: $any($event.target).checked })" />{{ 'dashboardDesigner.runningTotal' | translate }}</label>
          <label class="field"><span>{{ 'dashboardDesigner.smooth' | translate }}</span>
            <input type="number" [min]="fewestSmoothed" [max]="mostSmoothed" data-look="moving_average_window" [value]="look().moving_average_window ?? ''" [placeholder]="'dashboardDesigner.off' | translate"
                   (change)="setNumber('moving_average_window', $any($event.target), fewestSmoothed, mostSmoothed)" />
            <span class="hint">{{ 'dashboardDesigner.smoothHint' | translate }}</span>
          </label>
        }
        @if (grouped()) {
          <label class="checkbox-row"><input type="checkbox" data-look="percent_of_total" [checked]="look().percent_of_total === true" (change)="set({ percent_of_total: $any($event.target).checked })" />{{ 'dashboardDesigner.share' | translate }}</label>
        }
        @if (design.kind()?.line) {
          <label class="field"><span>{{ 'dashboardDesigner.target' | translate }}</span>
            <input type="number" step="any" data-look="threshold" [value]="look().threshold ?? ''" [placeholder]="'dashboardDesigner.none' | translate" (change)="setNumber('threshold', $any($event.target))" />
          </label>
        }
        <label class="field"><span>{{ 'dashboardDesigner.fresh' | translate }}</span>
          <select data-look="fresh" (change)="setAge(+$any($event.target).value)">
            <option value="0" [selected]="!age()">{{ 'dashboardDesigner.onChange' | translate }}</option>
            @for (minutes of ages(); track minutes) { <option [value]="minutes" [selected]="minutes === age()">{{ 'dashboardDesigner.everyMinutes' | translate: { count: minutes, n: minutes } }}</option> }
          </select>
          <span class="hint">{{ 'dashboardDesigner.freshHint' | translate }}</span>
        </label>
      </div>
    </details>
  `,
  styles: `
    .more > summary { font-size: var(--text-label); }
    .field-stack { margin-block-start: .75rem; }
  `,
})
export class WidgetLookComponent {
  protected readonly design = inject(DashboardDesign);

  protected readonly orders = ORDERS;
  protected readonly mostGroups = MOST_GROUPS;
  protected readonly fewestSmoothed = FEWEST_SMOOTHED;
  protected readonly mostSmoothed = MOST_SMOOTHED;

  private readonly numbers = computed(() => this.design.widget()?.props.config.data ?? null);
  protected readonly look = computed<Look>(() => this.numbers()?.presentation ?? {});
  protected readonly grouped = computed(() => !!this.numbers()?.group);
  protected readonly scale = computed(() => isScale(this.numbers()?.group));
  protected readonly ordered = computed(() => this.grouped() && !this.scale());
  protected readonly split = computed(() => !!this.numbers()?.series);
  /** How old the numbers may be, in minutes; 0 when they follow every change. */
  protected readonly age = computed(() => { const cache = this.numbers()?.cache; return cache?.refresh === 'scheduled' ? Math.round(cache.max_age_seconds / 60) : 0; });
  protected readonly ages = computed(() => (!this.age() || AGES.includes(this.age()) ? AGES : [...AGES, this.age()].sort((a, b) => a - b)));
  /** Whether anything was chosen here, so that it shows. */
  protected readonly chosen = computed(() => Object.keys(this.look()).length > 0 || this.age() > 0);

  protected set(change: Partial<Look>): void {
    const numbers = this.numbers();
    if (numbers) this.design.setNumbers({ ...numbers, presentation: { ...numbers.presentation, ...change } });
  }

  protected setNumber(key: 'limit' | 'moving_average_window' | 'threshold', box: HTMLInputElement, least = -Infinity, most = Infinity): void {
    const typed = box.valueAsNumber;
    const value = Number.isNaN(typed) ? undefined : Math.min(most, Math.max(least, key === 'threshold' ? typed : Math.round(typed)));
    box.value = value === undefined ? '' : String(value);
    this.set({ [key]: value });
  }

  protected setAge(minutes: number): void {
    const numbers = this.numbers();
    if (numbers) this.design.setNumbers(minutes ? { ...numbers, cache: { refresh: 'scheduled', max_age_seconds: minutes * 60 } } : without(numbers, 'cache'));
  }
}
