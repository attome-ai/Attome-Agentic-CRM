import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';

import { type AccessReviewCampaign, AccessReviewsService, REVIEW_SCOPES, type ReviewScope } from './access-reviews.service';
import { ReviewWords } from './review-words';

/** Starts a review: its name, what it goes through and by when everything is decided. */
@Component({
  selector: 'xrm-new-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, RecordPickerComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal side testId="new-review" [open]="true" [heading]="'accessReviews.add' | translate" [lead]="'accessReviews.addLead' | translate" (closed)="closed.emit()">
      <form id="new-review" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'accessReviews.name' | translate }}</span>
          <input required maxlength="200" dir="auto" autocomplete="off" data-name [value]="name()" (input)="name.set($any($event.target).value)" /></label>
        <fieldset class="choice-cards"><legend>{{ 'accessReviews.what' | translate }}</legend>
          @for (one of scopes; track one) {
            <label><input type="radio" name="review-scope" [value]="one" [checked]="scope() === one" (change)="scope.set(one); on.set(null)" /><strong>{{ words.say('scopes.' + one) }}</strong><span class="hint">{{ words.say('scopeText.' + one) }}</span></label>
          }
        </fieldset>
        @switch (scope()) {
          @case ('role') {
            <div class="field"><label for="review-role">{{ 'accessReviews.role' | translate }}</label><xrm-record-picker required entity="role" inputId="review-role" testId="review-role" [(value)]="on" /></div>
          }
          @case ('team') {
            <div class="field"><label for="review-team">{{ 'accessReviews.team' | translate }}</label><xrm-record-picker required entity="team" inputId="review-team" testId="review-team" [(value)]="on" /></div>
          }
          @case ('entity_share') {
            <div class="field"><label for="review-type">{{ 'accessReviews.type' | translate }}</label><xrm-type-picker required inputId="review-type" testId="review-type" [(value)]="on" /></div>
          }
        }
        <label class="field"><span>{{ 'accessReviews.due' | translate }}</span>
          <input type="date" required data-due [min]="tomorrow" [value]="due()" (change)="due.set($any($event.target).value)" />
          <span class="hint">{{ 'accessReviews.dueHint' | translate }}</span></label>
        <base-outcome [work]="work" />
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="new-review" class="btn btn-primary" data-save [disabled]="work.busy() || !ready()">{{ 'accessReviews.start' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class NewReviewComponent {
  private readonly service = inject(AccessReviewsService);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(ReviewWords);
  readonly saved = output<AccessReviewCampaign>();
  readonly closed = output();

  protected readonly scopes = REVIEW_SCOPES;
  protected readonly tomorrow = addDays(this.format.today(), 1);
  protected readonly name = signal('');
  protected readonly scope = signal<ReviewScope>('role');
  /** The role, team or record type it is about. */
  protected readonly on = signal<string | null>(null);
  protected readonly due = signal(addDays(this.format.today(), 14));
  protected readonly work = pageWork();
  protected readonly ready = computed(() => !!this.name().trim() && !!this.due() && (this.scope() === 's2s_client' || this.scope() === 'agent' || !!this.on()));

  protected async save(): Promise<void> {
    // Everything can be decided through the chosen day.
    const [scope, on, due_date] = [this.scope(), this.on(), this.format.endOf(this.due())];
    if (!this.ready() || !due_date) return;
    const done = await this.work.run(this.service.start({
      name: this.name().trim(), scope, due_date,
      scope_role_id: scope === 'role' ? on : null, scope_team_id: scope === 'team' ? on : null, scope_entity: scope === 'entity_share' ? on : null,
    }));
    if (done) this.saved.emit(done.answer);
  }
}
