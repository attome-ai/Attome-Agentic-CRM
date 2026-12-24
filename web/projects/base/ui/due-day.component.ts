import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input } from '@angular/core';
import { DayPipe } from '@attome/base';
import { StatusComponent } from './status.component';

/** The day something has to be done by, and a word when that day has passed. */
@Component({
  selector: 'base-due-day',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, StatusComponent],
  template: `@if (at(); as due) { {{ due | day }} @if (late()) { <base-status state="overdue" tone="warning" /> } } @else { — }`,
  styles: ':host { display: inline-flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; }',
})
export class DueDayComponent {
  readonly at = input.required<string | null | undefined>();
  /** Nobody waits for it any more. */
  readonly done = input(false, { transform: booleanAttribute });
  protected readonly late = computed(() => { const due = this.at(); return !!due && !this.done() && Date.parse(due) < Date.now(); });
}
