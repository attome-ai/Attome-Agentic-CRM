import { ChangeDetectionStrategy, Component, computed, effect, inject, linkedSignal, untracked } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { isTechnical, listColumns } from '@attome/xrm/core/entity/list';
import type { QueryExecResponse } from '@attome/xrm/core/query/data';

import { DashboardDesign } from './dashboard-design';

/** The columns a plan and a grid of groups are drawn from, by their stored names. */
const COLUMNS: Readonly<Record<string, readonly { key: string; must: boolean }[]>> = {
  timeline: [{ key: 'label_field', must: true }, { key: 'start_field', must: true }, { key: 'end_field', must: false }],
  cohort: [{ key: 'cohort_key_field', must: true }, { key: 'period_field', must: true }, { key: 'value_field', must: true }],
};

/**
 * What a list shows: one of a record type's lists, or a query. A plan and a
 * grid of groups also ask which of its columns say what.
 */
@Component({
  selector: 'xrm-widget-rows',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (design.sources.queryOptions()?.length || from() === 'query') {
      <label class="field"><span>{{ 'dashboardDesigner.rowsFrom' | translate }}</span>
        <select data-testid="widget-from" (change)="from.set($any($event.target).value)">
          <option value="view" [selected]="from() === 'view'">{{ 'dashboardDesigner.aList' | translate }}</option>
          <option value="query" [selected]="from() === 'query'">{{ 'dashboardDesigner.aQuery' | translate }}</option>
        </select>
      </label>
    }
    <!-- A fresh box for every other choice. -->
    @if (from() === 'view') {
      @for (chosen of [entity()]; track chosen) {
        <div class="field"><label for="widget-type">{{ 'dashboardDesigner.recordsOf' | translate }}</label>
          <base-combo required inputId="widget-type" testId="widget-type" [options]="design.sources.typeOptions() ?? []" [loading]="design.sources.types.waiting()" [failed]="design.sources.types.error()" (retry)="design.sources.types.need()"
                      [value]="chosen || null" [text]="chosen && design.sources.typeLabel(chosen)" (chosen)="$event && entity.set($event.value)" />
        </div>
      }
      @if (entity(); as type) {
        <label class="field"><span>{{ 'dashboardDesigner.whichList' | translate }}</span>
          <select required data-testid="widget-list" (change)="show('view', $any($event.target).value)">
            <option value="" disabled [selected]="!view()">{{ 'dashboardDesigner.choose' | translate }}</option>
            @for (list of lists(); track list.value) { <option [value]="list.value" [selected]="list.value === view()">{{ list.label }}</option> }
          </select>
          @if (design.sources.listError(type); as words) {
            <span class="field-error" role="alert">{{ words }} <button type="button" class="btn-link" (click)="design.sources.needLists(type)">{{ 'ui.tryAgain' | translate }}</button></span>
          }
        </label>
      }
    } @else {
      @for (chosen of [query()]; track chosen) {
        <div class="field"><label for="widget-query">{{ 'dashboardDesigner.whichQuery' | translate }}</label>
          <base-combo required inputId="widget-query" testId="widget-query" [options]="design.sources.queryOptions() ?? []" [loading]="design.sources.queries.waiting()" [failed]="design.sources.queries.error()" (retry)="design.sources.queries.need()"
                      [value]="chosen || null" [text]="design.sources.rowsName(chosen)" (chosen)="$event && show('query', $event.value)" /></div>
      }
    }
    @for (one of asked(); track one.key) {
      <label class="field"><span>{{ 'dashboardDesigner.columns.' + one.key | translate }}</span>
        <select [required]="one.must" [attr.data-column]="one.key" (change)="design.setConfig(columnOf(one.key, $any($event.target).value))">
          <option value="" [disabled]="one.must" [selected]="!told(one.key)">{{ (one.must ? 'dashboardDesigner.choose' : 'dashboardDesigner.none') | translate }}</option>
          @for (column of columns(); track column.value) { <option [value]="column.value" [selected]="column.value === told(one.key)">{{ column.label }}</option> }
        </select>
      </label>
    }
  `,
})
export class WidgetRowsComponent {
  protected readonly design = inject(DashboardDesign);
  private readonly lang = inject(LangService);

  private readonly props = computed(() => this.design.widget()?.props ?? null);
  protected readonly view = computed(() => this.props()?.view ?? '');
  protected readonly query = computed(() => this.props()?.query ?? '');
  private readonly key = computed(() => `${this.design.widget()?.id} ${this.view()} ${this.query()}`);
  /** Where the rows come from: what is stored, until somebody wants the other. */
  protected readonly from = linkedSignal<string, 'view' | 'query'>({ source: () => this.key(), computation: () => (this.query() ? 'query' : 'view') });
  /** The record type whose lists are offered; of a stored list the server says it. */
  protected readonly entity = linkedSignal<string, string>({
    source: () => `${this.key()} ${this.design.entity() ?? ''}`,
    computation: (_, before) => (this.view() ? this.design.entity() : null) || before?.value || '',
  });
  protected readonly lists = computed(() => {
    const lists = this.design.sources.listOptions(this.entity()) ?? [];
    // One that is stored but not offered still says what it is.
    return !this.view() || !lists.length || lists.some(({ value }) => value === this.view()) ? lists : [...lists, { value: this.view(), label: this.design.say('anotherList') }];
  });

  constructor() {
    effect(() => { const type = this.entity(); if (type) untracked(() => this.design.sources.needLists(type)); });
  }

  protected show(kind: 'view' | 'query', id: string): void {
    if (!id || this.props()?.[kind] === id) return;
    // Its columns are others: what was said about the ones before no longer holds.
    const config = Object.fromEntries(Object.entries(this.props()?.config ?? {}).filter(([key]) => !this.asked().some(one => one.key === key)));
    this.design.change({ view: null, query: null, [kind]: id, config });
  }

  // ── Which columns say what ───────────────────────────────────

  protected readonly asked = computed(() => COLUMNS[this.design.kind()?.type ?? ''] ?? []);
  protected readonly columns = computed<ComboOption[]>(() => {
    const widget = this.design.widget();
    const answer = (widget && this.asked().length ? this.design.answers.of(widget.id)?.data?.query : null) as QueryExecResponse | null | undefined;
    return listColumns(answer?.data.columns ?? [], this.design.schema(), this.lang).filter(({ name }) => !isTechnical(name)).map(({ name, label }) => ({ value: name, label }));
  });
  protected told(key: string): string { return String(this.props()?.config[key] ?? ''); }
  protected columnOf(key: string, name: string): Record<string, unknown> { return { [key]: name || undefined }; }
}
