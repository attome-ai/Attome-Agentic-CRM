import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { SlaBadgeKind, TicketClock, slaBadgeState } from '../sla-status';

const LOOK: Record<SlaBadgeKind, { icon: string; tone: Tone | null }> = {
  due:               { icon: 'las la-clock', tone: 'info' },
  warning:           { icon: 'las la-exclamation-circle', tone: 'warning' },
  overdue:           { icon: 'las la-exclamation-triangle', tone: 'danger' },
  breached:          { icon: 'las la-exclamation-triangle', tone: 'danger' },
  paused:            { icon: 'las la-stopwatch', tone: null },
  resolved:          { icon: 'las la-check-circle', tone: 'good' },
  resolved_breached: { icon: 'las la-check-circle', tone: 'warning' },
  not_calculated:    { icon: 'las la-question-circle', tone: null },
};

/** How often the time left is worked out again while it is on screen. */
export const SLA_BADGE_TICK_MS = 60_000;

/**
 * A ticket's time target as one mark: "3 hrs 20 mins left", "Late by 2 days",
 * "Clock paused", "Solved in time". Nothing for a ticket without a target. It
 * reads the saved ticket, not what is being typed: the server works the due
 * time out.
 */
@Component({
  selector: 'xrm-sla-badge',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (mark(); as shown) {
      <span class="chip" data-testid="sla-badge" [attr.data-kind]="shown.kind" [attr.data-tone]="shown.tone" [attr.title]="shown.more">
        <i [class]="shown.icon" aria-hidden="true"></i>{{ shown.text }}
      </span>
    }
  `,
  styles: [`:host { display: contents; }`],
})
export class SlaBadgeComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The ticket's saved values; `null` while it loads. */
  readonly ticket = input<Readonly<Record<string, unknown>> | null>(null);
  /** Its clock, where the page has read it. */
  readonly clock = input<TicketClock | null>(null);

  private readonly now = signal(Date.now());
  private readonly state = computed(() => slaBadgeState(this.ticket(), this.now(), this.clock()));

  protected readonly mark = computed(() => {
    const state = this.state();
    if (!state) return null;
    const due = state.dueAt && this.lang.translate('serviceSla.badge.dueAt', { when: this.format.moment(state.dueAt) });
    return { kind: state.kind, ...LOOK[state.kind], text: this.text(state.kind, state.dueAt), more: this.why(state.kind, state.reason) ?? due };
  });

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), SLA_BADGE_TICK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private text(kind: SlaBadgeKind, dueAt: Date | null): string {
    const left = dueAt ? dueAt.getTime() - this.now() : 0;
    switch (kind) {
      case 'due':
      case 'warning':           return this.lang.translate('serviceSla.badge.left', { time: this.format.duration(left) });
      case 'overdue':
      case 'breached':          return left < 0
        ? this.lang.translate('serviceSla.badge.lateBy', { time: this.format.duration(left) })
        : this.lang.translate('serviceSla.badge.late');
      case 'paused':            return this.lang.translate('serviceSla.badge.paused');
      case 'resolved':          return this.lang.translate('serviceSla.badge.solvedInTime');
      case 'resolved_breached': return this.lang.translate('serviceSla.badge.solvedLate');
      case 'not_calculated':    return this.lang.translate('serviceSla.badge.noDueTime');
    }
  }

  private why(kind: SlaBadgeKind, reason: string | null): string | null {
    if (!reason) return null;
    return this.lang.translate(kind === 'paused' ? `serviceSla.pauseReasons.${reason}` : `serviceSla.reason.${reason}`);
  }
}
