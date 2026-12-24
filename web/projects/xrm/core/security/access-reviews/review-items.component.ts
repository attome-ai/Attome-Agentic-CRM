import { ChangeDetectionStrategy, Component, Injector, computed, inject, input, output, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { AuthService, TranslatePipe, saveFile } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, pageWork, RowActionsDirective, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { filter, firstValueFrom } from 'rxjs';

import { type AccessReviewDecision, type AccessReviewItem, AccessReviewsService, evidenceCsv } from './access-reviews.service';
import { ReviewWords } from './review-words';

/** One review: who holds the access, and for each of them whether it stays. */
@Component({
  selector: 'xrm-review-items',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (review.error(); as text) {
        <base-page-header [heading]="'accessReviews.title' | translate" [crumb]="'accessReviews.title' | translate" crumbLink="/xrm/admin/security/access-reviews" />
        <base-message kind="error" [text]="text" (retry)="reload()" />
      } @else if (review.value(); as now) {
        <base-page-header [heading]="now.name" [lead]="words.covers(now)" [crumb]="'accessReviews.title' | translate" crumbLink="/xrm/admin/security/access-reviews">
          <base-status titleNote [tone]="words.isOpen(now) ? 'info' : 'neutral'" [label]="words.say(words.isOpen(now) ? 'running' : 'over')" />
          <button type="button" class="btn" data-evidence [disabled]="!items.value()?.length || saving()" (click)="download()">{{ 'accessReviews.evidence' | translate }}</button>
        </base-page-header>
        <base-outcome [work]="work" />
        <base-data-table testId="review-items" [columns]="columns()" [rows]="shown()" [error]="items.error()" (retry)="reload()" [label]="now.name"
                         [emptyHeading]="(mine() ? 'accessReviews.noneMine' : 'accessReviews.noItems') | translate">
          <label tableFilter class="checkbox-row"><input type="checkbox" data-mine [checked]="mine()" (change)="mine.set($any($event.target).checked)" />{{ 'accessReviews.mineOnly' | translate }}</label>
          <ng-template [baseRowActions]="shown()" let-row>
            @if (!row.decision && words.isOpen(now)) {
              @if (row.subject_user_id === me) { <span class="cell-muted">{{ 'accessReviews.own' | translate }}</span> }
              @else {
                <button type="button" class="btn btn-sm" [attr.data-keep]="row.id" [disabled]="work.busy()" (click)="decide(row, 'keep')">{{ 'accessReviews.keep' | translate }}</button>
                <button type="button" class="btn-text" [attr.data-take]="row.id" [disabled]="work.busy()" (click)="taking.set(row)">{{ 'accessReviews.take' | translate }}</button>
              }
            }
          </ng-template>
        </base-data-table>
      } @else { <base-message kind="loading" /> }
    </section>
    @if (taking(); as row) {
      <base-modal testId="take-away" [open]="true" [heading]="words.say('takeFrom', { name: nameOf(row.subject_user_id) })" [lead]="'accessReviews.takeLead' | translate" (closed)="taking.set(null)">
        <form id="take-away" class="field-stack" (submit)="$event.preventDefault(); decide(row, 'revoke', $any($event.target).elements.reason.value)">
          <label class="field"><span>{{ 'accessReviews.reason' | translate }}</span><textarea name="reason" rows="3" maxlength="1000" dir="auto" data-reason></textarea>
            <span class="hint">{{ 'accessReviews.reasonHint' | translate }}</span></label>
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="taking.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="take-away" class="btn btn-danger-fill" data-take-now [disabled]="work.busy()">{{ 'accessReviews.take' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
})
export class ReviewItemsComponent {
  private readonly service = inject(AccessReviewsService);
  private readonly names = inject(RecordNames);
  private readonly injector = inject(Injector);
  protected readonly words = inject(ReviewWords);
  protected readonly me = inject(AuthService).userId();

  readonly id = input.required<string>();
  /** Something was decided, so the list of reviews is out of date. */
  readonly changed = output();

  private readonly turn = signal(0);
  protected readonly review = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.read(id));
  protected readonly items = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.listItems(id));
  protected readonly work = pageWork(() => { this.reload(); this.changed.emit(); });
  protected readonly mine = signal(false);
  protected readonly shown = computed(() => {
    const [items, mine] = [this.items.value(), this.mine()];
    return mine ? items?.filter(item => !!item.reviewer_user_id && item.reviewer_user_id === this.me) : items;
  });
  protected readonly taking = signal<AccessReviewItem | null>(null);
  protected readonly saving = signal(false);

  protected readonly columns = computed<DataColumn<AccessReviewItem>[]>(() => {
    const { words } = this;
    const state = ({ decision }: AccessReviewItem) => (decision === 'keep' ? 'kept' : decision === 'revoke' ? 'taken' : 'open');
    return [
      { key: 'person', label: words.say('person'), value: item => this.nameOf(item.subject_user_id), link: item => `/xrm/entity/user_account/form?id=${item.subject_user_id}` },
      { key: 'reviewer', label: words.say('reviewer'), value: item => (item.reviewer_user_id ? this.nameOf(item.reviewer_user_id) : null) },
      {
        key: 'decision', label: words.say('decision'), kind: 'status', value: item => words.say(`state.${state(item)}`), choose: words.say('state.every'),
        tone: item => (state(item) === 'kept' ? 'good' : state(item) === 'taken' ? 'neutral' : 'warning'), note: item => item.decision_reason,
      },
      { key: 'decided_at', label: words.say('decidedAt'), kind: 'day' },
    ];
  });

  protected nameOf(id: string): string { return this.names.record(PERSON, id) || (this.names.record(PERSON, id) === undefined ? '…' : this.words.say('somebody')); }
  private reload(): void { this.turn.update(turn => turn + 1); }

  protected async decide(item: AccessReviewItem, decision: AccessReviewDecision, reason = ''): Promise<void> {
    const name = this.nameOf(item.subject_user_id);
    this.taking.set(null);
    await this.work.run(this.service.decide(this.id(), item.id, decision, reason), this.words.say(decision === 'keep' ? 'keptNow' : 'takenNow', { name }));
  }

  /** Saves the review as a file, once everybody in it has a name. */
  protected async download(): Promise<void> {
    const [review, items] = [this.review.value(), this.items.value()];
    if (!review || !items || this.saving()) return;
    this.saving.set(true);
    const people = [...new Set(items.flatMap(item => [item.subject_user_id, item.reviewer_user_id, item.decided_by]).filter(id => !!id))] as string[];
    const known = computed(() => people.every(id => this.names.record(PERSON, id) !== undefined));
    await firstValueFrom(toObservable(known, { injector: this.injector }).pipe(filter(Boolean)));
    saveFile(`${review.name}.csv`, evidenceCsv(review, items, id => this.names.record(PERSON, id) ?? ''), 'text/csv;charset=utf-8');
    this.saving.set(false);
  }
}
