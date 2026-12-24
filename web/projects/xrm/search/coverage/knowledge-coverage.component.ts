import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AgoPipe, LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { type CollectionCoverage, KnowledgeService } from '../services/knowledge.service';

const EACH = 100;

/** What each knowledge source holds, and how much of it search can find by now. Every figure is counted, none is guessed. */
@Component({
  selector: 'xrm-knowledge-coverage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, DataTableComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'knowledgeCoverage.title' | translate" [lead]="'knowledgeCoverage.lead' | translate">
        @if (adds() && found.value()?.items?.length) { <a class="btn btn-primary" data-new routerLink="/xrm/entity/knowledge_data_source/form">{{ 'knowledgeCoverage.add' | translate }}</a> }
      </base-page-header>
      @if (indexer.value(); as index) {
        <dl class="card facts" data-testid="indexer">
          <dt>{{ 'knowledgeCoverage.indexed' | translate }}</dt>
          <dd>{{ index.drain_last_advanced_at ? (index.drain_last_advanced_at | ago) : ('knowledgeCoverage.neverRan' | translate) }}</dd>
          <dt>{{ 'knowledgeCoverage.byMeaning' | translate }}</dt>
          <dd>@if (index.embedding_model) { {{ 'knowledgeCoverage.withModel' | translate }} <code>{{ index.embedding_model }}</code> } @else { {{ 'knowledgeCoverage.noModel' | translate }} }</dd>
        </dl>
      }
      <base-data-table testId="coverage" rowKey="collection_id" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="each" (turned)="page.set($event)"
                       [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'knowledgeCoverage.title' | translate"
                       [emptyHeading]="'knowledgeCoverage.none' | translate" [emptyText]="'knowledgeCoverage.noneText' | translate">
        @if (adds()) { <a emptyAction class="btn btn-primary" data-new routerLink="/xrm/entity/knowledge_data_source/form">{{ 'knowledgeCoverage.add' | translate }}</a> }
      </base-data-table>
    </section>
  `,
})
export class KnowledgeCoverageComponent {
  private readonly knowledge = inject(KnowledgeService);
  private readonly access = inject(AccessService);
  private readonly lang = inject(LangService);

  protected readonly each = EACH;
  protected readonly page = signal(1);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ page: this.page(), turn: this.turn() }), ({ page }) => this.knowledge.coverage(page, EACH));
  protected readonly indexer = answerTo(() => this.turn() + 1, () => this.knowledge.indexer());
  protected readonly adds = computed(() => this.access.hasPrivilege('knowledge_data_source.create'));

  protected readonly columns = computed<DataColumn<CollectionCoverage>[]>(() => {
    // Without a model no part waits for its meaning, so the column would only say nothing.
    const byMeaning = !!this.indexer.value()?.embedding_model;
    return [
      { key: 'name', label: this.say('source'), value: ({ name }) => name || this.lang.translate('names.unnamed'), link: one => `/xrm/entity/knowledge_data_source/form?id=${one.collection_id}` },
      { key: 'items_published', label: this.say('published'), kind: 'number' },
      { key: 'items_draft', label: this.say('drafts'), kind: 'number', link: one => (one.items_draft ? '/xrm/admin/knowledge/drafts' : null) },
      { key: 'items_expired', label: this.say('expired'), kind: 'number' },
      { key: 'chunks', label: this.say('parts'), kind: 'number' },
      ...(byMeaning ? [{ key: 'embedding_backlog', label: this.say('waiting'), kind: 'number' } satisfies DataColumn<CollectionCoverage>] : []),
      { key: 'last_indexed_at', label: this.say('lastIndexed'), kind: 'ago' },
    ];
  });

  private say(key: string): string { return this.lang.translate(`knowledgeCoverage.${key}`); }
}
