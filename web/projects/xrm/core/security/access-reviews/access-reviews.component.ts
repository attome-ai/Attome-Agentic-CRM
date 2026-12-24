import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, DueDayComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type AccessReviewCampaign, AccessReviewsService } from './access-reviews.service';
import { NewReviewComponent } from './new-review.component';
import { ReviewItemsComponent } from './review-items.component';
import { ReviewWords } from './review-words';

/** Reviews of who holds what; `?id=` opens one. */
@Component({
  selector: 'xrm-access-reviews',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, DueDayComponent, NewReviewComponent, PageHeaderComponent, ReviewItemsComponent, TranslatePipe],
  template: `
    @if (id(); as open) { <xrm-review-items [id]="open" (changed)="reload()" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'accessReviews.title' | translate" [lead]="'accessReviews.lead' | translate">
          @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'accessReviews.add' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="access-reviews" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'accessReviews.title' | translate"
                         [emptyHeading]="'accessReviews.none' | translate" [emptyText]="'accessReviews.noneText' | translate">
          <ng-template [baseCell]="found.value()" column="due_date" let-row><base-due-day [at]="format.lastDay(row.due_date)" [done]="!words.isOpen(row) || row.decided_count >= row.item_count" /></ng-template>
          <button emptyAction type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'accessReviews.add' | translate }}</button>
        </base-data-table>
      </section>
    }
    @if (adding()) { <xrm-new-review (saved)="show($event)" (closed)="adding.set(false)" /> }
  `,
})
export class AccessReviewsComponent {
  private readonly service = inject(AccessReviewsService);
  protected readonly format = inject(LocalFormat);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly words = inject(ReviewWords);

  readonly id = input<string>();

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.listCampaigns());
  protected readonly adding = signal(false);

  protected readonly columns = computed<DataColumn<AccessReviewCampaign>[]>(() => {
    const { words, format } = this;
    return [
      { key: 'name', label: words.say('name'), link: review => `/xrm/admin/security/access-reviews?id=${review.id}`, note: review => words.covers(review) },
      { key: 'due_date', label: words.say('due') },
      { key: 'decided_count', label: words.say('decided'), kind: 'number', written: review => words.say('progress', { done: format.number(review.decided_count), all: format.number(review.item_count) }) },
      { key: 'status', label: words.say('state.label'), kind: 'status', value: review => words.say(words.isOpen(review) ? 'running' : 'over'), tone: review => (words.isOpen(review) ? 'info' : 'neutral'), choose: words.say('state.every') },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(review: AccessReviewCampaign): void {
    this.adding.set(false);
    this.reload();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id: review.id }, queryParamsHandling: 'merge' });
  }
}
