import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { TranslatePipe, newId } from '@attome/base';
import { ComboComponent, MenuComponent } from '@attome/base/ui';
import { DashboardFilterComponent, type NarrowedField, daysOf, startingValue } from '@attome/xrm/dashboard';

import { DashboardDesign } from './dashboard-design';
import { type BoardFilter, type BoardPage, type BoardWidget, allFilters, asParameter, freeName } from './dashboard-doc';
import { type WidgetField, throughFields, usualOp } from './fields';

/** What a filter can ask for, in the order it is offered. */
const KINDS: readonly { kind: BoardFilter['kind']; icon: string }[] = [
  { kind: 'date_range', icon: 'las la-calendar' }, { kind: 'choice', icon: 'las la-list' }, { kind: 'entity_lookup', icon: 'las la-link' },
  { kind: 'text', icon: 'las la-font' }, { kind: 'number', icon: 'las la-hashtag' },
];

/** A widget and the fields through which the filter can narrow it. */
interface Follower { widget: BoardWidget; fields: readonly WidgetField[]; field: string }

/**
 * The filters people can set at the top of the dashboard's pages: what each
 * asks for, what it starts with, and which widgets follow it.
 */
@Component({
  selector: 'xrm-board-filters',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, DashboardFilterComponent, MenuComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    <div class="section-header">
      <h2>{{ 'dashboardDesigner.filters' | translate }}</h2>
      <base-menu icon="las la-plus" align="end" testId="board-add-filter" buttonClass="btn btn-sm" [label]="'dashboardDesigner.addFilter' | translate">
        @for (one of kinds; track one.kind) {
          <button type="button" role="menuitem" [attr.data-filter-kind]="one.kind" (click)="add(one.kind)"><i [class]="one.icon" aria-hidden="true"></i>{{ 'dashboardDesigner.filterKinds.' + one.kind | translate }}</button>
        }
      </base-menu>
    </div>
    @for (filter of filters(); track filter.id) {
      <details class="card" [attr.data-board-filter]="filter.name" [open]="filter.id === open()" (toggle)="follow(filter.id, $any($event.target).open)">
        <summary dir="auto">{{ design.filterName(filter) }}</summary>
        @if (filter.id === open()) {
          <div class="field-stack">
            <label class="field"><span>{{ 'dashboardDesigner.nameEn' | translate }}</span>
              <input type="text" lang="en" dir="auto" maxlength="120" required data-filter-name [value]="filter.name" (input)="design.changeFilter(filter.id, { name: $any($event.target).value }, true)" (blur)="design.endTyping()" /></label>
            <label class="field"><span>{{ 'dashboardDesigner.nameAr' | translate }}</span>
              <input type="text" lang="ar" dir="auto" maxlength="120" data-filter-name-ar [value]="filter.name_ar" (input)="design.changeFilter(filter.id, { name_ar: $any($event.target).value }, true)" (blur)="design.endTyping()" /></label>
            @if (filter.kind === 'entity_lookup') {
              @for (chosen of [filter.of]; track chosen) {
                <div class="field"><label [attr.for]="'filter-type-' + filter.id">{{ 'dashboardDesigner.recordOf' | translate }}</label>
                  <base-combo required testId="filter-type" [inputId]="'filter-type-' + filter.id" [options]="design.sources.typeOptions() ?? []" [loading]="design.sources.types.waiting()" [failed]="design.sources.types.error()" (retry)="design.sources.types.need()"
                              [value]="chosen || null" [text]="chosen && design.sources.typeLabel(chosen)" (chosen)="$event && ofType(filter, $event.value)" /></div>
              }
            }
            @if (design.pages().length > 1) {
              <label class="field"><span>{{ 'dashboardDesigner.shownOn' | translate }}</span>
                <select data-filter-page (change)="design.changeFilter(filter.id, { page: $any($event.target).value || null })">
                  <option value="" [selected]="!filter.page">{{ 'dashboardDesigner.everyPage' | translate }}</option>
                  @for (page of design.pages(); track page.id) { <option [value]="page.id" [selected]="page.id === filter.page">{{ design.nameOf(page) }}</option> }
                </select></label>
            }
            <div class="field"><span class="field-label">{{ 'dashboardDesigner.startsWith' | translate }}</span>
              <xrm-dashboard-filter data-filter-start [parameter]="unnamed(filter)" [value]="startOf(filter)" [narrows]="narrows(filter)" (changed)="begin(filter, $event)" /></div>
            <div class="field-stack" role="group" [attr.aria-label]="'dashboardDesigner.narrows' | translate">
              <h3>{{ 'dashboardDesigner.narrows' | translate }}</h3>
              @for (one of followers(filter); track one.widget.id) {
                <label class="field"><span dir="auto">{{ design.nameOf(one.widget) }}</span>
                  <select [attr.data-follower]="one.widget.id" (change)="tie(filter, one.widget, $any($event.target).value)">
                    <option value="" [selected]="!one.field">{{ 'dashboardDesigner.notNarrowed' | translate }}</option>
                    @for (field of one.fields; track field.name) { <option [value]="field.name" [selected]="field.name === one.field">{{ field.label || ('dashboardDesigner.itself' | translate) }}</option> }
                  </select></label>
              } @empty { <p class="hint">{{ 'dashboardDesigner.narrowsNothing' | translate }}</p> }
            </div>
            <button type="button" class="btn-link" data-remove-filter (click)="remove(filter)">{{ 'dashboardDesigner.removeFilter' | translate }}</button>
          </div>
        }
      </details>
    } @empty { <p class="hint">{{ 'dashboardDesigner.noFilters' | translate }}</p> }
  `,
  styles: `
    h2, h3, p { margin: 0; }
    h2 { font-size: var(--text-section); }
    h3 { font-size: var(--text-label); }
    details.card { padding: .75rem; }
    summary { overflow-wrap: anywhere; }
  `,
})
export class BoardFiltersComponent {
  protected readonly design = inject(DashboardDesign);

  protected readonly kinds = KINDS;
  /** The filter whose settings show. */
  readonly open = model<string | null>(null);
  /** The page on the stage; its widgets are the ones listed under a filter. */
  readonly page = input.required<BoardPage | null>();
  protected readonly filters = computed(() => allFilters(this.design.board()));

  protected follow(id: string, open: boolean): void {
    if (open) this.open.set(id);
    else if (this.open() === id) this.open.set(null);
  }

  protected add(kind: BoardFilter['kind']): void {
    const all = this.design.board()?.filters ?? [];
    const filter: BoardFilter = { id: newId(), name: freeName(this.design.say(`filterKinds.${kind}`), all.map(({ name }) => name)), name_ar: '', kind, start: '', of: '', page: null };
    if (this.design.exec({ op: 'add', path: `/filters/${all.length}`, value: filter })) this.open.set(filter.id);
  }

  /** Takes a filter out; the widgets it narrowed show everything again. */
  protected remove({ id }: BoardFilter): void {
    const at = this.design.board()?.filters.findIndex(filter => filter.id === id) ?? -1;
    if (at >= 0) this.design.exec({ op: 'remove', path: `/filters/${at}` });
  }

  /** Another record type: what it started with was a record of the one before. */
  protected ofType({ id, of }: BoardFilter, type: string): void { if (type !== of) this.design.changeFilter(id, { of: type, start: '' }); }

  // ── What it starts with ──────────────────────────────────────

  /** The control without the filter's name, which stands above it. */
  protected unnamed(filter: BoardFilter) { return asParameter({ ...filter, name: this.design.say('startsWith'), name_ar: '' }); }
  protected startOf({ kind, start }: BoardFilter): string { return startingValue({ parameter_type: kind, default_value: start }); }
  protected begin({ id, kind }: BoardFilter, value: string): void {
    const { from, to } = daysOf(value);
    this.design.changeFilter(id, { start: kind !== 'date_range' ? value : from && to ? JSON.stringify({ start: from, end: to }) : '' });
  }

  /** The first field it is tied to: the words for its choices come from there. */
  protected narrows({ id }: BoardFilter): NarrowedField | null {
    for (const { children } of this.design.pages()) {
      for (const { props } of children) {
        const [entity, field] = [props.config.data?.source, props.bindings.find(({ source, name }) => source === 'parameter' && name === id)?.field];
        if (entity && field) return { entity, field };
      }
    }
    return null;
  }

  // ── What follows it ──────────────────────────────────────────

  protected followers(filter: BoardFilter): Follower[] {
    const page = this.page();
    if (!page || (filter.page && filter.page !== page.id)) return [];
    return this.design.inOrder(page).map((widget): Follower => {
      const entity = this.design.entityOf(widget);
      const field = widget.props.bindings.find(({ source, name }) => source === 'parameter' && name === filter.id)?.field ?? '';
      const fields = throughFields({ holds: filter.kind, of: filter.of || null }, entity, this.design.fieldsIn(entity));
      // A field it was tied to by hand stays a choice, even if nobody would offer it here.
      const tied = field && !fields.some(({ name }) => name === field) ? this.design.fieldsIn(entity).filter(({ name }) => name === field) : [];
      return { widget, field, fields: [...fields, ...tied] };
    }).filter(({ fields }) => fields.length > 0);
  }

  protected tie({ id, kind }: BoardFilter, widget: BoardWidget, field: string): void {
    this.design.narrow(widget, { source: 'parameter', name: id }, field ? { field, op: usualOp(kind) } : null);
  }
}
