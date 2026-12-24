import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { AddressPipe, CellDirective, type DataColumn, DataTableComponent, MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { OpenablePages } from '../openable-pages';
import { type Thing, thingOf } from './lineage-rows';
import { LineageWords } from './lineage-words';
import { LineageService, type NodeName, type UnusedField, type UseKind } from './lineage.service';

const LISTS = ['gone', 'loops', 'unused'] as const;
type List = (typeof LISTS)[number];
const PAGE = 25;

interface GoneRow { key: string; who: Thing; missing: NodeName; use: UseKind }
interface LoopRow { key: string; steps: Thing[] }
interface UnusedRow extends UnusedField { key: string }

/** What needs tidying: links to something that is gone, definitions that use themselves, fields nothing uses. */
@Component({
  selector: 'xrm-lineage-cleanup',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, CellDirective, DataTableComponent, MessageComponent, RouterLink, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (found.value(); as all) {
      @if (shown(); as list) {
        <div class="section-header">
          <div class="seg" role="group" [attr.aria-label]="'lineage.tab.cleanup' | translate">
            @for (one of lists; track one) {
              <button type="button" [attr.data-list]="one" [attr.aria-pressed]="list === one" (click)="go.emit({ list: one })">{{ 'lineage.tidy.' + one | translate }} <span class="count">{{ format.number(counts()[one]) }}</span></button>
            }
          </div>
        </div>
        <p class="muted">{{ 'lineage.tidyText.' + list | translate }}</p>
        @switch (list) {
          @case ('gone') {
            <base-data-table testId="lineage-gone" rowKey="key" [pageSize]="size" [columns]="goneColumns()" [rows]="gone()" [label]="'lineage.tidy.gone' | translate" [emptyHeading]="'lineage.clean' | translate" />
          }
          @case ('loops') {
            <base-data-table testId="lineage-loops" rowKey="key" [pageSize]="size" [columns]="loopColumns()" [rows]="loops()" [label]="'lineage.tidy.loops' | translate" [emptyHeading]="'lineage.clean' | translate">
              <ng-template [baseCell]="loops()" column="steps" let-loop>
                @for (step of loop.steps; track step.key) {
                  @if (words.address(step); as address) { <a class="cell-link" [routerLink]="address | address">{{ step.label }}</a> } @else { <span>{{ step.label }}</span> }
                  &ngsp;<i class="las la-arrow-right flip-rtl" aria-hidden="true"></i>&ngsp;
                }
                <span class="cell-muted">{{ loop.steps[0].label }}</span>
              </ng-template>
            </base-data-table>
          }
          @case ('unused') {
            <base-data-table testId="lineage-unused" rowKey="key" [pageSize]="size" [columns]="unusedColumns()" [rows]="unused()" [label]="'lineage.tidy.unused' | translate" [emptyHeading]="'lineage.clean' | translate" />
          }
        }
        @if (all.truncated) { <p class="hint" data-cut>{{ 'lineage.cleanupCut' | translate }}</p> }
      } @else {
        <div class="card"><base-message kind="empty" icon="las la-check-circle" [heading]="'lineage.clean' | translate" [text]="'lineage.cleanText' | translate" /></div>
      }
    } @else if (found.error(); as text) {
      <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
    } @else { <base-message kind="loading" [rows]="6" /> }
  `,
})
export class LineageCleanupComponent {
  private readonly service = inject(LineageService);
  private readonly pages = inject(OpenablePages);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(LineageWords);

  readonly list = input<string>();
  readonly go = output<Record<string, string | null>>();

  protected readonly lists = LISTS;
  protected readonly size = PAGE;
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ turn: this.turn(), locale: this.lang.intlLocale() }), () => this.service.cleanup());

  private readonly names = computed(() => new Map((this.found.value()?.nodes ?? []).map(node => [node.key, node])));
  private readonly end = (key: string): NodeName => this.names().get(key) ?? { key, label: '', part_of: null };
  private readonly named = (node: NodeName): Thing => { const thing = thingOf(node); return { ...thing, label: this.words.name(thing) }; };

  protected readonly gone = computed<GoneRow[]>(() => (this.found.value()?.dangling ?? []).map(({ from, to, edge_kind }) => ({
    key: `${from} ${to} ${edge_kind}`, who: this.named(this.end(from)), missing: this.end(to), use: edge_kind,
  })));
  protected readonly loops = computed<LoopRow[]>(() => (this.found.value()?.cycles ?? []).map(cycle => ({ key: cycle.join(' '), steps: cycle.map(key => this.named(this.end(key))) })));
  protected readonly unused = computed<UnusedRow[]>(() => (this.found.value()?.unused_attributes ?? []).map(field => ({ ...field, key: `${field.entity}.${field.attribute}` })));

  protected readonly counts = computed<Record<List, number>>(() => ({ gone: this.gone().length, loops: this.loops().length, unused: this.unused().length }));
  /** The list the address names, else the first with something in it; none when all is tidy. */
  protected readonly shown = computed<List | null>(() => {
    const filled = LISTS.filter(list => this.counts()[list]);
    return filled.length ? LISTS.find(list => list === this.list()) ?? filled[0] : null;
  });

  protected readonly goneColumns = computed<DataColumn<GoneRow>[]>(() => {
    const { words } = this;
    return [
      { key: 'who', label: words.say('name'), value: row => row.who.label, note: row => words.place(row.who), link: row => words.address(row.who) },
      { key: 'kind', label: words.say('kind'), value: row => words.kind(row.who), choose: words.say('everyKind') },
      { key: 'missing', label: words.say('missing'), value: row => words.full(row.missing) },
      { key: 'use', label: words.say('useOf'), value: row => words.uses([row.use]), wideOnly: true },
    ];
  });
  protected readonly loopColumns = computed<DataColumn<LoopRow>[]>(() => [
    { key: 'steps', label: this.words.say('loop'), value: row => row.steps.map(step => step.label).join(' ') },
  ]);
  protected readonly unusedColumns = computed<DataColumn<UnusedRow>[]>(() => {
    const { words } = this;
    return [
      { key: 'attribute_name', label: words.say('field') },
      { key: 'entity_name', label: words.say('recordType'), choose: words.say('everyType'), link: row => this.pages.only(`/xrm/admin/data-model?type=${row.entity}`) },
    ];
  });
}
