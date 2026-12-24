import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LangService } from '@attome/base';

const WORDS = {
  day: { back: 'ui.previousDay', on: 'ui.nextDay', now: 'ui.today' },
  week: { back: 'ui.previousWeek', on: 'ui.nextWeek', now: 'ui.thisWeek' },
  month: { back: 'ui.previousMonth', on: 'ui.nextMonth', now: 'ui.today' },
} as const;

/**
 * What stands above anything that shows one stretch of time: back, its name,
 * on, and back to now. What else belongs in that row goes inside:
 * `<base-period-bar unit="week" [heading]="format.days(from(), to())" [current]="thisWeek()" (moved)="shift($event)" (now)="toNow()" />`.
 */
@Component({
  selector: 'base-period-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'period-bar', '[attr.data-unit]': 'unit()' },
  template: `
    <button type="button" class="icon-btn" data-testid="period-back" [attr.aria-label]="lang.translate(words().back)" (click)="moved.emit(-1)">
      <i class="las la-angle-left flip-rtl" aria-hidden="true"></i>
    </button>
    <h2 class="period-name" aria-live="polite" data-testid="period-name">{{ heading() }}</h2>
    <button type="button" class="icon-btn" data-testid="period-on" [attr.aria-label]="lang.translate(words().on)" (click)="moved.emit(1)">
      <i class="las la-angle-right flip-rtl" aria-hidden="true"></i>
    </button>
    <button type="button" class="btn btn-sm" data-testid="period-now" [disabled]="current()" (click)="now.emit()">{{ lang.translate(words().now) }}</button>
    @if (loading()) { <i class="las la-circle-notch spin" role="img" [attr.aria-label]="lang.translate('ui.loading')"></i> }
    <ng-content />
  `,
})
export class PeriodBarComponent {
  protected readonly lang = inject(LangService);

  readonly unit = input<keyof typeof WORDS>('week');
  /** The stretch shown, in words. */
  readonly heading = input.required<string>();
  /** Now is on screen already. */
  readonly current = input(false);
  readonly loading = input(false);
  /** One step back (-1) or on (1). */
  readonly moved = output<number>();
  readonly now = output<void>();

  protected readonly words = computed(() => WORDS[this.unit()]);
}
