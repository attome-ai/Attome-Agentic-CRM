import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService } from '@attome/base';

export type Tone = 'neutral' | 'info' | 'good' | 'warning' | 'danger' | 'accent';

const ICONS: Record<Tone, string> = {
  neutral: '',
  info: 'las la-info-circle',
  good: 'las la-check',
  warning: 'las la-clock',
  danger: 'las la-exclamation-circle',
  accent: 'las la-circle',
};

/**
 * The tone a state's name usually has, for states that arrive as a word
 * ("active", "failed", "past_due") with no tone of their own.
 */
export function statusTone(state: string | null | undefined): Tone {
  const word = (state ?? '').toLowerCase().replace(/[\s-]+/g, '_');
  if (/^(active|enabled|on|ok|healthy|ready|done|completed?|paid|approved|accepted|won|published|verified|passed|pass|succeeded|success|delivered|resolved|signed|live|up|granted|met|applied|connected|valid|good|current|available|fresh|fulfilled|kept|cleared|on_track|opened|clicked)$/.test(word)) return 'good';
  if (/^(failed|failure|error|errored|overdue|past_due|rejected|declined|denied|lost|breached|critical|down|blocked|expired|revoked|broken|dead|unhealthy|invalid|cancelled|canceled|danger|unavailable|exhausted|over|off_track|invalidated|missed|bounced|suppressed)$/.test(word)) return 'danger';
  if (/^(warning|warn|due_soon|at_risk|degraded|pending|waiting|paused|on_hold|hold|held|stale|needs_review|review|partial|partially_paid|draining|expiring|escalated|late|high|waiting_on_customer|awaiting_approval|pending_approval|approval_pending|half_open|stopping|retrying)$/.test(word)) return 'warning';
  if (/^(sent|open|new|in_progress|running|processing|scheduled|submitted|queued|planned|started|issued|in_transit|out_for_delivery|assigned|qualified|executing|publishing|sending|syncing|fulfilling|in_review|under_review|investigating|monitoring)$/.test(word)) return 'info';
  return 'neutral';
}

/** A state's word in the reader's language: `in_progress` is "In progress". */
export function stateText(lang: Pick<LangService, 'translate'>, state: string | null | undefined): string {
  const written = (state ?? '').trim();
  if (!written) return '';
  // A page's own words ("Not set", "غير محدد") are not a state's code.
  if (!/^[\w\s-]+$/.test(written) || (/\s/.test(written) && written !== written.toLowerCase())) return written;
  const key = `states.${written.toLowerCase().replace(/[\s-]+/g, '_')}`;
  const known = lang.translate(key);
  if (known && known !== key) return known;
  const words = written.replace(/_+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A state: always its colour, its icon and its word together. Give it the
 * state as the server names it, or a `label` (and `tone`) of its own.
 */
@Component({
  selector: 'base-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'status-host' },
  template: `
    <span class="chip" [attr.data-tone]="shownTone()">
      @if (shownIcon(); as glyph) { <i [class]="glyph" aria-hidden="true"></i> }
      {{ text() }}
    </span>
  `,
})
export class StatusComponent {
  private readonly lang = inject(LangService);
  readonly state = input<string | null | undefined>();
  readonly label = input('');
  readonly tone = input<Tone | null>(null);
  readonly icon = input('');
  protected readonly text = computed(() => this.label() || stateText(this.lang, this.state()));
  protected readonly shownTone = computed(() => this.tone() ?? statusTone(this.state()));
  protected readonly shownIcon = computed(() => this.icon() || ICONS[this.shownTone()]);
}
