import { ChangeDetectionStrategy, Component, type ElementRef, computed, effect, inject, input, linkedSignal, output, signal, untracked, viewChild } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, UnsavedWork, newId } from '@attome/base';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import type { About } from '../activities/activities';

import { Messages, addressesIn, answerSubject, isAddress } from './messages';

/** What stands in the fields. */
interface Written {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly at: string;
}

/**
 * An email from a record: a new one, the answer to a message, or a draft that
 * somebody reads over before it goes out.
 */
@Component({
  selector: 'xrm-email-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OutcomeComponent, TranslatePipe],
  template: `
    @if (asked.problem()) {
      <base-message kind="error" [text]="asked.error()" (retry)="turn.set(turn() + 1)" />
    } @else if (waiting()) {
      <base-message kind="loading" [rows]="4" />
    } @else {
      <form class="card field-stack" data-testid="email-form" (submit)="$event.preventDefault(); send()">
        <h3>{{ 'communications.mail.' + (answers() ? 'answer' : draft() ? 'draft' : 'new') | translate }}</h3>
        <label class="field"><span>{{ 'communications.mail.to' | translate }}</span>
          <input #to type="text" inputmode="email" autocomplete="off" dir="ltr" required data-to [value]="mail().to" (input)="put('to', $event)" (change)="left.set(true)"
                 [attr.aria-invalid]="left() && wrong().length ? 'true' : null" />
          @if (left() && wrong().length) { <span class="field-error" role="alert">{{ 'communications.mail.wrong' | translate: { count: wrong().length, addresses: format.list(wrong()) } }}</span> }
          @else { <span class="hint">{{ 'communications.mail.toHint' | translate }}</span> }</label>
        <label class="field"><span>{{ 'communications.mail.subject' | translate }}</span>
          <input #subject type="text" dir="auto" maxlength="500" required data-subject [value]="mail().subject" (input)="put('subject', $event)" /></label>
        @if (templates()?.length) {
          <label class="field"><span>{{ 'communications.mail.template' | translate }}</span>
            <select data-template (change)="begin($any($event.target).value); $any($event.target).value = ''">
              <option value="">{{ 'communications.mail.choose' | translate }}</option>
              @for (one of templates(); track one.id) { <option [value]="one.id">{{ one.folder ? one.folder + ' / ' + one.name : one.name }}</option> }
            </select></label>
        }
        <label class="field"><span>{{ 'communications.mail.text' | translate }}</span>
          <textarea #text rows="8" dir="auto" required data-text [value]="mail().text" (input)="put('text', $event)"></textarea>
          <span class="hint">{{ 'communications.mail.signature' | translate }}</span></label>
        @if (answered(); as message) {
          <details class="more" data-answered>
            <summary>{{ 'communications.mail.answered' | translate }}</summary>
            <p class="said" dir="auto">{{ message.text || ('communications.noText' | translate) }}</p>
          </details>
        }
        @if (files()?.length) {
          <fieldset class="bare">
            <legend>{{ 'communications.mail.files' | translate }}</legend>
            @for (file of files(); track file.key) {
              <label class="checkbox-row"><input type="checkbox" [attr.data-file]="file.name" [checked]="chosen().includes(file.key)" (change)="take(file.key)" /><span dir="auto">{{ file.name }}</span></label>
            }
          </fieldset>
        }
        <label class="field when"><span>{{ 'communications.mail.later' | translate }}</span>
          <input type="datetime-local" data-at [value]="mail().at" (input)="put('at', $event)" />
          <span class="hint">{{ 'communications.mail.laterHint' | translate }}</span></label>
        <base-outcome [work]="work" />
        <div class="btn-row">
          <button type="submit" class="btn btn-primary" data-send [disabled]="work.busy() || !ready()">
            <i class="las la-paper-plane" aria-hidden="true"></i>{{ (mail().at ? 'communications.mail.plan' : 'communications.mail.send') | translate }}
          </button>
          <button type="button" class="btn" data-cancel (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        </div>
      </form>
    }
  `,
  styles: `
    :host { display: block; }
    h3 { margin: 0; }
    .when { max-inline-size: 18rem; }
    legend { margin-block-end: .25rem; font-weight: 600; font-size: var(--text-label); }
    .said { max-block-size: 16rem; margin: .5rem 0 0; overflow: auto; white-space: pre-line; overflow-wrap: anywhere; }
  `,
})
export class EmailFormComponent {
  private readonly messages = inject(Messages);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  /** The record's own address, which a new email begins with. */
  readonly address = input('');
  /** The id of the message it answers. */
  readonly answers = input<string | null>(null);
  /** The id of the draft it was written from. */
  readonly draft = input<string | null>(null);
  /** It is sent, in words. */
  readonly sent = output<string>();
  readonly closed = output();

