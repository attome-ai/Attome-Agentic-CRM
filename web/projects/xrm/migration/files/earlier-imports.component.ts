import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { type ImportJob, ImportJobsService } from './import-jobs.service';
import { ImportWords } from './import-words';

const PAGE = 20;

/** The files brought in before, of every record type; nothing at all before the first. */
@Component({
  selector: 'xrm-earlier-imports',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  template: `
    @if (found.value()?.total !== 0) {
      <h2>{{ 'imports.earlier' | translate }}</h2>
      <base-data-table testId="earlier-imports" [columns]="columns()" [rows]="found.value()?.items" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                       [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)" [label]="'imports.earlier' | translate" />
    }
  `,
  styles: ':host { display: contents; } h2 { margin: .5rem 0 0; }',
})
export class EarlierImportsComponent {
  private readonly service = inject(ImportJobsService);
  private readonly words = inject(ImportWords);
  private readonly types = inject(EntityNames);

  protected readonly size = PAGE;
  protected readonly page = signal(1);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) => this.service.recent(page, PAGE));

  protected readonly columns = computed<DataColumn<ImportJob>[]>(() => {
    const { words, types } = this;
    return [
      { key: 'file_name', label: words.say('file'), link: job => `/xrm/admin/migration?type=${encodeURIComponent(job.entity_logicalname)}&id=${job.id}` },
      { key: 'entity_logicalname', label: words.say('into'), value: job => types.label(job.entity_logicalname) },
      { key: 'status', label: words.say('state'), kind: 'status', value: job => words.status(job.status), tone: job => words.tone(job.status) },
      { key: 'staged', label: words.say('rows'), kind: 'number', value: job => job.counts.staged },
      { key: 'created_at', label: words.say('when'), kind: 'ago', note: job => words.person(job.created_by) },
    ];
  });
}
