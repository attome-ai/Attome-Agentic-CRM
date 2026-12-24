import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ConditionsComponent } from '@attome/xrm/core/entity/list';
import { type ListCondition, asSet, conditionFields, isComplete, savedFiltersOf, viewConditions } from '@attome/xrm/core/entity/shared';
import type { QueryFilter } from '@attome/xrm/core/query/data';

import { DashboardDesign } from './dashboard-design';
import { type Binding, type BindingOp, type BoardWidget, type Numbers, without } from './dashboard-doc';
import { type Narrower, WHOEVER_LOOKS, type WidgetField, tellsOne, throughFields, usualOp } from './fields';

/** How a number can narrow a field. */
const NUMBER_OPS: readonly BindingOp[] = ['eq', 'gte', 'lte'];

/** One thing that can narrow the widget, with the fields it can do it through. */
interface Row extends Narrower { through: readonly WidgetField[]; now: Binding | null }

/**
 * Which records a widget counts or lists: those that meet its own
 * conditions, and of these the ones a filter of the page, a click on another
 * chart or the person who looks leaves.
 */
@Component({
  selector: 'xrm-widget-narrowing',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConditionsComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (numbers()) {
      <details class="more" data-testid="widget-where" [open]="conditions().length > 0">
        <summary>{{ 'dashboardDesigner.where' | translate }}</summary>
        @if (narrowable(); as fields) { <xrm-conditions [fields]="fields" [known]="known()" [conditions]="conditions()" (conditionsChange)="narrow($event)" /> }
      </details>
    }
    @if (rows().length) {
      <details class="more" data-testid="widget-follows" [open]="followed()">
        <summary>{{ 'dashboardDesigner.follows' | translate }}</summary>
        @for (row of rows(); track row.source + row.name) {
          <div class="row" [attr.data-narrower]="row.name">
            <label class="field"><span dir="auto">{{ row.label }}</span>
              <select data-through (change)="through(row, $any($event.target).value)">
                <option value="" [selected]="!row.now">{{ (row.source === 'builtin' ? 'dashboardDesigner.everybodys' : 'dashboardDesigner.notNarrowed') | translate }}</option>
                @for (field of row.through; track field.name) {
                  <option [value]="field.name" [selected]="field.name === row.now?.field">{{ field.label || ('dashboardDesigner.itself' | translate) }}</option>
                }
              </select>
            </label>
            @if (row.now && row.holds === 'number') {
              <select data-op [attr.aria-label]="'dashboardDesigner.compares' | translate" (change)="through(row, row.now.field, $any($event.target).value)">
                @for (op of numberOps; track op) { <option [value]="op" [selected]="op === row.now.op">{{ 'dashboardDesigner.op.' + op | translate }}</option> }
              </select>
            }
          </div>
        }
      </details>
    }
  `,
  styles: `
    :host:empty { display: none; }
    .more { display: grid; gap: .75rem; }
    .more > summary { font-size: var(--text-label); }
    .row { display: grid; gap: .5rem; margin-block-start: .75rem; }
  `,
})
export class WidgetNarrowingComponent {
  private readonly design = inject(DashboardDesign);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly numberOps = NUMBER_OPS;
  protected readonly numbers = computed(() => { const data = this.design.widget()?.props.config.data; return data?.source ? data : null; });

  // ── Its own conditions ───────────────────────────────────────

  protected readonly known = computed(() => this.design.schema()?.fields ?? []);
  protected readonly narrowable = computed(() => (this.design.schema() ? conditionFields(this.known(), null, this.lang.intlLocale()) : null));
  private readonly stored = computed(() => JSON.stringify(this.numbers()?.filters ?? []));
  /** The conditions as somebody sets them; one that is not finished stays here until it is. */
  protected readonly conditions = linkedSignal<{ id: string | undefined; where: string; fields: unknown }, readonly ListCondition[]>({
    source: () => ({ id: this.design.widget()?.id, where: this.stored(), fields: this.design.schema() }),
    computation: (now, before) => {
      if (before && before.source.id === now.id && before.source.fields === now.fields && JSON.stringify(this.filtersOf(before.value)) === now.where) return before.value;
      return viewConditions({ filters: this.numbers()?.filters }).map(each => asSet(each, this.known().find(field => field.name === each.field)));
    },
  });

  private filtersOf(conditions: readonly ListCondition[]): QueryFilter[] {
    const clock = { today: this.format.today(), startOf: (day: string) => this.format.at(day).toISOString() };
    return conditions.filter(isComplete).flatMap(each => savedFiltersOf(each, this.known().find(field => field.name === each.field), clock)) as QueryFilter[];
  }

  protected narrow(conditions: readonly ListCondition[]): void {
    this.conditions.set(conditions);
    const [numbers, filters] = [this.numbers(), this.filtersOf(conditions)];
    if (numbers && JSON.stringify(filters) !== this.stored()) this.design.setNumbers(filters.length ? { ...numbers, filters } : without(numbers, 'filters'), true);
  }

  // ── What narrows it from outside ─────────────────────────────

  private readonly narrowers = computed<Narrower[]>(() => {
    const [page, me] = [this.design.page(), this.design.widget()];
    if (!page || !me) return [];
    const tells = ({ id, props }: BoardWidget): boolean => id !== me.id && tellsOne(props.config.data) && props.config.aggregate_only !== true;
    return [
      ...this.design.filters().map((one): Narrower => ({ source: 'parameter', name: one.id, label: this.design.filterName(one), holds: one.kind, of: one.of || null })),
      ...this.design.inOrder(page).filter(tells).map((one): Narrower => ({
        source: 'variable', name: one.id, label: this.lang.translate('dashboardDesigner.clickOn', { name: this.design.nameOf(one) }), holds: 'click', of: null, teller: one.props.config.data,
      })),
      { source: 'builtin', name: WHOEVER_LOOKS, label: this.lang.translate('dashboardDesigner.whose'), holds: 'person', of: null },
    ];
  });

  protected readonly rows = computed<Row[]>(() => {
    const [widget, entity, fields] = [this.design.widget(), this.design.entity(), this.design.fields()];
    if (!widget || !entity || !fields.length) return [];
    return this.narrowers().map((one): Row => {
      const now = widget.props.bindings.find(({ source, name }) => source === one.source && name === one.name) ?? null;
      // Another chart of the same records is followed through the very field it is grouped by.
      const through = one.teller?.source === entity ? fields.filter(({ name }) => name === one.teller?.group?.field) : throughFields(one, entity, fields, one.teller ? this.clicked(one.teller) : null);
      // A field it was tied to by hand stays a choice, even if nobody would offer it here.
      const tied = now && !through.some(({ name }) => name === now.field)
        ? [fields.find(({ name }) => name === now.field) ?? { name: now.field, label: this.design.labelOf(now.field), is: 'other', of: null, several: false } satisfies WidgetField] : [];
      return { ...one, now, through: [...through, ...tied] };
    }).filter(({ through }) => through.length > 0);
  });
  protected readonly followed = computed(() => this.rows().some(({ now }) => !!now));

  /** The field whose groups are clicked in another chart. */
  private clicked({ source, group }: Numbers): WidgetField | null { return this.design.fieldsIn(source).find(({ name }) => name === group?.field) ?? null; }

  protected through(row: Row, field: string, op?: BindingOp): void {
    const widget = this.design.widget();
    if (widget) this.design.narrow(widget, row, field ? { field, op: op ?? (row.now?.op && row.holds === 'number' ? row.now.op : usualOp(row.holds)) } : null);
  }
}