  protected readonly turn = signal(0);
  /** The message it begins with: the one it answers, or the draft. */
  protected readonly asked = answerTo(
    () => ((id, turn) => (id ? { id, turn } : null))(this.answers() ?? this.draft(), this.turn()),
    ({ id }) => this.messages.one(id),
  );
  private readonly before = computed(() => this.asked.value());
  protected readonly answered = computed(() => (this.answers() ? this.before() : null));
  protected readonly waiting = computed(() => (this.answers() ?? this.draft() ?? undefined) !== this.before()?.id);
  /** The record it is about: that of the message, which can be another one than the page's. */
  private readonly about = computed<About>(() => this.before()?.about ?? { entity: this.entity(), id: this.recordId() }, { equal: (a, b) => a.entity === b.entity && a.id === b.id });

  private readonly extras = computed(() => (this.waiting() ? null : this.about()));
  protected readonly templates = answerTo(this.extras, about => this.messages.templates(about)).value;
  protected readonly files = answerTo(this.extras, about => this.messages.files(about)).value;

  /** What stands in the form before anybody writes. */
  private readonly start = computed<Written>(() => {
    const before = this.before();
    const blank = { to: this.address(), subject: '', text: '', at: '' };
    if (!before) return blank;
    if (!this.answers()) return { ...blank, to: before.to || blank.to, subject: before.subject, text: before.text };
    return { ...blank, to: (before.received ? before.from : before.to) || blank.to, subject: answerSubject(before.subject) };
  });
  /** What nobody changed goes along when the record gets another address; what was typed stays. */
  protected readonly mail = linkedSignal<Written, Written>({
    source: () => this.start(),
    computation: (start, was) => {
      const now = (name: keyof Written) => (was && was.value[name] !== was.source[name] ? was.value[name] : start[name]);
      return { to: now('to'), subject: now('subject'), text: now('text'), at: now('at') };
    },
  });
  protected readonly chosen = signal<readonly string[]>([]);

  private readonly to = computed(() => addressesIn(this.mail().to));
  protected readonly wrong = computed(() => this.to().filter(one => !isAddress(one)));
  /** The addresses were left, so what is wrong with them can be said. */
  protected readonly left = signal(false);
  protected readonly ready = computed(() => !!this.to().length && !this.wrong().length && !!this.mail().subject.trim() && !!this.mail().text.trim());
  protected readonly work = pageWork();
  /** Another one as soon as anything in the email changes. */
  private readonly key = computed(() => {
    this.mail();
    this.chosen();
    return newId();
  });

  private readonly toField = viewChild<ElementRef<HTMLElement>>('to');
  private readonly subjectField = viewChild<ElementRef<HTMLElement>>('subject');
  private readonly textField = viewChild<ElementRef<HTMLElement>>('text');

  constructor() {
    inject(UnsavedWork).watch(() => (['subject', 'text'] as const).some(name => this.mail()[name].trim() !== this.start()[name].trim()));
    // It opens where there is something left to write.
    effect(() => {
      const [to, subject, text] = [this.toField(), this.subjectField(), this.textField()];
      untracked(() => (!this.mail().to ? to : !this.mail().subject ? subject : text)?.nativeElement.focus());
    });
  }

  protected put(name: keyof Written, { target }: Event): void {
    this.mail.update(mail => ({ ...mail, [name]: (target as HTMLInputElement).value }));
  }

  /** Puts a template's text after what is written already. */
  protected begin(id: string): void {
    const template = this.templates()?.find(one => one.id === id);
    if (!template) return;
    this.mail.update(mail => ({ ...mail, text: mail.text.trim() ? `${mail.text.trimEnd()}\n\n${template.reply}` : template.reply }));
    this.messages.used(id, this.about());
  }

  protected take(key: string): void {
    this.chosen.update(all => (all.includes(key) ? all.filter(one => one !== key) : [...all, key]));
  }

  protected async send(): Promise<void> {
    this.left.set(true);
    if (!this.ready()) return;
    const { subject, text } = this.mail();
    const at = this.format.fromInput(this.mail().at);
    const done = await this.work.run(this.messages.send(this.about(), {
      to: this.to(), subject: subject.trim(), text: text.trim(), at, files: this.chosen(), answers: this.answers(), draft: this.draft(), key: this.key(),
    }));
    if (!done) return;
    this.mail.set({ ...this.start() });
    this.sent.emit(at ? this.lang.translate('communications.mail.planned', { when: this.format.moment(at) }) : this.lang.translate('communications.mail.sent'));
  }
}
