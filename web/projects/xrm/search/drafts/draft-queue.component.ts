import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { map, switchMap } from 'rxjs';

const ARTICLE = 'knowledge_data_item';
/** The most drafts read at once; the oldest beyond them come up as the others are dealt with. */
const MOST = 200;

interface Draft { id: string; title: string; source: string | null; changed: string }

/**
 * Articles that wait to be read before they are published. A draft is found by
 * nobody. Publishing and deleting are ordinary writes of the article, so
 * whoever may not change it is told so by the server.
 */
@Component({
  selector: 'xrm-knowledge-draft-queue',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'knowledgeDrafts.title' | translate" [lead]="'knowledgeDrafts.lead' | translate" />
      <base-outcome [work]="work" />
      <base-data-table testId="drafts" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'knowledgeDrafts.title' | translate"
                       [emptyHeading]="'knowledgeDrafts.none' | translate" [emptyText]="'knowledgeDrafts.noneText' | translate">
        <ng-template [baseRowActions]="found.value()" let-row>
          <button type="button" class="btn btn-sm" [attr.data-publish]="row.id" [disabled]="work.busy()" (click)="publish(row)">{{ 'knowledgeDrafts.publish' | translate }}</button>
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
            <button type="button" role="menuitem" class="danger" [attr.data-delete]="row.id" (click)="remove(row)">{{ 'knowledgeDrafts.delete' | translate }}</button>
          </base-menu>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class DraftQueueComponent {
  private readonly entities = inject(EntityService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.reload());
  protected readonly found = answerTo(() => this.turn() + 1, () => this.entities.list(ARTICLE, {
    filters: [{ field: 'lifecycle', op: 'eq', value: 'draft' }], limit: MOST, sorts: [{ field: 'modified_at', dir: 'desc' }],
  }).pipe(map(({ data }) => data.map(({ id, data: row, lookups, updated_at }): Draft => ({
    id, title: String(row['title'] ?? '').trim() || this.lang.translate('names.unnamed'), source: lookups?.['data_source_ref']?.name ?? null, changed: updated_at,
  })))));

  protected readonly columns = computed<DataColumn<Draft>[]>(() => [
    { key: 'title', label: this.say('article'), link: ({ id }) => `/xrm/entity/${ARTICLE}/form?id=${id}` },
    { key: 'source', label: this.say('source') },
    { key: 'changed', label: this.say('changed'), kind: 'ago' },
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** The article is read first: only its newest version may be changed. */
  protected publish({ id, title }: Draft): void {
    void this.work.run(
      this.entities.get(ARTICLE, id).pipe(switchMap(article => this.entities.update(ARTICLE, id, { lifecycle: 'published' }, article.row_version))),
      this.lang.translate('knowledgeDrafts.published', { title }),
    );
  }

  protected async remove({ id, title }: Draft): Promise<void> {
    const sure = await this.dialogs.confirm({ title: this.say('deleteAsk'), message: this.lang.translate('knowledgeDrafts.deleteText', { title }), confirmText: this.say('delete'), variant: 'danger' });
    if (sure) await this.work.run(this.entities.delete(ARTICLE, id), this.lang.translate('knowledgeDrafts.deleted', { title }));
  }

  private say(key: string): string { return this.lang.translate(`knowledgeDrafts.${key}`); }
}
