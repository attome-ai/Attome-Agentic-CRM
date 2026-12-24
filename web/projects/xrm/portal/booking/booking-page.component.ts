import { ChangeDetectionStrategy, Component, ElementRef, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { challengeToken } from '@attome/base/pow';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

import { Booked, BookingPageView, FreeTimes, Slot, meetingTime, ownTimeZone } from './booking';
import { MeetingTimesComponent } from './meeting-times.component';

const ICONS = { video: 'la-video', phone: 'la-phone', in_person: 'la-map-marker' } as const;

/**
 * D20-T2/T3: the public booking page at `/book/:slug`. No session: a visitor
 * chooses one of the times somebody on the team is free, written in their own
 * time zone or another one, says who they are, and has the meeting. The
 * deployment's proof-of-work challenge is solved on the way when one is in
 * force. The confirmation, here and by email, leads to the page that changes
 * or cancels it.
 */
@Component({
  selector: 'xrm-book-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MeetingTimesComponent, MessageComponent, PublicPageComponent, RouterLink, TranslatePipe],
  template: `
    <base-public-page size="wide">
      @if (booked(); as done) {
        <base-message kind="empty" icon="las la-check-circle" [heading]="'book.booked' | translate" [text]="when(done)" data-testid="book-done">
          <a class="btn" data-testid="book-manage" [routerLink]="['/book/manage', done.manage_token]">{{ 'book.manage' | translate }}</a>
        </base-message>
        <p class="public-note">{{ 'book.sent' | translate: { email: email() } }}</p>
      } @else if (missing()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'book.over' | translate" [text]="'book.overText' | translate" data-testid="book-missing" />
      } @else if (page(); as shown) {
        <h1 class="page-title" dir="auto">{{ shown.name }}</h1>
        @if (shown.description) { <p class="page-lead" dir="auto">{{ shown.description }}</p> }
        <ul class="about" data-testid="book-type">
          <li><i class="las la-clock" aria-hidden="true"></i>{{ format.duration(shown.duration_minutes * 60000) }}</li>
          @if (shown.meeting_type; as type) {
            <li><i class="las {{ icons[type] }}" aria-hidden="true"></i>{{ 'book.kind.' + type | translate }}</li>
            @if (type === 'video' && shown.video_provider) { <li>{{ 'book.service.' + shown.video_provider | translate }}</li> }
          }
          @if (shown.location) { <li dir="auto">{{ shown.location }}</li> }
        </ul>
        @if (taken()) {
          <p class="notice" data-tone="warning" role="alert" data-testid="book-taken"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ 'book.taken' | translate }}</p>
        }
        @if (slot(); as time) {
          <p class="notice" data-tone="accent" data-testid="book-when"><i class="las la-calendar" aria-hidden="true"></i><strong>{{ when(time) }}</strong></p>
          <form class="public-form" data-testid="book-form" (submit)="$event.preventDefault(); book()">
            <label class="field"><span>{{ 'book.name' | translate }}</span>
              <input #nameField required maxlength="200" autocomplete="name" data-testid="book-name" [value]="name()" (input)="name.set($any($event.target).value)" />
            </label>
            <label class="field"><span>{{ 'book.email' | translate }}</span>
              <input type="email" dir="ltr" required maxlength="254" autocomplete="email" data-testid="book-email" [value]="email()" (input)="email.set($any($event.target).value.trim())" />
            </label>
            <label class="field"><span>{{ 'book.phone' | translate }}</span>
              <input type="tel" dir="ltr" maxlength="40" autocomplete="tel" data-testid="book-phone" [value]="phone()" (input)="phone.set($any($event.target).value)" />
            </label>
            <label class="field"><span>{{ 'book.notes' | translate }}</span>
              <textarea rows="3" maxlength="2000" data-testid="book-notes" [value]="notes()" (input)="notes.set($any($event.target).value)"></textarea>
            </label>
            @if (error(); as message) {
              <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
            }
            <div class="btn-row">
              <button type="submit" class="btn-primary" data-testid="book-submit" [disabled]="busy() || !name().trim() || !email()">{{ (busy() ? 'book.booking' : 'book.confirm') | translate }}</button>
              <button type="button" class="btn" data-testid="book-another" [disabled]="busy()" (click)="slot.set(null)">{{ 'book.another' | translate }}</button>
            </div>
          </form>
        } @else if (nothingFree()) {
          <base-message kind="empty" icon="las la-calendar" [heading]="'book.none' | translate" [text]="'book.noneText' | translate" data-testid="book-none" />
        } @else {
          <h2 class="choose">{{ 'book.choose' | translate }}</h2>
          <xrm-meeting-times [times]="shown" [more]="later" [(zone)]="zone" (chosen)="choose($event)" />
        }
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else {
        <base-message kind="loading" />
      }
    </base-public-page>
  `,
  styles: `
    .about { display: flex; flex-wrap: wrap; gap: .25rem 1rem; margin: .5rem 0 0; padding: 0; color: var(--color-text-secondary); list-style: none; }
    .about i { margin-inline-end: .375rem; }
    .choose { margin: 1.5rem 0 0; font-size: var(--text-section); }
    .notice { margin-block-start: 1rem; }
  `,
})
export class BookPageComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly icons = ICONS;

  /** The page's link name, from the route. */
  readonly slug = input.required<string>();

  readonly page = signal<BookingPageView | null>(null);
  /** There is no such page. */
  readonly missing = signal(false);
  /** The visitor's own time zone, until they choose another one. */
  readonly zone = signal(ownTimeZone());
  readonly slot = signal<Slot | null>(null);
  readonly booked = signal<Booked | null>(null);
  /** Somebody else took the chosen time first. */
  readonly taken = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly name = signal('');
  readonly email = signal('');
  readonly phone = signal('');
  readonly notes = signal('');

  protected readonly nothingFree = computed(() => {
    const page = this.page();
    return !!page && !page.slots.length && Date.parse(page.complete_until) >= Date.parse(page.bookable_until);
  });
  protected readonly later = (from: string, to: string) => this.sdk.get<FreeTimes>(this.path(), { query: { from, to } });
  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');

  ngOnInit(): void {
    this.load();
  }

  private path(): string {
    return `/api/v1/booking/${encodeURIComponent(this.slug())}`;
  }

  load(): void {
    this.error.set(null);
    this.sdk.get<BookingPageView>(this.path()).subscribe({
      next: page => this.page.set(page),
      error: (e: ApiError) => (e.status === 404 ? this.missing.set(true) : this.error.set(this.lang.errorText(e))),
    });
  }

  protected when(slot: Slot): string {
    return meetingTime(slot.start, slot.end, this.lang.intlLocale(), this.zone());
  }

  protected choose(slot: Slot): void {
    this.taken.set(false);
    this.error.set(null);
    this.slot.set(slot);
    // The times are gone from the screen: go on where the visitor types.
    setTimeout(() => this.nameField()?.nativeElement.focus());
  }

  async book(): Promise<void> {
    const slot = this.slot();
    if (!slot || this.busy() || !this.name().trim() || !this.email()) return;
    this.busy.set(true);
    this.error.set(null);
    const captcha_token = await challengeToken(this.sdk);
    this.sdk.post<Booked>(this.path(), { body: {
      start: slot.start, name: this.name().trim(), email: this.email(), phone: this.phone().trim() || null, notes: this.notes().trim() || null,
      time_zone: this.zone(), language: this.lang.current(), captcha_token,
    } }).subscribe({
      next: booked => {
        this.busy.set(false);
        this.booked.set(booked);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        if (e.status === 422 && /^email/.test(e.message)) {
          this.error.set(this.lang.translate('book.badEmail'));
        } else if (e.status === 409 || e.status === 422) {
          // Somebody was faster, or the time came too near: show what is still free.
          this.taken.set(true);
          this.slot.set(null);
          this.load();
        } else {
          this.error.set(this.lang.errorText(e));
        }
      },
    });
  }
}
