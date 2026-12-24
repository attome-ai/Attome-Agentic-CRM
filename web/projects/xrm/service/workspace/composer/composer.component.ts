import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';

/** A reply template suggested for the record (G6-T3, `Suggestion`). */
export interface ReplyTemplate {
  id: string;
  name: string;
  folder: string | null;
  reply: string;
}

export type ComposerChannel = 'email' | 'note';

/** What is being written for one case and has not been sent. */
export interface Draft {
  channel: ComposerChannel;
  /** Null until a person changes it: then it is the customer's address. */
  to: string | null;
  /** Null until a person changes it: then an email is about the case itself. */
  subject: string | null;
  body: string;
}

export const NOTHING_WRITTEN: Draft = { channel: 'email', to: null, subject: null, body: '' };

/** The `/query` being typed at the start of a line, or null. Pure. */
export function slashQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const lineStart = before.lastIndexOf('\n') + 1;
  const line = before.slice(lineStart);
  if (!line.startsWith('/') || /\s/.test(line)) return null;
  return { start: lineStart, query: line.slice(1).toLowerCase() };
}

/** Templates whose name (or folder/name) contains the query. Pure. */
export function matchTemplates(templates: ReplyTemplate[], query: string): ReplyTemplate[] {
  const q = query.trim().toLowerCase();
  return templates
    .filter(t => !q || t.name.toLowerCase().includes(q) || (t.folder ?? '').toLowerCase().includes(q))
    .slice(0, 6);
}

/**
 * G5-T2: one composer for a case. The agent picks the channel — an email to
 * the customer or an internal note on the record — and types `/` and part of
 * a name at the start of a line to insert a reply template (G6), rendered for
 * the case. Sending goes through the ordinary record routes, so the message
 * lands on the record's timeline with its audit. What is written lives in
 * `draft`, so whoever shows the composer can keep it, its channel included.
 */
