import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

import { FreeTimes, ManagedBooking, Slot, meetingTime, ownTimeZone } from './booking';
import { MeetingTimesComponent } from './meeting-times.component';

/**
 * D20-T2: the page that changes or cancels a booking, at
 * `/book/manage/:token`, from the confirmation. The signed token is the only
 * authority; an altered or expired one shows nobody's booking. It offers the
 * times the person the meeting is with is free, not the whole team's.
 */
@Component({
  selector: 'xrm-book-manage',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MeetingTimesComponent, MessageComponent, PublicPageComponent, RouterLink, TranslatePipe],
  template: `
    <base-public-page [size]="times() ? 'wide' : 'narrow'">
      @if (missing()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'book.linkOver' | translate" [text]="'book.linkOverText' | translate" data-testid="manage-missing" />
      } @else if (booking(); as shown) {
        @if (shown.status === 'cancelled') {
          <base-message kind="empty" icon="las la-calendar-times" [heading]="'book.cancelled' | translate" [text]="when(shown)" data-testid="manage-cancelled">
            @if (shown.slug) { <a class="btn-primary" [routerLink]="['/book', shown.slug]">{{ 'book.again' | translate }}</a> }
          </base-message>
        } @else {
          <h1 class="page-title" dir="auto">{{ shown.page_name }}</h1>
          <p class="notice" data-tone="accent" data-testid="manage-when"><i class="las la-calendar" aria-hidden="true"></i><strong>{{ when(shown) }}</strong></p>
          @if (moved()) {
            <p class="notice" data-tone="good" role="status" data-testid="manage-moved"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'book.moved' | translate }}</p>
          }
          @if (error(); as message) {
            <p class="notice" data-tone="danger" role="alert" data-testid="manage-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
          }
          @if (over()) {
            <p class="page-lead" data-testid="manage-over">{{ 'book.past' | translate }}</p>
          } @else if (to(); as time) {
            <p class="page-lead">{{ 'book.moveAsk' | translate: { when: when(time) } }}</p>
            <div class="btn-row">
              <button type="button" class="btn-primary" data-testid="manage-move" [disabled]="busy()" (click)="move(time)">{{ (busy() ? 'book.moving' : 'book.move') | translate }}</button>
              <button type="button" class="btn" [disabled]="busy()" (click)="to.set(null)">{{ 'book.another' | translate }}</button>
            </div>
          } @else if (times(); as free) {
            @if (nothingFree()) {
              <base-message kind="empty" icon="las la-calendar" [heading]="'book.none' | translate" [text]="'book.noneText' | translate" data-testid="manage-none" />
            } @else {
              <xrm-meeting-times [times]="free" [more]="later" [(zone)]="zone" (chosen)="to.set($event)" />
            }
            <div class="btn-row"><button type="button" class="btn" data-testid="manage-keep" (click)="times.set(null)">{{ 'book.keep' | translate }}</button></div>
          } @else {
            <div class="public-form">
              <button type="button" class="btn-primary" data-testid="manage-reschedule" [disabled]="busy()" (click)="showTimes()">{{ 'book.another' | translate }}</button>
              <button type="button" class="btn" data-testid="manage-cancel" [disabled]="busy()" (click)="cancel()">{{ 'book.cancel' | translate }}</button>
            </div>
          }
        }
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else {
        <base-message kind="loading" />
      }
    </base-public-page>
  `,
  styles: `.notice { margin-block-start: 1rem; }`,
})
export class BookManageComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);

  /** The signed token, from the route. */
  readonly token = input.required<string>();

  readonly booking = signal<ManagedBooking | null>(null);
  /** The link names no booking, or no longer. */
  readonly missing = signal(false);
  readonly zone = signal(ownTimeZone());
  /** The times it can move to, once somebody wants to move it. */
  readonly times = signal<FreeTimes | null>(null);
  /** The new time, before it is confirmed. */
  readonly to = signal<Slot | null>(null);
  readonly moved = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  /** The meeting has begun: nothing about it can change. */
  protected readonly over = computed(() => Date.parse(this.booking()?.start ?? '') <= Date.now());
  protected readonly nothingFree = computed(() => {
    const free = this.times();
    return !!free && !free.slots.length && Date.parse(free.complete_until) >= Date.parse(free.bookable_until);
  });
  protected readonly later = (from: string, to: string) => this.sdk.get<FreeTimes>(this.path('/times'), { query: { from, to } });

  ngOnInit(): void {
    this.load();
  }

  private path(suffix = ''): string {
    return `/api/v1/booking/manage/${encodeURIComponent(this.token())}${suffix}`;
  }

  load(): void {
    this.error.set(null);
    this.sdk.get<ManagedBooking>(this.path()).subscribe({
      next: booking => this.booking.set(booking),
      error: (e: ApiError) => this.refused(e),
    });
  }

  protected when(slot: Slot): string {
    return meetingTime(slot.start, slot.end, this.lang.intlLocale(), this.zone());
  }

  showTimes(): void {
    this.busy.set(true);
    this.error.set(null);
    this.moved.set(false);
    this.sdk.get<FreeTimes>(this.path('/times')).subscribe({
      next: free => {
        this.busy.set(false);
        this.times.set(free);
      },
      error: (e: ApiError) => this.refused(e),
    });
  }

  move(slot: Slot): void {
    this.send('/reschedule', { start: slot.start }, () => this.moved.set(true));
  }

  async cancel(): Promise<void> {
    const booking = this.booking();
    if (!booking || this.busy()) return;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('book.cancelAsk'), message: this.when(booking),
      confirmText: this.lang.translate('book.cancel'), cancelText: this.lang.translate('book.keepMeeting'), variant: 'danger',
    });
    if (sure) this.send('/cancel', {});
  }

  private send(suffix: string, body: object, then?: () => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.moved.set(false);
    this.sdk.post<ManagedBooking>(this.path(suffix), { body: { ...body, time_zone: this.zone(), language: this.lang.current() } }).subscribe({
      next: booking => {
        this.busy.set(false);
        this.booking.set(booking);
        this.times.set(null);
        this.to.set(null);
        then?.();
      },
      error: (e: ApiError) => {
        if (suffix === '/reschedule' && (e.status === 409 || e.status === 422)) {
          // The time went, or the meeting itself changed meanwhile: look again.
          this.to.set(null);
          this.load();
          this.showTimes();
          this.error.set(this.lang.translate('book.taken'));
        } else {
          this.refused(e);
        }
      },
    });
  }

  private refused(e: ApiError): void {
    this.busy.set(false);
    if (e.status === 404) this.missing.set(true);
    else if (e.status === 409) this.load();
    else this.error.set(this.lang.errorText(e));
  }
}
