import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';
import type { Observable } from 'rxjs';

/** One piece of work behind a figure: a record, or a talk with the agent. */
export interface PieceOfWork {
  id: string;
  at: string;
  entity: string | null;
  record: string | null;
  tokens?: number | null;
}

/** Some of them, and where the next ones begin. */
export interface PiecesOfWork {
  items: PieceOfWork[];
  next: string | null;
}

/** What to show, and how to ask for it. */
export interface Behind {
  heading: string;
  ask: (from: string | null) => Observable<PiecesOfWork>;
}

/** What stands behind a figure, at the side: the records that were worked on. */
@Component({
  selector: 'xrm-ai-behind',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal side testId="behind" [open]="true" [heading]="what().heading" (closed)="closed.emit()">
      <base-outcome [work]="work" />
      <base-data-table testId="behind-rows" [searchable]="false" [columns]="columns()" [rows]="rows()" [error]="first.error()" [label]="what().heading" [emptyHeading]="'aiBehind.none' | translate" />
      @if (next(); as from) { <button type="button" class="btn" data-more [disabled]="work.busy()" (click)="more(from)">{{ 'aiBehind.more' | translate }}</button> }
    </base-modal>
  `,
})
export class AiBehindComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);

  readonly what = input.required<Behind>();
  readonly closed = output<void>();

  protected readonly work = pageWork();
  protected readonly first = answerTo(() => this.what(), what => what.ask(null));
  protected readonly rows = linkedSignal(() => this.first.value()?.items);
  protected readonly next = linkedSignal(() => this.first.value()?.next ?? null);
  protected readonly columns = computed<DataColumn<PieceOfWork>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiBehind.${key}`);
    const counted = this.rows()?.some(row => typeof row.tokens === 'number');
    const all: DataColumn<PieceOfWork>[] = [
      {
        key: 'record', label: say('record'), sortable: false,
        value: row => (row.entity && row.record ? this.names.record(row.entity, row.record) || this.lang.translate('names.unnamed') : say('talk')),
        note: row => (row.entity ? this.types.label(row.entity) : ''),
        link: row => (row.entity && row.record ? `/xrm/entity/${row.entity}/form?id=${row.record}` : ''),
      },
      { key: 'at', label: say('at'), kind: 'moment' },
    ];
    return counted ? [...all, { key: 'tokens', label: say('tokens'), kind: 'number', written: row => (typeof row.tokens === 'number' ? this.format.number(row.tokens) : '—') }] : all;
  });

  protected async more(from: string): Promise<void> {
    const got = await this.work.run(this.what().ask(from));
    if (!got) return;
    this.rows.update(rows => [...(rows ?? []), ...got.answer.items]);
    this.next.set(got.answer.next);
  }
}
