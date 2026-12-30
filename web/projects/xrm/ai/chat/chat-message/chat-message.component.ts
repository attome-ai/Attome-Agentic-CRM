import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { answerOf } from '../answer/answer';
import { AnswerComponent } from '../answer/answer.component';
import { saidAbout } from '../record-context';
import type { CitationView, MessageView, ToolCallView, Vote } from '../services/chat.service';

/** How a turn can end that a person is told about; after `completed` the answer speaks for itself. */
const ENDS: ReadonlySet<string> = new Set([
  'max_steps', 'budget_exceeded', 'session_revoked', 'kill_switch', 'privilege_revoked', 'invalid_tool_call',
  'model_failure', 'tool_failure', 'protocol_error', 'cancelled',
]);

/**
 * One message of a conversation.
 *
 * **What the model wrote is not trusted.** It is shown as plain text, never as
 * markup, and never read for links: a source exists only when the server's
 * `citations[]` carries it, which it builds from what the turn really looked
 * up (row A-56). `[E1]` typed by a model stays text.
 */
@Component({
  selector: 'attome-ai-chat-message',
  standalone: true,
  imports: [AnswerComponent, RecordNameComponent, RouterLink, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './chat-message.component.css',
  templateUrl: './chat-message.component.html',
})
export class ChatMessageComponent {
  private readonly format = inject(LocalFormat);

  readonly message = input.required<MessageView>();
  /** The actions of the message's turn. */
  readonly calls = input<readonly ToolCallView[]>([]);
  /** How long the person waited for this answer, when the panel measured it. */
  readonly latencyMs = input<number | undefined>(undefined);
  /** Whether the answer helped (C10-B). The panel records it. */
  readonly voted = output<Vote>();

  protected readonly votes = [{ id: 'up', icon: 'las la-thumbs-up' }, { id: 'down', icon: 'las la-thumbs-down' }] as const;
  /** Where a source is read. */
  protected readonly article = entityFormRoute('knowledge_data_item');

  protected readonly said = computed(() => saidAbout(this.message().content));
  /** What an action handed back, when it can be drawn (N1-T3). */
  protected readonly answer = computed(() => (this.message().role === 'tool' ? answerOf(this.message().content) : null));
  /** The message a turn ends with: it says how it ended, what it rests on and what made it. */
  readonly isTurnFinal = computed(() => this.message().role === 'assistant' && this.message().terminal_state != null);
  protected readonly stopped = computed(() => { const end = this.message().terminal_state; return end && ENDS.has(end) ? end : null; });
  /** Only a finished answer can be judged. */
  protected readonly rateable = computed(() => this.message().terminal_state === 'completed');
  protected readonly made = computed(() => {
    const { model_id, prompt_version } = this.message();
    const waited = this.latencyMs();
    return [
      { id: 'model', text: model_id ?? '' },
      { id: 'promptVersion', text: prompt_version ?? '' },
      { id: 'latency', text: waited === undefined ? '' : this.format.number(waited / 1000, { style: 'unit', unit: 'second', maximumFractionDigits: 1 }) },
    ].filter(({ text }) => text);
  });

  protected cast(vote: Vote): void {
    if (this.message().feedback !== vote) this.voted.emit(vote);
  }

  protected place(source: CitationView): string {
    return source.heading_path.join(' › ');
  }
}
