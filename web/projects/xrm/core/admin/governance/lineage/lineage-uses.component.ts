import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { ComboComponent, type ComboOption, type DataColumn, DataTableComponent, MessageComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { Subject, catchError, debounceTime, map, of, switchMap } from 'rxjs';

import { CatalogWords } from '../data-catalog/catalog-words';
import { DataCatalogService } from '../data-catalog/data-catalog.service';
import { LineagePictureComponent } from './lineage-picture.component';
import { DRAWN, type LineageRow, lineageRows, lineageWires } from './lineage-rows';
import { LineageWords } from './lineage-words';
import { type Direction, FARTHEST, LineageService } from './lineage.service';

const DIRECTIONS: readonly Direction[] = ['down', 'up'];
/** How far to look: at what is joined directly, a few steps on, or as far as it goes. */
export const STEPS = [1, 3, FARTHEST] as const;
/** Things a search offers at once. */
const OFFERED = 20;

/** What the address asks for. */
export interface LineageWanted {
  /** The key of what to begin at. */
  node: string | null;
  direction: Direction;
  steps: number;
  /** The day to look back to; null for now. */
  on: string | null;
  picture: boolean;
}

/** One thing, found by name, and everything that uses it or that it comes from: as a list, or as a picture. */
@Component({
  selector: 'xrm-lineage-uses',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, DataTableComponent, LineagePictureComponent, MessageComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="filter-bar">
      <base-combo class="search" remote testId="lineage-start" [label]="'lineage.start' | translate" [placeholder]="'lineage.startPlaceholder' | translate" [options]="options()" [loading]="searching()"
                  [value]="wanted().node" [text]="start()" (searched)="look($event)" (chosen)="begin($event?.value ?? null, $event?.label ?? '')" />
      <div class="seg" role="group" [attr.aria-label]="'lineage.direction' | translate">
        @for (one of directions; track one) {
          <button type="button" [attr.data-direction]="one" [attr.aria-pressed]="wanted().direction === one" (click)="go.emit({ direction: one === 'up' ? 'up' : null })">{{ 'lineage.' + one | translate }}</button>
        }
      </div>
      <select data-steps [attr.aria-label]="'lineage.howFar' | translate" (change)="go.emit({ steps: $any($event.target).value })">
        @for (one of steps; track one) { <option [value]="one" [selected]="one === wanted().steps">{{ 'lineage.steps.' + one | translate }}</option> }
      </select>
      <label class="inline-field"><span>{{ 'lineage.on' | translate }}</span><input type="date" data-on [value]="wanted().on ?? ''" [max]="format.today()" (change)="go.emit({ on: $any($event.target).value || null })" /></label>
    </div>
    @if (wanted().node) {
      <div class="section-header">
        <h2 data-heading>{{ (wanted().direction === 'up' ? 'lineage.whereFrom' : 'lineage.whatUses') | translate: { name: start() || '…' } }}</h2>
        @if (rows()?.length) {
          <div class="seg" role="group" [attr.aria-label]="'lineage.show' | translate">
            <button type="button" data-view="list" [attr.aria-pressed]="!wanted().picture" (click)="go.emit({ view: null })"><i class="las la-list" aria-hidden="true"></i>{{ 'lineage.list' | translate }}</button>
            <button type="button" data-view="picture" [attr.aria-pressed]="wanted().picture" (click)="go.emit({ view: 'picture' })"><i class="las la-project-diagram" aria-hidden="true"></i>{{ 'lineage.picture' | translate }}</button>
          </div>
        }
      </div>
      @if (wanted().picture && rows()?.length) {
        <xrm-lineage-picture [rows]="rows()!" [wires]="wires()" [direction]="wanted().direction" [start]="start()" (followed)="begin($event.key, $event.label)" />
        @if (rows()!.length > drawn) { <p class="hint" data-drawn>{{ 'lineage.nearest' | translate: { n: format.number(drawn), all: format.number(rows()!.length) } }}</p> }
      } @else {
        <base-data-table testId="lineage" rowKey="key" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'lineage.title' | translate"
                         [emptyHeading]="none()" [emptyText]="noneText()">
          <ng-template [baseRowActions]="rows()" let-row><button type="button" class="btn-text" [attr.data-follow]="row.key" (click)="begin(row.key, row.label)">{{ 'lineage.follow' | translate }}</button></ng-template>
        </base-data-table>
      }
      @if (graph()?.hidden; as count) { <p class="hint" data-hidden>{{ words.count('hidden', count) }}</p> }
      @if (graph()?.truncated) { <p class="hint" data-cut>{{ 'lineage.cut' | translate }}</p> }
    } @else {
      <div class="card"><base-message kind="empty" icon="las la-project-diagram" [heading]="'lineage.choose' | translate" [text]="'lineage.chooseText' | translate" /></div>
    }
  `,
})
export class LineageUsesComponent {
  private readonly service = inject(LineageService);
  private readonly catalog = inject(DataCatalogService);
  private readonly catalogWords = inject(CatalogWords);
  private readonly types = inject(EntityNames);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(LineageWords);

  readonly wanted = input.required<LineageWanted>();
  /** What the address shall ask for from now on; null takes a part of it away. */
  readonly go = output<Record<string, string | null>>();

  protected readonly directions = DIRECTIONS;
  protected readonly steps = STEPS;
  protected readonly drawn = DRAWN;
  protected readonly turn = signal(0);

  protected readonly found = answerTo(
    () => {
      const { node, direction, steps, on } = this.wanted();
      return node ? { node, direction, steps, on, turn: this.turn(), locale: this.lang.intlLocale() } : null;
    },
    asked => this.service.walk(asked.node, asked.direction, asked.steps, asked.on && this.format.fromInput(`${addDays(asked.on, 1)}T00:00`)).pipe(map(graph => ({ asked, graph }))));
  /** Of what the address names; an earlier answer goes away while this one is on its way. */
  protected readonly graph = computed(() => {
    const [found, { node, direction }] = [this.found.value(), this.wanted()];
    return found?.asked.node === node && found.asked.direction === direction ? found.graph : null;
  });
  protected readonly rows = computed(() => { const graph = this.graph(); return graph && lineageRows(graph, this.words.name); });
  protected readonly wires = computed(() => { const graph = this.graph(); return graph ? lineageWires(graph) : []; });

  /** What was chosen, by the name it was chosen by. */
  private readonly chosen = signal<{ key: string; name: string } | null>(null);
  protected readonly start = computed(() => {
    const key = this.wanted().node;
    const node = this.graph()?.nodes.find(one => one.key === key);
    return node ? this.words.full(node) : this.chosen()?.key === key ? this.chosen()!.name : '';
  });

  protected readonly none = computed(() => this.words.say(this.graph()?.hidden ? 'noneVisible' : `none.${this.wanted().direction}`));
  protected readonly noneText = computed(() => (this.graph()?.hidden ? '' : this.words.say(`noneText.${this.wanted().direction}`)));

  protected readonly columns = computed<DataColumn<LineageRow>[]>(() => {
    const { words } = this;
    const columns: DataColumn<LineageRow>[] = [
      { key: 'label', label: words.say('name'), note: row => (row.widgets.length ? words.some(row.widgets) : words.place(row)), link: row => words.address(row) },
      { key: 'kind', label: words.say('kind'), value: row => words.kind(row), choose: words.say('everyKind') },
      { key: 'fields', label: words.say('fields'), value: row => words.parts(row) },
      { key: 'uses', label: words.say('useOf'), value: row => words.uses(row.uses), wideOnly: true },
      { key: 'depth', label: words.say('joined'), value: row => row.depth, written: row => (row.through.length ? words.say('through', { list: words.some(row.through) }) : words.say('directly')) },
    ];
    if (this.rows()?.some(row => row.personal)) columns.push({ key: 'personal', label: words.say('personal'), kind: 'yes-no', wideOnly: true });
    return columns;
  });

  protected readonly options = signal<ComboOption[]>([]);
  protected readonly searching = signal(false);
  private readonly asked = new Subject<string>();

  constructor() {
    this.asked.pipe(
      debounceTime(200),
      switchMap(text => this.catalog.find({ q: text }, 1, OFFERED).pipe(
        map(({ items }) => items.flatMap((asset): ComboOption[] => (asset.node ? [{
          value: asset.node, label: this.catalogWords.name(asset),
          note: [this.catalogWords.say(`kind.${asset.kind}`), asset.parent_ref ? this.types.label(asset.parent_ref) : ''].filter(Boolean).join(' · '),
        }] : []))),
        catchError(() => of<ComboOption[]>([])))),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(options => {
      this.options.set(options);
      this.searching.set(false);
    });
  }

  protected look(text: string): void {
    this.searching.set(true);
    this.options.set([]);
    this.asked.next(text.trim());
  }

  /** Goes on from another thing. */
  protected begin(node: string | null, name: string): void {
    this.chosen.set(node ? { key: node, name } : null);
    this.go.emit({ node });
  }
}
