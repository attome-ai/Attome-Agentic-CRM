import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';

/** Why a list is empty, which decides what it offers. */
export type EmptyReason = 'filtered' | 'none';

/** What an empty list says, with one thing to do: take the conditions away, or add the first record (AK4-T1). */
@Component({
  selector: 'xrm-empty-state',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  host: { 'data-testid': 'empty-state', '[attr.data-reason]': 'reason()' },
  template: `
    <base-message kind="empty" [icon]="reason() === 'filtered' ? 'las la-search' : 'las la-inbox'" [heading]="words() + 'Title' | translate" [text]="hint() | translate">
      @if (reason() === 'filtered') {
        <button type="button" class="btn" data-empty-action="clear" (click)="clearFilters.emit()">{{ 'emptyState.clearFilters' | translate }}</button>
      } @else if (canCreate()) {
        <button type="button" class="btn" data-empty-action="create" (click)="create.emit()">
          <i class="las la-plus" aria-hidden="true"></i>{{ 'emptyState.createFirst' | translate }}
        </button>
      }
    </base-message>
  `,
  styles: ':host { display: block; }',
})
export class EmptyStateComponent {
  readonly reason = input<EmptyReason>('none');
  readonly canCreate = input(false);
  readonly create = output<void>();
  readonly clearFilters = output<void>();

  protected readonly words = computed(() => (this.reason() === 'filtered' ? 'emptyState.filtered' : 'emptyState.none'));
  protected readonly hint = computed(() => (this.reason() === 'none' && this.canCreate() ? 'emptyState.noneHintCreate' : `${this.words()}Hint`));
}
