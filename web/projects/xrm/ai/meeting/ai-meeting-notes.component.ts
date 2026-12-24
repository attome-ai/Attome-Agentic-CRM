import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { FieldNames } from '@attome/xrm/core/entity/data';

import { textDir } from './ai-meeting-brief.component';
import { AiMeetingService, type MeetingNotes, type MeetingRecordUpdate, checkedIndexes, toMeetingNotes } from './ai-meeting.service';

/** A proposed update's value as one line of text. */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * What was said and agreed in a meeting, written from a recording. A person
 * ticks which tasks are made and which changes are suggested (each with the
 * words it comes from), then confirms. A ticked change is only suggested: it
 * still needs its approval. The notes read in their own language's direction.
 */
@Component({
  selector: 'xrm-ai-meeting-notes',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, TranslatePipe],
  template: `
    <section class="card field-stack">
      <h2>{{ 'aiMeeting.notes.title' | translate }}</h2>
      <form class="filter-bar" (ngSubmit)="requestNotes()">
        <label class="inline-field"><span>{{ 'aiMeeting.notes.recording' | translate }}</span><input name="transcriptRef" autocomplete="off" dir="ltr" [(ngModel)]="transcriptRef" /></label>
        <button type="submit" class="btn" [disabled]="busy() || !transcriptRef.trim()">{{ 'aiMeeting.notes.make' | translate }}</button>
      </form>
      @if (queued()) { <p class="notice" data-tone="info" role="status" data-notes-queued><i class="las la-info-circle" aria-hidden="true"></i>{{ 'aiMeeting.notes.queued' | translate }}</p> }
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }

      @if (notes(); as n) {
        <div class="field-stack" data-notes [attr.dir]="dir(n.language)" [attr.lang]="n.language">
          <p class="written">{{ n.summary }}</p>
          @if (n.decisions.length) {
            <h3>{{ 'aiMeeting.notes.decisions' | translate }}</h3>
            <ul>@for (d of n.decisions; track $index) { <li>{{ d }}</li> }</ul>
          }
          <h3>{{ 'aiMeeting.notes.actionItems' | translate }}</h3>
          @for (item of n.action_items; track $index; let i = $index) {
            <label class="checkbox-row"><input type="checkbox" [attr.data-item]="i" [checked]="itemChecks()[i]" [disabled]="confirmed(n)" (change)="toggleItem(i)" /><span>{{ item.text }} @for (hint of [item.owner_hint, item.due_hint]; track $index) { @if (hint) { <span class="hint">{{ hint }}</span>&ngsp; } }</span></label>
          } @empty { <p class="muted">{{ 'aiMeeting.notes.noItems' | translate }}</p> }
          @if (n.record_updates.length) {
            <h3>{{ 'aiMeeting.notes.updates' | translate }}</h3>
            <p class="hint">{{ 'aiMeeting.notes.updatesHint' | translate }}</p>
            @for (u of n.record_updates; track $index; let i = $index) {
              <label class="checkbox-row"><input type="checkbox" [attr.data-update]="i" [checked]="updateChecks()[i]" [disabled]="confirmed(n)" (change)="toggleUpdate(i)" /><span>{{ fields.of(u.entity, u.attribute) }}: <strong dir="auto">{{ value(u) }}</strong><br /><q class="hint" [attr.data-quote]="i">{{ u.quote }}</q></span></label>
            }
          }
        </div>
        @if (confirmed(n)) { <p class="notice" data-tone="good" data-notes-confirmed><i class="las la-check-circle" aria-hidden="true"></i>{{ 'aiMeeting.notes.confirmed' | translate }}</p> }
        @else { <div class="btn-row"><button type="button" class="btn btn-primary" data-confirm [disabled]="busy()" (click)="confirm()">{{ 'aiMeeting.notes.confirm' | translate }}</button></div> }
        @if (result(); as r) { <p class="hint" role="status">{{ 'aiMeeting.notes.done' | translate: r }}</p> }
      }
    </section>
  `,
  styles: `:host { display: block; } h2, h3, .written { margin: 0; } h3 { font-size: var(--text-body); } .written { white-space: pre-wrap; text-align: start; }`,
})
export class AiMeetingNotesComponent implements OnInit {
  private readonly meetings = inject(AiMeetingService);
  private readonly lang = inject(LangService);
  protected readonly fields = inject(FieldNames);

  /** The meeting's id. */
  readonly meetingId = input.required<string>();
  /** The notes to review, when there are some. */
  readonly notesId = input<string | null>(null);

  transcriptRef = '';
  readonly notes = signal<MeetingNotes | null>(null);
  readonly itemChecks = signal<boolean[]>([]);
  readonly updateChecks = signal<boolean[]>([]);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly queued = signal(false);
  readonly result = signal<{ tasks: number; updates: number } | null>(null);
  readonly dir = textDir;
  readonly value = (u: MeetingRecordUpdate) => valueText(u.value);
  readonly confirmed = (n: MeetingNotes) => n.status === 'confirmed';

  ngOnInit(): void {
    const id = this.notesId();
    if (id) this.load(id);
  }

  load(notesId: string): void {
    this.meetings.notes(notesId).subscribe({
      next: record => {
        const notes = toMeetingNotes(record);
        this.notes.set(notes);
        // Action items start chosen; record updates start unchosen, since
        // each one changes a record.
        this.itemChecks.set(notes.action_items.map(() => true));
        this.updateChecks.set(notes.record_updates.map(() => false));
      },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  toggleItem(i: number): void {
    this.itemChecks.update(checks => checks.map((c, j) => (j === i ? !c : c)));
  }

  toggleUpdate(i: number): void {
    this.updateChecks.update(checks => checks.map((c, j) => (j === i ? !c : c)));
  }

  requestNotes(): void {
    const ref = this.transcriptRef.trim();
    if (!ref) return;
    this.busy.set(true);
    this.queued.set(false);
    this.meetings.requestNotes(this.meetingId(), ref).subscribe({
      next: () => { this.busy.set(false); this.queued.set(true); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  confirm(): void {
    const notes = this.notes();
    if (!notes) return;
    const items = checkedIndexes(this.itemChecks());
    const updates = checkedIndexes(this.updateChecks());
    this.busy.set(true);
    this.meetings.confirmNotes(this.meetingId(), notes, items, updates).subscribe({
      next: () => {
        this.busy.set(false);
        this.result.set({ tasks: items.length, updates: updates.length });
        this.load(notes.id);
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
