import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { type ApiError, LangService, MomentPipe, TranslatePipe } from '@attome/base';

import { AiMeetingService, type MeetingBrief } from './ai-meeting.service';

/** The text direction of a brief or notes written in `language`. */
export function textDir(language: string | null | undefined): 'rtl' | 'ltr' {
  return language === 'ar' ? 'rtl' : 'ltr';
}

/** What the assistant put together for a meeting, when it did, and a button to have it written again. It reads in its own language's direction. */
@Component({
  selector: 'xrm-ai-meeting-brief',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MomentPipe, TranslatePipe],
  template: `
    <section class="card">
      <header class="section-header">
        <h2>{{ 'aiMeeting.brief.title' | translate }}</h2>
        <button type="button" class="btn btn-sm" data-write [disabled]="busy()" (click)="regenerate()">@if (busy()) { <i class="las la-circle-notch spin" aria-hidden="true"></i> } {{ 'aiMeeting.brief.regenerate' | translate }}</button>
      </header>
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (pending(); as reason) { <p class="notice" data-tone="info" role="status"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'aiMeeting.brief.pending.' + reason | translate }}</p> }
      @if (brief(); as b) {
        @if (b.status === 'failed') { <p class="notice" data-tone="warning" data-brief-failed><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'aiMeeting.brief.failed' | translate }}</p> }
        @else { <p class="written" data-brief-text [attr.dir]="dir(b.language)" [attr.lang]="b.language">{{ b.brief_text }}</p> }
        @if (b.generated_at) { <p class="hint">{{ 'aiMeeting.brief.generated' | translate: { when: (b.generated_at | moment) } }}</p> }
      } @else if (!error()) { <p class="muted">{{ 'aiMeeting.brief.none' | translate }}</p> }
    </section>
  `,
  styles: `:host { display: block; } .written { margin: 0; white-space: pre-wrap; text-align: start; }`,
})
export class AiMeetingBriefComponent implements OnInit {
  private readonly meetings = inject(AiMeetingService);
  private readonly lang = inject(LangService);

  /** The meeting's id. */
  readonly meetingId = input.required<string>();

  readonly brief = signal<MeetingBrief | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  /** What a new one waits for. */
  readonly pending = signal<'confirmation_required' | 'approval_required' | null>(null);
  readonly dir = textDir;

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.meetings.brief(this.meetingId()).subscribe({
      next: brief => { this.brief.set(brief); this.error.set(null); },
      // No brief yet is the normal state before the first one is made.
      error: (e: ApiError) => {
        this.brief.set(null);
        this.error.set(e.status === 404 ? null : this.lang.errorText(e));
      },
    });
  }

  regenerate(): void {
    this.busy.set(true);
    this.pending.set(null);
    this.meetings.regenerateBrief(this.meetingId()).subscribe({
      next: outcome => {
        this.busy.set(false);
        if (outcome.status === 'completed') {
          this.load();
        } else {
          this.pending.set(outcome.status);
        }
      },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
