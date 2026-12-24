import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type ChangeRow, changeRows } from './lineage-rows';
import { LineageWords } from './lineage-words';
import { LineageService } from './lineage.service';

/** The days shown when the address names none. */
const DAYS = 30;
const PAGE = 25;

/** What began to use something, or stopped, between two days, the newest first. */
@Component({
  selector: 'xrm-lineage-changes',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-data-table testId="lineage-changes" rowKey="key" [pageSize]="size" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                     [label]="'lineage.tab.changes' | translate" [emptyHeading]="'lineage.noChanges' | translate" [emptyText]="'lineage.noChangesText' | translate">
      <label tableFilter class="inline-field"><span>{{ 'lineage.from' | translate }}</span>
        <input type="date" data-from [value]="days().from" [max]="days().to" (change)="go.emit({ from: $any($event.target).value || null })" /></label>
      <label tableFilter class="inline-field"><span>{{ 'lineage.to' | translate }}</span>
        <input type="date" data-to [value]="days().to" [min]="days().from" [max]="format.today()" (change)="go.emit({ to: $any($event.target).value || null })" /></label>
    </base-data-table>
    @if (found.value()?.truncated) { <p class="hint" data-cut>{{ 'lineage.changesCut' | translate }}</p> }
  `,
})
export class LineageChangesComponent {
  private readonly service = inject(LineageService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  private readonly words = inject(LineageWords);

  readonly from = input<string | null>(null);
  readonly to = input<string | null>(null);
  readonly go = output<Record<string, string | null>>();

  protected readonly size = PAGE;
  protected readonly turn = signal(0);
  /** Whole days on the person's own clock. */
  protected readonly days = computed(() => {
    const to = this.to() || this.format.today();
    const from = this.from() || addDays(to, -DAYS);
    return { from: from > to ? to : from, to };
  });
  protected readonly found = answerTo(() => ({ ...this.days(), turn: this.turn(), locale: this.lang.intlLocale() }), ({ from, to }) =>
    this.service.compare(this.format.fromInput(`${from}T00:00`)!, this.format.fromInput(`${addDays(to, 1)}T00:00`)!));
  protected readonly rows = computed(() => { const found = this.found.value(); return found && changeRows(found, this.words.name); });

  protected readonly columns = computed<DataColumn<ChangeRow>[]>(() => {
    const { words } = this;
    return [
      { key: 'at', label: words.say('when'), kind: 'moment' },
      { key: 'who', label: words.say('name'), value: row => row.who.label, note: row => (row.widgets.length ? words.some(row.widgets) : words.place(row.who)), link: row => words.address(row.who) },
      { key: 'kind', label: words.say('kind'), value: row => words.kind(row.who), choose: words.say('everyKind') },
      { key: 'added', label: words.say('change'), kind: 'status', value: row => words.say(row.added ? 'began' : 'stopped'), tone: row => (row.added ? 'good' : 'neutral'), choose: words.say('everyChange') },
      { key: 'what', label: words.say('what'), value: row => row.what.label, note: row => words.parts(row), link: row => words.address(row.what) },
      { key: 'uses', label: words.say('useOf'), value: row => words.uses(row.uses), wideOnly: true },
    ];
  });
}
