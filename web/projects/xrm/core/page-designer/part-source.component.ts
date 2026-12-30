import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, output, untracked } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { OrderedChoiceComponent } from '@attome/xrm/canvas';
import { targetOf } from '@attome/xrm/core/entity/data';
import { ConditionsComponent, type ListColumn, isTechnical, listColumns } from '@attome/xrm/core/entity/list';
import { type ListCondition, asSet, conditionFields, isComplete, savedFiltersOf, viewConditions } from '@attome/xrm/core/entity/shared';
import {
  type PageBinding, type PageCondition, PageContext, PageDataService, type PageNode, factFields, shownColumns, storyDate,
} from '@attome/xrm/core/page-runtime';
import { answerTo } from '@attome/xrm/core/query/data';

import { type PartChange, type SourceKind, sourceOf, sourcesOf } from './page-doc';
import { PageSources } from './page-sources';

/** A lookup field of another record type that names a record of the page's own. */
export interface LinkHere { entity: string; field: string; label: string }

/** Parts whose builder chooses from what their source gives. */
const CHOOSES: ReadonlySet<string> = new Set(['list', 'chart', 'metric', 'timeline']);

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const asOptions = (columns: readonly { name: string; label: string }[]): ComboOption[] => columns.map(({ name, label }) => ({ value: name, label }));

/**
 * What a part of a page shows: the records of a type, a view or a query, or
 * the page's own record; which of them; and which of their fields.
 */
