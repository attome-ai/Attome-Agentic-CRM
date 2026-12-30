import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, MomentPipe, TranslatePipe } from '@attome/base';
import { ConfirmService } from '@attome/base/dialog';
import { MessageComponent, OutcomeComponent, StatusComponent, pageWork, stateText } from '@attome/base/ui';
import { DiscardQuestion, FieldNames, RECORD_PAGE, entityFormRoute, textKind } from '@attome/xrm/core/entity/data';
import { EmailFormComponent, MESSAGE, Messages, type RecordMessage, messageIcon } from '@attome/xrm/core/entity/record-activity';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { map } from 'rxjs';

/** Letters of its text that head a message without a subject. */
const SHORT = 90;

/** A record's Communications tab: its emails, texts and chats, each to be read and answered where it stands. */
@Component({
  selector: 'xrm-communications-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmailFormComponent, MessageComponent, MomentPipe, OutcomeComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (writes()) {
      <div class="btn-row">
        <button type="button" class="btn btn-primary" data-testid="communications-new-email" [attr.aria-expanded]="writing() === 'new'" (click)="write('new')"><i class="las la-envelope" aria-hidden="true"></i>{{ 'communications.newEmail' | translate }}</button>
      </div>
    }
    @if (writing() === 'new') {
      <xrm-email-form [entity]="entityName()" [recordId]="recordId()" [address]="address()" (sent)="wrote($event)" (closed)="write(null)" />
    }
    <base-outcome [work]="work" />
    @if (asked.problem(); as problem) {
      <base-message [kind]="problem.kind === 'forbidden' ? 'denied' : 'error'" [text]="problem.kind === 'forbidden' ? '' : asked.error()" (retry)="again()" />
    } @else if (!all()) {
      <base-message kind="loading" [rows]="3" />
    } @else if (!all()!.rows.length) {
      <base-message kind="empty" icon="las la-envelope" data-testid="communications-empty" [heading]="'communications.empty' | translate" [text]="'communications.emptyText' | translate" />
    } @else {
      <div class="card">
        <ul class="row-list">
          @for (row of all()!.rows; track row.id) {
            <li data-testid="communication-row" [attr.data-id]="row.id">
              <details>
                <summary>
                  <span class="avatar" aria-hidden="true"><i [class]="icon(row.channel)"></i></span>
                  <span class="row-text">
                    <span dir="auto">{{ headed(row) }}</span>
                    <span class="row-note">
                      {{ names.choice(message, 'channel', row.channel) }}
                      · {{ other(row) }}
                      @if (!row.received && row.author) { · <xrm-record-name [id]="row.author" /> }
                      @if (row.at) { · <time [attr.datetime]="row.at">{{ row.at | moment }}</time> }
                    </span>
                  </span>
                  @if (row.state) { <base-status [state]="row.state" /> }
                </summary>
                <div class="message">
                  <p class="said" dir="auto">{{ row.text || ('communications.noText' | translate) }}</p>
                  @if (row.events.length) {
                    <ul class="events">
                      @for (event of row.events; track $index) {
                        <li>{{ said(event.what) }} @if (event.detail) { · <bdi>{{ event.detail }}</bdi> } @if (event.at) { · <time [attr.datetime]="event.at">{{ event.at | moment }}</time> }</li>
                      }
                    </ul>
                  }
                  <a class="btn-link" [routerLink]="form" [queryParams]="{ id: row.id }">{{ 'communications.open' | translate }}</a>
                </div>
              </details>
              @if (writes() && row.state === 'draft') {
                <button type="button" class="btn btn-sm btn-primary" data-finish [attr.aria-expanded]="writing() === row.id" (click)="write(row.id)">{{ 'communications.finishDraft' | translate }}</button>
                <button type="button" class="icon-btn" data-discard [disabled]="work.busy()" [attr.aria-label]="'communications.discard' | translate" [title]="'communications.discard' | translate" (click)="discard(row)"><i class="las la-trash" aria-hidden="true"></i></button>
              } @else if (writes() && row.channel === 'email') {
                <button type="button" class="btn btn-sm" data-answer [attr.aria-expanded]="writing() === row.id" (click)="write(row.id)"><i class="las la-reply" aria-hidden="true"></i>{{ 'communications.answer' | translate }}</button>
              }
              @if (writing() === row.id) {
                <xrm-email-form [entity]="entityName()" [recordId]="recordId()" [address]="address()" [answers]="row.state === 'draft' ? null : row.id" [draft]="row.state === 'draft' ? row.id : null"
                                (sent)="wrote($event)" (closed)="write(null)" />
              }
            </li>
          }
        </ul>
      </div>
      @if (all()!.total > all()!.rows.length) {
        <p class="hint">{{ 'communications.newest' | translate: { shown: format.number(all()!.rows.length), total: format.number(all()!.total) } }}</p>
      }
    }
  `,
  styles: `
    li { flex-wrap: wrap; align-items: start; }
    details { flex: 1; min-inline-size: min(100%, 14rem); }
    summary { display: flex; align-items: center; gap: .75rem; font-weight: 400; }
    .avatar > i { font-size: 1rem; }
    .message { display: grid; justify-items: start; gap: .5rem; margin-block-start: .75rem; padding-inline-start: 2rem; }
    .said { max-block-size: 24rem; margin: 0; overflow: auto; white-space: pre-line; overflow-wrap: anywhere; }
    .events { display: grid; gap: .125rem; margin: 0; padding: 0; list-style: none; color: var(--color-text-secondary); font-size: var(--text-label); }
    li > xrm-email-form { flex: 1 0 100%; }
  `,
})
export class CommunicationsPanelComponent {
  private readonly messages = inject(Messages);
  private readonly lang = inject(LangService);
  private readonly confirm = inject(ConfirmService);
  private readonly people = inject(RecordNames);
  private readonly question = inject(DiscardQuestion);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly format = inject(LocalFormat);
  protected readonly names = inject(FieldNames);

  readonly entityName = input.required<string>();
  readonly recordId = input.required<string>();

  protected readonly message = MESSAGE;
  protected readonly form = entityFormRoute(MESSAGE);
  protected readonly icon = messageIcon;

  private readonly page = (page => computed(() => page?.() ?? null))(inject(RECORD_PAGE, { optional: true }));
  /** Whoever may change the record may write on it. */
  protected readonly writes = computed(() => !this.page()?.viewOnly());
  /** The record's own address: the first of its fields that holds one. */
  protected readonly address = computed(() => {
    const [fields, values] = [this.page()?.schema()?.fields ?? [], this.page()?.savedValues() ?? {}];
    return String(fields.filter(field => field.field_type === 'text' && textKind(field) === 'email').map(field => values[field.name]).find(Boolean) ?? '');
  });

  private readonly turn = signal(0);
  protected readonly asked = answerTo(
    () => ({ entity: this.entityName(), id: this.recordId(), turn: this.turn() }),
    ({ entity, id }) => this.messages.of({ entity, id }).pipe(map(found => ({ id, ...found }))),
  );
  /** What this record has; nothing while the answer is still another's. */
  protected readonly all = computed(() => {
    const answer = this.asked.value();
    return answer?.id === this.recordId() ? answer : null;
  });

  /** What is being written: a new email, or the id of the message that is answered or sent; another record's page starts without. */
  protected readonly writing = linkedSignal<string, string | null>({ source: () => this.recordId(), computation: () => null });
  protected readonly work = pageWork(() => this.again());

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  /** Opens the form for `what`, or puts it away when it is open; another one goes, and what is half-written there only when its writer agrees. */
  protected write(what: string | null): void {
    this.question.before(this.host, () => {
      this.work.clear();
      this.writing.update(now => (now === what ? null : what));
    });
  }

  protected wrote(said: string): void {
    this.writing.set(null);
    this.work.done.set(said);
    this.again();
  }

  /** What happened to a message, in a word. */
  protected said(what: string): string {
    return stateText(this.lang, what);
  }

  /** What a message is headed by: its subject, else how its text begins. */
  protected headed({ subject, text }: RecordMessage): string {
    const words = text.replace(/\s+/g, ' ');
    return subject || (words.length > SHORT ? `${words.slice(0, SHORT).trimEnd()}…` : words) || this.lang.translate('communications.noSubject');
  }

  /** Whom it came from or went to. */
  protected other({ received, from, to, colleagues }: RecordMessage): string {
    const who = received ? from : to || this.format.list(colleagues.map(id => this.people.record(PERSON, id) ?? '…'));
    return who ? this.lang.translate(received ? 'communications.from' : 'communications.to', { who }) : this.lang.translate(received ? 'communications.received' : 'communications.sent');
  }

  protected async discard(row: RecordMessage): Promise<void> {
    const say = (key: string) => this.lang.translate(`communications.${key}`);
    if (!await this.confirm.confirm({ title: say('discardAsk'), message: say('discardText'), confirmText: say('discard'), cancelText: this.lang.translate('work.keep'), variant: 'danger' })) return;
    if (this.writing() === row.id) this.writing.set(null);
    await this.work.run(this.messages.discard(row), say('discarded'));
  }
}
