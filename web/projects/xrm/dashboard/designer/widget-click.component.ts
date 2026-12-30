import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { OrderedChoiceComponent } from '@attome/xrm/canvas';
import { answerTo } from '@attome/xrm/core/query/data';
import { type DashboardParameter, DashboardService } from '@attome/xrm/dashboard/data';

import { DashboardDesign } from './dashboard-design';
import { type Leads, type Level, without } from './dashboard-doc';
import { type WidgetField, isAmount, isDay, isGroup } from './fields';
import { levelsFrom } from './widget-kinds';

/** A filter of the other dashboard and the fields whose clicked value it can take. */
interface Handed { filter: DashboardParameter; takes: readonly WidgetField[]; now: string }

/** Whether a filter can hold a clicked value of a field. */
function suits({ parameter_type: kind, lookup_entity: of }: DashboardParameter, field: WidgetField): boolean {
  switch (kind) {
    case 'date_range': return isDay(field);
    case 'number': return isAmount(field);
    case 'entity_lookup': return field.is === 'record' && (!of || field.of === of);
    case 'choice': return field.is === 'choice' || field.is === 'yes-no';
    case 'text': return field.is === 'text';
  }
}

/**
 * What a click on a value does. It always opens the records behind it, unless
 * the widget shows totals only; from there the value can be taken apart by
 * further fields, or followed to another dashboard.
 */
@Component({
  selector: 'xrm-widget-click',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, OrderedChoiceComponent, TranslatePipe],
  template: `
    <details class="more" data-testid="widget-click" [open]="chosen()">
      <summary>{{ 'dashboardDesigner.click' | translate }}</summary>
      <div class="field-stack">
        <label class="checkbox-row"><input type="checkbox" role="switch" data-testid="widget-totals-only" [checked]="totalsOnly()" (change)="setTotalsOnly($any($event.target).checked)" />{{ 'dashboardDesigner.totalsOnly' | translate }}</label>
        @if (!totalsOnly()) {
          @if (group(); as by) {
            @if (!by.bin_width) {
              <xrm-ordered-choice testId="widget-levels" [label]="'dashboardDesigner.levels' | translate" [adding]="'dashboardDesigner.addLevel' | translate"
                                  [options]="levelOptions()" [chosen]="levels()" (changed)="setLevels($event)" />
            }
          }
          @if (leads()?.target_kind === 'route') {
            <div class="field"><span class="field-label">{{ 'dashboardDesigner.leadsTo' | translate }}</span><bdi class="mono-input" dir="ltr">{{ leads()?.route }}</bdi>
              <button type="button" class="btn-link" data-testid="widget-leads-nowhere" (click)="design.setConfig({ drill_through: undefined })">{{ 'dashboardDesigner.leadsNowhere' | translate }}</button></div>
          } @else {
            @for (at of [target()]; track at) {
              <div class="field"><label for="widget-leads">{{ 'dashboardDesigner.leadsTo' | translate }}</label>
                <base-combo inputId="widget-leads" testId="widget-leads" [placeholder]="'dashboardDesigner.noDashboard' | translate" [options]="design.sources.dashboardOptions() ?? []"
                            [loading]="design.sources.dashboards.waiting()" [failed]="design.sources.dashboards.error()" (retry)="design.sources.dashboards.need()"
                            [value]="at || null" [text]="targetName()" (chosen)="leadTo($event)" /></div>
            }
            @if (targetPages().length > 1) {
              <label class="field"><span>{{ 'dashboardDesigner.opensAt' | translate }}</span>
                <select data-testid="widget-leads-page" (change)="setLeads({ target_page_id: $any($event.target).value || undefined })">
                  <option value="" [selected]="!leads()?.target_page_id">{{ 'dashboardDesigner.firstPage' | translate }}</option>
                  @for (page of targetPages(); track page.id) { <option [value]="page.id" [selected]="page.id === leads()?.target_page_id">{{ page.name }}</option> }
                </select>
              </label>
            }
            @for (one of handed(); track one.filter.id) {
              <label class="field"><span>{{ 'dashboardDesigner.handsOver' | translate: { filter: design.nameIn(one.filter) } }}</span>
                <select [attr.data-hands]="one.filter.name" (change)="handOver(one.filter.name, $any($event.target).value)">
                  <option value="" [selected]="!one.now">{{ 'dashboardDesigner.nothingHanded' | translate }}</option>
                  @for (field of one.takes; track field.name) { <option [value]="field.name" [selected]="field.name === one.now">{{ 'dashboardDesigner.theClicked' | translate: { field: field.label } }}</option> }
                </select>
              </label>
            }
          }
        }
      </div>
    </details>
  `,
  styles: `
    .more > summary { font-size: var(--text-label); }
    .field-stack { margin-block-start: .75rem; }
  `,
})
export class WidgetClickComponent {
  protected readonly design = inject(DashboardDesign);
  private readonly api = inject(DashboardService);