@Component({
  selector: 'xrm-page-source',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ConditionsComponent, OrderedChoiceComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @if (node().type === 'form') {
      <label class="field"><span>{{ 'pageDesigner.whose' | translate }}</span>
        <select data-testid="part-record" (change)="follow($any($event.target).value)">
          <option value="current" [selected]="whose() === 'current'">{{ 'pageDesigner.thisRecord' | translate }}</option>
          @for (link of followed(); track link.value) { <option [value]="link.value" [selected]="link.value === whose()">{{ link.label }}</option> }
        </select>
      </label>
    } @else {
      @if (kinds().length > 1) {
        <label class="field"><span>{{ 'pageDesigner.from' | translate }}</span>
          <select data-testid="part-from" (change)="wanted.set($any($event.target).value)">
            @for (kind of kinds(); track kind) { <option [value]="kind" [selected]="kind === from()">{{ 'pageDesigner.source.' + kind | translate }}</option> }
          </select>
        </label>
      }
      <!-- A fresh box for every other choice. -->
      @for (chosen of [from() + key()]; track chosen) {
        <div class="field"><label for="part-source">{{ 'pageDesigner.which.' + from() | translate }}</label>
          <base-combo required inputId="part-source" testId="part-source" [options]="offered() ?? []" [loading]="!offered() && !sources.errorOf(from())"
                      [failed]="sources.errorOf(from())" (retry)="sources.need(from())" [value]="key() || null" [text]="name()" (chosen)="choose($event)" />
        </div>
      }
      @if (linked().length || related()) {
        <label class="field"><span>{{ 'pageDesigner.whichRecords' | translate }}</span>
          <select data-testid="part-related" (change)="relate($any($event.target).value)">
            <option value="" [selected]="!related()">{{ 'pageDesigner.everyRecord' | translate }}</option>
            @for (link of linked(); track link.field) { <option [value]="link.field" [selected]="link.field === related()">{{ 'pageDesigner.linkedBy' | translate: { field: link.label } }}</option> }
          </select>
        </label>
      }
      @if (from() === 'entity' && key()) {
        <details class="more" data-testid="part-where" [open]="narrowed()">
          <summary>{{ 'pageDesigner.where' | translate }}</summary>
          @if (narrowable(); as fields) {
            <xrm-conditions [fields]="fields" [known]="known()" [conditions]="conditions()" (conditionsChange)="narrow($event)" />
          }
          @if (onPortal()) { <p class="hint">{{ 'pageDesigner.whereOnPortal' | translate }}</p> }
        </details>
      }
    }
    @if (choice(); as what) {
      <xrm-ordered-choice [label]="'pageDesigner.fields.' + node().type | translate" [adding]="'pageDesigner.addField' | translate" testId="part-field"
                          [options]="what.options" [chosen]="node().props?.fields ?? []" [usual]="what.usual" (changed)="changed.emit({ props: { fields: $event } })" />
    }
    @if (figures().length > 1) {
      <label class="field"><span>{{ 'pageDesigner.figure' | translate }}</span>
        <select data-testid="part-figure" (change)="changed.emit({ props: { fields: [$any($event.target).value] } })">
          @for (one of figures(); track one.value) { <option [value]="one.value" [selected]="one.value === (node().props?.fields ?? [])[0]">{{ one.label }}</option> }
        </select>
      </label>
    }
    @if (dates().length) {
      <label class="field"><span>{{ 'pageDesigner.date' | translate }}</span>
        <select data-testid="part-date" (change)="changed.emit({ props: { date: $any($event.target).value } })">
          @for (one of dates(); track one.value) { <option [value]="one.value" [selected]="one.value === date()">{{ one.label }}</option> }
        </select>
      </label>
    }
  `,
  styles: `
    .more { display: grid; gap: .75rem; }
    .more > summary { font-size: var(--text-label); }
    .hint { margin: 0; }
  `,
})
export class PageSourceComponent {
  protected readonly sources = inject(PageSources);
  private readonly ctx = inject(PageContext);
  private readonly data = inject(PageDataService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly node = input.required<PageNode>();
  /** The page is on a web portal, where only the records of a type can be read. */
  readonly onPortal = input(false);
  /** The fields that link other records to one like the page's own; none on a page that is not about a record. */
  readonly links = input<readonly LinkHere[]>([]);
  /** What of the part changes: its source, and what is chosen from it. Its other settings stay. */
  readonly changed = output<PartChange>();

  // ── Where the records come from ──────────────────────────────

  private readonly source = computed(() => sourceOf(this.node().binding));
  /** Another kind of source somebody wants, before they said which. */
  protected readonly wanted = linkedSignal<string, SourceKind | null>({
    source: () => `${this.node().id} ${JSON.stringify(this.node().binding ?? null)}`, computation: () => null,
  });
  protected readonly from = computed<SourceKind>(() => this.wanted() ?? this.source()?.kind ?? 'entity');
  protected readonly key = computed(() => (this.source()?.kind === this.from() ? this.source()?.key ?? '' : ''));
  protected readonly kinds = computed(() => {
    const kinds = sourcesOf(this.node().type);
    return this.onPortal() ? kinds.filter(kind => kind === 'entity' || kind === this.source()?.kind) : kinds;
  });
  protected readonly offered = computed(() => this.sources.choices[this.from()]());
  protected readonly name = computed(() => (this.key() ? this.sources.nameOf(this.from(), this.key()) || this.lang.translate('names.record') : ''));

  protected choose(option: ComboOption | null): void {
    const [kind, before] = [this.from(), this.source()];
    if (!option || (before?.kind === kind && before.key === option.value)) return;
    const entity = kind === 'entity' ? option.value : kind === 'view' ? this.sources.typeOfView(option.value) : null;
    // On the page of a customer, the customer's own records are meant.
    const link = this.links().find(one => one.entity === entity);
    const binding: PageBinding = { [kind]: option.value, ...(link ? { related_by: link.field } : {}) };
    const [title, props] = [`title_${this.lang.current() === 'ar' ? 'ar' : 'en'}`, this.node().props ?? {}];
    const unnamed = !props[title] || (!!before && props[title] === this.sources.titleFor(before.kind, before.key));
    this.changed.emit({ binding, props: { fields: undefined, date: undefined, ...(unnamed ? { [title]: this.sources.titleFor(kind, option.value) } : {}) } });
  }

  // ── Which of them ────────────────────────────────────────────

  /** The record type they are of. */
  protected readonly entity = computed(() => {
    const source = this.source();
    if (source?.kind === 'entity') return source.key;
    return (source?.kind === 'view' ? this.sources.typeOfView(source.key) : null) ?? this.answer.value()?.entity ?? null;
  });
  private readonly schema = computed(() => this.ctx.types().get(this.entity() ?? '') ?? null);
  protected readonly related = computed(() => this.node().binding?.related_by ?? '');
  protected readonly linked = computed(() => {
    const [entity, related] = [this.entity(), this.related()];
    if (this.from() === 'query' || !this.key()) return [];
    const links = this.links().filter(link => link.entity === entity);
    // One that is no longer there still says that the part is narrowed.
    return !related || links.some(link => link.field === related) ? links : [...links, { entity: entity ?? '', field: related, label: related }];
  });

  protected relate(field: string): void {
    this.changed.emit({ binding: { ...this.node().binding, related_by: field || undefined } });
  }

  protected readonly known = computed(() => this.schema()?.fields ?? []);
  protected readonly narrowable = computed(() => (this.schema() ? conditionFields(this.known(), null, this.lang.intlLocale()) : null));
  private readonly stored = computed(() => JSON.stringify(this.node().binding?.where ?? []));
  /** The conditions as somebody sets them; one that is not finished stays here until it is. */
  protected readonly conditions = linkedSignal<{ id: string; where: string; fields: unknown }, readonly ListCondition[]>({
    source: () => ({ id: this.node().id, where: this.stored(), fields: this.schema() }),
    computation: (now, before) => {
      if (before?.source.id === now.id && before.source.fields === now.fields && JSON.stringify(this.filtersOf(before.value)) === now.where) return before.value;
      return viewConditions({ filters: this.node().binding?.where }).map(each => asSet(each, this.known().find(field => field.name === each.field)));
    },
  });
  protected readonly narrowed = computed(() => this.conditions().length > 0);

  private filtersOf(conditions: readonly ListCondition[]): PageCondition[] {
    const clock = { today: this.format.today(), startOf: (day: string) => this.format.at(day).toISOString() };
    return conditions.filter(isComplete).flatMap(each => savedFiltersOf(each, this.known().find(field => field.name === each.field), clock)) as PageCondition[];
  }

  protected narrow(conditions: readonly ListCondition[]): void {
    this.conditions.set(conditions);
    const where = this.filtersOf(conditions);
    if (JSON.stringify(where) !== this.stored()) this.changed.emit({ binding: { ...this.node().binding, where }, typing: true });
  }

  // ── The page's own record ────────────────────────────────────

  protected readonly whose = computed(() => this.node().binding?.record ?? 'current');
  /** The fields of the page's record that name another one. */
  protected readonly followed = computed<ComboOption[]>(() => (this.ctx.schema()?.fields ?? []).filter(field => !!targetOf(field)).map(field => ({ value: field.id, label: field.display_name || field.name })));
  private readonly whoseType = computed(() => {
    const field = this.ctx.schema()?.fields.find(({ id }) => id === this.whose());
    return field ? targetOf(field) : this.ctx.entity();
  });

  protected follow(record: string): void { this.changed.emit({ binding: { record }, props: { fields: undefined } }); }

  // ── Which fields ─────────────────────────────────────────────

  private readonly answer = answerTo(computed(() => {
    const source = this.source();
    return source && CHOOSES.has(this.node().type) ? { [source.kind]: source.key } as PageBinding : null;
  }, { equal: same }), binding => this.data.rows(binding, null, { size: 1 }));
  private readonly columns = computed(() => listColumns(this.answer.value()?.columns ?? [], this.schema(), this.lang).filter(column => !isTechnical(column.name)));

  /** The fields to choose from, and those that show while nobody chose. */
  protected readonly choice = computed<{ options: ComboOption[]; usual: string } | null>(() => {
    const node = this.node();
    const bare: PageNode = { ...node, props: { ...node.props, fields: undefined } };
    const usual = (columns: readonly { label: string }[]): string =>
      columns.length ? this.lang.translate('pageDesigner.usual', { fields: this.format.list(columns.map(({ label }) => label)) }) : '';
    if (node.type === 'form') {
      const schema = this.ctx.types().get(this.whoseType() ?? '') ?? null;
      const labelled = (fields: readonly { name: string; display_name: string }[]) => fields.map(({ name, display_name }) => ({ name, label: display_name || name }));
      return schema && { options: asOptions(labelled(schema.fields.filter(({ name }) => !isTechnical(name)))), usual: usual(labelled(factFields(schema, undefined))) };
    }
    const columns = this.columns();
    if (!columns.length) return null;
    if (node.type === 'list') return { options: asOptions(columns), usual: usual(shownColumns(columns, bare)) };
    if (node.type !== 'chart') return null;
    const [named, figure] = [columns.find(column => !column.figure), columns.find(column => column.figure)];
    return { options: asOptions(columns), usual: usual([named, figure].filter((column): column is ListColumn => !!column)) };
  });
  /** What a figure can be read from: a query may work out several. */
  protected readonly figures = computed(() =>
    this.node().type === 'metric' && this.source()?.kind === 'query' ? asOptions(this.columns().filter(column => column.figure)) : []);
  protected readonly dates = computed(() =>
    this.node().type === 'timeline' ? asOptions(this.columns().filter(({ shape }) => shape.type === 'date' || shape.type === 'date_time')) : []);
  protected readonly date = computed(() => storyDate(this.columns(), this.node()));

  constructor() {
    effect(() => {
      const [entity, whose, from] = [this.entity(), this.node().type === 'form' ? this.whoseType() : null, this.from()];
      untracked(() => {
        this.ctx.learn(entity);
        this.ctx.learn(whose);
        this.sources.need(from);
      });
    });
  }
}
