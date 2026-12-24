import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ApiError, AuthService, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { Outcome } from '@attome/xrm/core/entity/kit';

/** The platform entity a reminder is stored in (`changesets/platform/0036-xrm-reminder.json`). */
export const REMINDER_ENTITY = 'reminder';
const MAX_NOTE_LENGTH = 1000;

/**
 * "Remind me" (U4, D-602) from a record's More menu: a time and a note, kept
 * as a `reminder` of the signed-in person. It arrives at that time as an
 * ordinary notification.
 *
 * The server decides everything that matters: a reminder is for whoever makes
 * it (administrators excepted), its record must be readable, and one whose
 * record later becomes hidden is dismissed, not delivered.
 */
@Component({
  selector: 'xrm-remind-me',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal [open]="open()" [heading]="'reminders.remindMe' | translate" testId="remind-me-panel" (closed)="closed.emit(null)">
      <form id="remind-me-form" class="field-stack" (submit)="$event.preventDefault(); $event.stopPropagation(); save()">
        <label class="field">
          <span>{{ 'reminders.when' | translate }}</span>
          <input type="datetime-local" data-testid="remind-me-when" [value]="when()" (input)="when.set($any($event.target).value)" />
        </label>
        <label class="field">
          <span>{{ 'reminders.note' | translate }}</span>
          <textarea rows="3" dir="auto" data-testid="remind-me-note" [maxLength]="maxNoteLength" [value]="note()"
                    (input)="note.set($any($event.target).value)"></textarea>
        </label>
        @if (error(); as message) {
          <p class="notice" data-tone="danger" role="alert" data-testid="remind-me-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit(null)">{{ 'reminders.cancel' | translate }}</button>
        <button type="submit" form="remind-me-form" class="btn-primary" data-testid="remind-me-save" [disabled]="saving()">
          {{ (saving() ? 'reminders.saving' : 'reminders.save') | translate }}
        </button>
      </ng-container>
    </base-modal>
  `,
})
export class RemindMeComponent {
  private readonly entities = inject(EntityService);
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** Logical name of the record's entity. */
  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly open = input(false);
  /** What came of it, or null when nothing was set. */
  readonly closed = output<Outcome | null>();

  readonly when = signal('');
  readonly note = signal('');
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly maxNoteLength = MAX_NOTE_LENGTH;

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.begin());
    });
  }

  /** An hour from now. */
  private begin(): void {
    this.when.set(this.format.toInput(Date.now() + 60 * 60 * 1000));
    this.note.set('');
    this.error.set(null);
  }

  save(): void {
    const userId = this.auth.userId();
    const at = this.format.fromInput(this.when());
    if (!userId || !at) {
      this.error.set(this.lang.translate('reminders.error.when'));
      return;
    }
    if (Date.parse(at) <= Date.now()) {
      this.error.set(this.lang.translate('reminders.error.past'));
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    this.entities.create(REMINDER_ENTITY, {
      user_ref:    userId,
      entity_name: this.entity(),
      record_id:   this.recordId(),
      remind_at:   at,
      note:        this.note().trim().slice(0, MAX_NOTE_LENGTH) || null,
      status:      'pending',
    }).subscribe({
      next: () => {
        this.saving.set(false);
        this.closed.emit({ tone: 'good', text: this.lang.translate('reminders.saved') });
      },
      error: (e: ApiError) => {
        this.saving.set(false);
        this.error.set(this.errorText(e));
      },
    });
  }

  private errorText(e: ApiError): string {
    switch (e.kind) {
      case 'forbidden': return this.lang.translate('reminders.error.forbidden');
      case 'not_found': return this.lang.translate('reminders.error.notFound');
      default:          return this.lang.errorText(e);
    }
  }
}
