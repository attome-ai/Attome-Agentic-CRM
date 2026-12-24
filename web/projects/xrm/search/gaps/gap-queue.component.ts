import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import type { ListFilter } from '@attome/xrm';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { type GapTopic, KnowledgeService } from '../services/knowledge.service';

const STATES = ['open', 'addressed', 'dismissed', 'all'] as const;
const EACH = 50;
const ARTICLE = 'knowledge_data_item';

/** What the assistant was asked and could not answer: a list of articles to write. Empty is good news, and the page says so. */
@Component({
  selector: 'xrm-gap-queue',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DataTableComponent, MenuComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RecordPickerComponent, RouterLink, RowActionsDirective, TranslatePipe,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'knowledgeGaps.title' | translate" [lead]="'knowledgeGaps.lead' | translate" />
      @if (!answering()) { <base-outcome [work]="work" /> }
      <base-data-table testId="gaps" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="each" (turned)="page.set($event)"
                       [error]="found.error()" (retry)="reload()" [label]="'knowledgeGaps.title' | translate"
                       [emptyHeading]="'knowledgeGaps.none.' + shown() | translate" [emptyText]="shown() === 'open' ? ('knowledgeGaps.noneText' | translate) : ''">
        <div tableFilter class="seg" role="group" [attr.aria-label]="'knowledgeGaps.state' | translate">
          @for (one of states; track one) { <button type="button" [attr.data-state]="one" [attr.aria-pressed]="shown() === one" (click)="show(one)">{{ 'knowledgeGaps.states.' + one | translate }}</button> }
        </div>
        <ng-template [baseRowActions]="found.value()?.items" let-row>
          @if (row.status === 'open') {
            <a class="btn btn-sm" [attr.data-write]="row.id" [routerLink]="['/xrm/entity', article, 'form']" [queryParams]="{ title: row.normalized_phrase }">{{ 'knowledgeGaps.write' | translate }}</a>
            <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
              <button type="button" role="menuitem" [attr.data-answered]="row.id" (click)="choose(row)">{{ 'knowledgeGaps.choose' | translate }}</button>
              <button type="button" role="menuitem" [attr.data-dismiss]="row.id" (click)="settle(row, 'dismissed')">{{ 'knowledgeGaps.dismiss' | translate }}</button>
            </base-menu>
          } @else {
            <button type="button" class="btn btn-sm" [attr.data-reopen]="row.id" [disabled]="work.busy()" (click)="settle(row, 'open')">{{ 'knowledgeGaps.reopen' | translate }}</button>
          }
        </ng-template>
      </base-data-table>
    </section>

    @if (answering(); as gap) {
      <base-modal testId="gap-answer" [open]="true" [heading]="'knowledgeGaps.choose' | translate" [lead]="gap.normalized_phrase" (closed)="answering.set(null)">
        <form id="gap-answer" class="field-stack" (submit)="$event.preventDefault(); answered(gap)">
          <base-outcome [work]="work" />
          <div class="field"><label for="gap-article">{{ 'knowledgeGaps.article' | translate }}</label>
            <xrm-record-picker inputId="gap-article" testId="gap-article" required [entity]="article" [only]="published" [value]="chosen()" (valueChange)="chosen.set($event)" />
            <span class="hint">{{ 'knowledgeGaps.articleHint' | translate }}</span></div>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="answering.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="gap-answer" class="btn btn-primary" [disabled]="work.busy() || !chosen()">{{ 'knowledgeGaps.markAnswered' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class GapQueueComponent {
  private readonly knowledge = inject(KnowledgeService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly state = input<string>();

  protected readonly states = STATES;
  protected readonly each = EACH;
  protected readonly article = ARTICLE;
  /** Only a published article answers anybody. */
  protected readonly published: readonly ListFilter[] = [{ field: 'lifecycle', op: 'eq', value: 'published' }];
  protected readonly shown = computed(() => STATES.find(one => one === this.state()) ?? 'open');
  protected readonly page = linkedSignal<string, number>({ source: () => this.shown(), computation: () => 1 });
  private readonly turn = signal(0);
  protected readonly work = pageWork(() => this.reload());
  protected readonly found = answerTo(
    () => ({ state: this.shown(), page: this.page(), turn: this.turn() }),
    ({ state, page }) => this.knowledge.gaps(state === 'all' ? null : state, page, EACH),
  );

  protected readonly answering = signal<GapTopic | null>(null);
  protected readonly chosen = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<GapTopic>[]>(() => [
    { key: 'normalized_phrase', label: this.say('topic') },
    { key: 'hit_count', label: this.say('asked'), kind: 'number' },
    { key: 'last_seen_at', label: this.say('lastAsked'), kind: 'ago' },
    ...(this.shown() === 'open' ? [] : [
      {
        key: 'status', label: this.say('state'), kind: 'status', value: ({ status }) => this.say(`states.${status}`),
        tone: ({ status }) => ({ open: 'warning', addressed: 'good', dismissed: 'neutral' } as const)[status],
      } satisfies DataColumn<GapTopic>,
      { key: 'answer', label: this.say('answeredBy'), value: gap => this.answerOf(gap)?.name, link: gap => this.answerOf(gap)?.link ?? null } satisfies DataColumn<GapTopic>,
    ]),
  ]);

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(state: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { state: state === 'open' ? null : state }, queryParamsHandling: 'merge' });
  }

  protected choose(gap: GapTopic): void {
    this.work.clear();
    this.chosen.set(null);
    this.answering.set(gap);
  }

  protected async answered(gap: GapTopic): Promise<void> {
    const article = this.chosen();
    if (article && await this.work.run(this.knowledge.settle(gap.id, 'addressed', article), this.say('said.addressed'))) this.answering.set(null);
  }

  protected settle(gap: GapTopic, status: 'open' | 'dismissed'): void { void this.work.run(this.knowledge.settle(gap.id, status), this.say(`said.${status}`)); }

  /** The article or web page that answers it. */
  private answerOf({ addressed_item_ref: item, addressed_page_ref: page }: GapTopic): { name: string; link: string } | null {
    const [entity, id] = item ? [ARTICLE, item] : ['content_page', page];
    if (!id) return null;
    const name = this.names.record(entity, id);
    return { name: name === null ? this.lang.translate('names.record') : name || this.lang.translate('names.unnamed'), link: item ? `/xrm/entity/${ARTICLE}/form?id=${id}` : `/xrm/admin/content/pages/${id}` };
  }

  private say(key: string): string { return this.lang.translate(`knowledgeGaps.${key}`); }
}
