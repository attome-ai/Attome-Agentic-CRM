import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { type ApiComponents, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

type BotAnalytics = ApiComponents['schemas']['BotAnalytics'];

/** How far back one may look, in days. */
const PERIODS = [7, 30] as const;
const REASONS = new Set(['user_requested', 'step_limit_reached', 'low_confidence', 'refusal']);
const DAY = 86_400_000;

/** How the assistant's conversations of the last days went. */
@Component({
  selector: 'xrm-ai-conversations',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header">
      <h2>{{ 'aiAnalytics.title' | translate }}</h2>
      <div class="seg" role="group" [attr.aria-label]="'aiAnalytics.window' | translate">
        @for (one of periods; track one) { <button type="button" [attr.data-days]="one" [attr.aria-pressed]="days() === one" (click)="days.set(one)">{{ 'aiAnalytics.lastDays' | translate: { days: one } }}</button> }
      </div>
    </div>
    @if (figures(); as list) {
      <div class="figures" data-figures [attr.aria-busy]="found.loading()">
        @for (one of list; track one.key) {
          <div class="figure" [attr.data-figure]="one.key"><span class="figure-name">{{ 'aiAnalytics.' + one.key | translate }}</span><span class="figure-value">{{ one.value }}</span></div>
        }
      </div>
      @if (reasons().length) {
        <section class="card" data-reasons>
          <h3>{{ 'aiAnalytics.why' | translate }}</h3>
          <dl class="facts">@for (one of reasons(); track one.reason) { <dt>{{ 'aiAnalytics.reasons.' + one.reason | translate }}</dt><dd>{{ one.count }}</dd> }</dl>
        </section>
      }
    } @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
    @else { <base-message kind="loading" [rows]="2" /> }
  `,
  styles: '.section-header { margin: 0; }',
})
export class AiConversationsComponent {
  private readonly sdk = inject(SdkService);
  private readonly format = inject(LocalFormat);

  protected readonly periods = PERIODS;
  protected readonly days = signal<(typeof PERIODS)[number]>(7);
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ days: this.days(), turn: this.turn() }), ({ days }) => {
    const now = Date.now();
    return this.sdk.get<BotAnalytics>('/api/v1/admin/ai/bot-analytics', { query: { from: new Date(now - days * DAY).toISOString(), to: new Date(now).toISOString() } });
  });

  protected readonly figures = computed(() => {
    const all = this.found.value();
    if (!all) return null;
    const { turns, tool_calls, deflection, handoffs, feedback } = all;
    const n = (value: number) => this.format.number(value);
    const share = (value: number | null | undefined) => (value === null || value === undefined ? '—' : this.format.percent(value));
    return [
      { key: 'turns', value: n(turns.started) }, { key: 'completed', value: share(turns.completion_rate) }, { key: 'awaiting', value: n(turns.awaiting) },
      { key: 'cancelled', value: n(turns.cancelled) }, { key: 'failed', value: n(turns.failed) }, { key: 'toolCalls', value: n(tool_calls.total.proposed) },
      { key: 'deflected', value: share(deflection.deflection_rate) }, { key: 'handoffs', value: n(handoffs.total) },
      { key: 'liked', value: share(feedback.up_rate) }, { key: 'rated', value: share(feedback.coverage) },
    ];
  });

  /** Why conversations went to a person, the most frequent first. */
  protected readonly reasons = computed(() => {
    const counts = new Map<string, number>();
    for (const [reason, count] of Object.entries(this.found.value()?.handoffs.by_reason ?? {})) {
      const known = REASONS.has(reason) ? reason : 'unknown';
      if (count) counts.set(known, (counts.get(known) ?? 0) + count);
    }
    return [...counts].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count: this.format.number(count) }));
  });
}