@Component({
  selector: 'xrm-service-composer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <form class="field-stack" (submit)="send($event)" [attr.aria-label]="'composer.title' | translate">
      <div class="seg" role="group" [attr.aria-label]="'composer.channel' | translate">
        @for (c of channels; track c) {
          <button type="button" [attr.aria-pressed]="channel() === c" [attr.data-testid]="'composer-channel-' + c" (click)="write({ channel: c })">
            <i [class]="c === 'email' ? 'las la-envelope' : 'las la-lock'" aria-hidden="true"></i>{{ 'composer.channels.' + c | translate }}
          </button>
        }
      </div>
      @if (channel() === 'email') {
        <label class="field">
          <span>{{ 'composer.to' | translate }}</span>
          <input type="email" dir="ltr" required autocomplete="off" data-testid="composer-to" [value]="to()" (input)="write({ to: $any($event.target).value })">
        </label>
      }
      <label class="field">
        <span>{{ (channel() === 'email' ? 'composer.subject' : 'composer.noteTitle') | translate }}</span>
        <input type="text" dir="auto" data-testid="composer-subject" [value]="subject()" (input)="write({ subject: $any($event.target).value })">
      </label>
      <div class="field">
        <label [attr.for]="'composer-body-' + recordId()">{{ (channel() === 'email' ? 'composer.body' : 'composer.note') | translate }}</label>
        <textarea #box rows="6" dir="auto" required aria-autocomplete="list" data-testid="composer-body" [id]="'composer-body-' + recordId()"
                  [value]="draft().body" [attr.aria-controls]="matches().length ? 'composer-templates' : null"
                  [attr.aria-activedescendant]="matches().length ? 'composer-template-' + active() : null"
                  (input)="onInput(box)" (keydown)="onKey($event, box)" (blur)="query.set(null)"></textarea>
        @if (matches().length) {
          <div class="menu" role="listbox" id="composer-templates" data-testid="composer-templates" [attr.aria-label]="'composer.templates' | translate">
            @for (t of matches(); track t.id; let i = $index) {
              <div role="option" tabindex="-1" data-testid="composer-template" [id]="'composer-template-' + i" [attr.aria-selected]="i === active()"
                   (mousedown)="$event.preventDefault(); insert(t, box)">
                <span dir="auto">{{ t.name }}</span> @if (t.folder) { <span class="muted" dir="auto">{{ t.folder }}</span> }
              </div>
            }
          </div>
        } @else if (templates().length) {
          <span class="hint">{{ 'composer.bodyHint' | translate }}</span>
        }
      </div>
      @if (outcome(); as said) {
        <p class="notice" data-testid="composer-notice" [attr.data-tone]="said.failed ? 'danger' : 'good'" [attr.role]="said.failed ? 'alert' : 'status'">
          <i [class]="said.failed ? 'las la-exclamation-circle' : 'las la-check-circle'" aria-hidden="true"></i>{{ said.text }}
        </p>
      }
      <div class="btn-row">
        <button type="submit" class="btn-primary" data-testid="composer-send" [disabled]="!canSend()">
          {{ (sending() ? 'composer.sending' : channel() === 'email' ? 'composer.send' : 'composer.save') | translate }}
        </button>
      </div>
    </form>
  `,
  styles: `
    .menu { max-inline-size: none; }
    .seg { justify-self: start; }
  `,
})
export class ComposerComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  /** The case's entity and id. */
  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  /** The customer's address, when known. */
  readonly defaultTo = input<string>('');
  /** What an email is about when nobody writes a subject. */
  readonly defaultSubject = input<string>('');
  readonly draft = model<Draft>(NOTHING_WRITTEN);

  /** A message was sent or a note saved. */
  readonly sent = output<ComposerChannel>();

  readonly channels: ComposerChannel[] = ['email', 'note'];
  protected readonly channel = computed(() => this.draft().channel);
  protected readonly to = computed(() => this.draft().to ?? this.defaultTo());
  protected readonly subject = computed(() => this.draft().subject ?? (this.channel() === 'email' ? this.defaultSubject() : ''));
  readonly sending = signal(false);
  readonly outcome = signal<{ failed: boolean; text: string } | null>(null);
  readonly templates = signal<ReplyTemplate[]>([]);
  readonly query = signal<{ start: number; query: string } | null>(null);
  readonly active = signal(0);

  readonly matches = computed(() => {
    const q = this.query();
    return q ? matchTemplates(this.templates(), q.query) : [];
  });
  readonly canSend = computed(() =>
    !this.sending() && !!this.draft().body.trim() && (this.channel() === 'note' || !!this.to().trim()));

  constructor() {
    effect(() => {
      this.recordId();
      untracked(() => { this.outcome.set(null); this.query.set(null); });
    });
    effect(onCleanup => {
      const entity = this.entity();
      const recordId = this.recordId();
      const channel = this.channel() === 'note' ? 'portal' : 'email';
      const asked = this.sdk.get<{ items: ReplyTemplate[] }>('/api/v1/model/reply-suggestions', { query: {
        entity, record_id: recordId, channel,
      } }).subscribe({
        next: page => this.templates.set(page.items),
        error: () => this.templates.set([]),
      });
      onCleanup(() => asked.unsubscribe());
    });
  }

  protected write(change: Partial<Draft>): void {
    this.draft.update(draft => ({ ...draft, ...change }));
  }

  onInput(box: HTMLTextAreaElement): void {
    this.outcome.set(null);
    this.write({ body: box.value });
    this.query.set(slashQuery(box.value, box.selectionStart ?? box.value.length));
    this.active.set(0);
  }

  onKey(event: KeyboardEvent, box: HTMLTextAreaElement): void {
    const found = this.matches();
    if (!found.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const n = found.length;
      this.active.update(i => (event.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n));
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      this.insert(found[this.active()], box);
    } else if (event.key === 'Escape') {
      this.query.set(null);
    }
  }

  /** Puts a template's reply where the `/query` is, and counts the use. */
  insert(t: ReplyTemplate, box: HTMLTextAreaElement): void {
    const q = this.query();
    if (!q) return;
    const text = this.draft().body;
    const next = text.slice(0, q.start) + t.reply + text.slice(q.start + 1 + q.query.length);
    this.write({ body: next });
    box.value = next;
    const caret = q.start + t.reply.length;
    box.setSelectionRange(caret, caret);
    this.query.set(null);
    this.sdk.post<void>(`/api/v1/model/reply-templates/${t.id}/used`, { body: {
      entity: this.entity(), record_id: this.recordId(),
    } }).subscribe({ error: () => undefined });
  }

  send(event: Event): void {
    event.preventDefault();
    if (!this.canSend()) return;
    this.sending.set(true);
    this.outcome.set(null);
    const channel = this.channel();
    const recordId = this.recordId();
    const request = channel === 'email'
      ? this.sdk.post<unknown>(`/api/v1/${this.entity()}/${recordId}/communications`, { body: {
          channel: 'email',
          to: [this.to().trim()],
          subject: this.subject().trim(),
          body: this.draft().body,
        } })
      : this.sdk.post<unknown>('/api/v1/note', { body: {
          entity_name: this.entity(),
          record_id: recordId,
          title: this.subject().trim() || this.lang.translate('composer.noteDefaultTitle'),
          note_text: this.draft().body,
        } });
    request.subscribe({
      next: () => {
        this.sending.set(false);
        // Another case may be open by now; its draft stays.
        if (recordId !== this.recordId()) return;
        this.draft.set({ ...NOTHING_WRITTEN, channel });
        this.outcome.set({ failed: false, text: this.lang.translate(channel === 'email' ? 'composer.sent' : 'composer.saved') });
        this.sent.emit(channel);
      },
      error: (e: ApiError) => {
        this.sending.set(false);
        if (recordId === this.recordId()) this.outcome.set({ failed: true, text: this.lang.errorText(e) });
      },
    });
  }
}
