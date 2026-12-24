import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { SiteWords } from './site-words';
import { type Crawl, type Site, SitesService } from './sites.service';

const PAGE = 25;
const TONES = { running: 'info', completed: 'good', failed: 'danger' } as const;

/** Every time a site was read: how long it took, what it found and what became of it. */
@Component({
  selector: 'xrm-site-crawls',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  template: `
    <base-data-table testId="crawls" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [label]="'webcrawl.tab.crawls' | translate" [emptyHeading]="'webcrawl.noCrawls' | translate" />
  `,
  styles: ':host { display: contents; }',
})
export class SiteCrawlsComponent {
  private readonly service = inject(SitesService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(SiteWords);
  readonly site = input.required<Site>();

  protected readonly size = PAGE;
  protected readonly page = signal(1);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.site().id, status: this.site().status, page: this.page(), turn: this.turn() }), ({ id, page }) => this.service.crawls(id, page, PAGE));

  protected readonly columns = computed<DataColumn<Crawl>[]>(() => {
    const { words } = this;
    const took = ({ started_at, finished_at }: Crawl): string | null => {
      if (!finished_at) return null;
      const length = Date.parse(finished_at) - Date.parse(started_at);
      return length < 60_000 ? words.say('underAMinute') : this.format.duration(length);
    };
    return [
      { key: 'started_at', label: words.say('started'), kind: 'moment' },
      { key: 'took', label: words.say('took'), value: took },
      { key: 'status', label: words.say('state'), kind: 'status', value: row => words.say(`crawl.${row.status}`), tone: row => (row.status === 'completed' && row.error ? 'warning' : TONES[row.status]), note: row => words.fault(row.error) },
      { key: 'pages_found', label: words.say('pages'), kind: 'number' },
      { key: 'items_imported', label: words.say('new'), kind: 'number' },
      { key: 'items_updated', label: words.say('updated'), kind: 'number' },
      { key: 'items_flagged', label: words.say('tab.review'), kind: 'number' },
    ];
  });
}