  private readonly config = computed(() => this.design.widget()?.props.config ?? {});
  protected readonly group = computed(() => this.config().data?.group ?? null);
  protected readonly totalsOnly = computed(() => this.config().aggregate_only === true);
  protected readonly leads = computed(() => this.config().drill_through ?? null);
  protected readonly target = computed(() => this.leads()?.target_dashboard_id ?? '');
  /** Whether anything was chosen here, so that it shows. */
  protected readonly chosen = computed(() => this.totalsOnly() || !!this.leads() || !!this.levels().length);

  constructor() {
    // The other dashboards are read once somebody has a chart to lead there.
    effect(() => { if (this.config().data?.source) untracked(() => this.design.sources.dashboards.need()); });
  }

  /** Totals only: what a click would do is not there any more. */
  protected setTotalsOnly(only: boolean): void {
    this.design.setConfig({ aggregate_only: only || undefined, ...(only ? { drill_levels: undefined, drill_through: undefined } : {}) });
  }

  // ── Taking a value apart ─────────────────────────────────────

  protected readonly levels = computed(() => (this.config().drill_levels ?? []).slice(1).map(({ attribute }) => attribute));
  protected readonly levelOptions = computed(() => this.design.fields().filter(field => isGroup(field) && field.name !== this.group()?.field).map(({ name, label }) => ({ value: name, label })));

  protected setLevels(names: readonly string[]): void {
    const [group, before] = [this.group(), this.config().drill_levels ?? []];
    if (!group) return;
    const level = (attribute: string): Level => before.slice(1).find(one => one.attribute === attribute)
      ?? { attribute, ...(this.design.fields().some(field => field.name === attribute && isDay(field)) ? { grain: 'month' } : {}) };
    this.design.setConfig({ drill_levels: levelsFrom(group, [{ attribute: group.field }, ...names.map(level)]) });
  }

  // ── Another dashboard ────────────────────────────────────────

  protected readonly targetName = computed(() => this.design.sources.dashboardOptions()?.find(({ value }) => value === this.target())?.label ?? '');
  private readonly other = answerTo(() => this.target() || null, id => this.api.loadPublished(id));
  protected readonly targetPages = computed(() => (this.other.value()?.tree?.pages ?? []).map(page => ({ id: page.id, name: this.design.nameIn(page.data) })));

  protected leadTo(option: ComboOption | null): void {
    if ((option?.value ?? '') === this.target()) return;
    this.design.setConfig({ drill_through: option ? { target_kind: 'dashboard', target_dashboard_id: option.value } : undefined });
  }
  protected setLeads(change: Partial<Leads>): void {
    const leads = this.leads();
    if (leads) this.design.setConfig({ drill_through: Object.fromEntries(Object.entries({ ...leads, ...change }).filter(([, value]) => value !== undefined)) as unknown as Leads });
  }

  /** What a click can say to the filters of the other dashboard: the group that was clicked, and what it is split by. */
  protected readonly handed = computed<Handed[]>(() => {
    const { group, series } = this.config().data ?? {};
    const said = this.design.fields().filter(({ name }) => name === group?.field || name === series);
    const map = this.leads()?.param_map ?? {};
    return (this.target() ? this.other.value()?.parameters ?? [] : []).map((filter): Handed => ({ filter, takes: said.filter(field => suits(filter, field)), now: map[filter.name] ?? '' }))
      .filter(({ takes }) => takes.length > 0);
  });
  protected handOver(filter: string, field: string): void {
    const map = this.leads()?.param_map ?? {};
    this.setLeads({ param_map: field ? { ...map, [filter]: field } : without(map, filter) });
  }
}
