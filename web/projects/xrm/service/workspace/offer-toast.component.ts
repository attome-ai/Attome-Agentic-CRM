import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiError, LangService, SdkService, TranslatePipe, type Page } from '@attome/base';
import { catchError, interval, of, startWith, switchMap } from 'rxjs';

/** `attome_service::router::QueueOffer` (J10-T1). */
export interface WorkOffer {
  id: string;
  item_id: string;
  queue_id: string;
  channel: string;
  status: string;
  offered_at: string;
  expires_at: string;
  record_entity: string | null;
  record_id: string | null;
}

/** What accepting an offer opens. */
export interface AcceptedOffer {
  entity: string;
  recordId: string;
  title: string;
}

/** How often the open offers are read. */
export const OFFER_POLL_MS = 5000;

/** Whole seconds left before `expiresAt` at `nowMs`, never below zero. Pure. */
export function secondsLeft(expiresAt: string, nowMs: number): number {
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) ? 0 : Math.max(0, Math.ceil((at - nowMs) / 1000));
}

/** The offer to show: the soonest to expire still open at `nowMs`. Pure. */
export function currentOffer(offers: readonly WorkOffer[], nowMs: number): WorkOffer | null {
  return [...offers]
    .filter(o => o.status === 'offered' && secondsLeft(o.expires_at, nowMs) > 0)
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0] ?? null;
}

/**
 * J10-T2: the work offer toast. Reads the caller's open offers from the
 * unified router (J10-T1) every few seconds and shows the soonest with a
 * live countdown; Accept takes it and emits the record to open as a
 * session, Decline passes it to the next agent.
 */
@Component({
  selector: 'xrm-service-offer-toast',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (offer(); as o) {
      <section class="card offer" role="alertdialog" aria-live="assertive" aria-labelledby="offer-title" aria-describedby="offer-left" [attr.data-offer]="o.id">
        <i class="offer-icon" [class]="icon(o.channel)" aria-hidden="true"></i>
        <div class="row-text">
          <strong id="offer-title">{{ 'serviceOffer.title' | translate }}: {{ 'serviceOffer.channel.' + o.channel | translate }}</strong>
          <span class="row-note" id="offer-left" data-testid="offer-left">{{ 'serviceOffer.left' | translate: { seconds: left() } }}</span>
        </div>
        <div class="btn-row">
          <button type="button" class="btn-primary" data-testid="offer-accept" [disabled]="busy()" (click)="accept(o)">{{ 'serviceOffer.accept' | translate }}</button>
          <button type="button" class="btn" data-testid="offer-decline" [disabled]="busy()" (click)="decline(o)">{{ 'serviceOffer.decline' | translate }}</button>
        </div>
      </section>
    }
    @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
  `,
  styles: `
    :host { display: contents; }
    /* It waits a few seconds only, so it stands above the page wherever a person has scrolled to. */
    .offer { position: fixed; inset-block-end: 1.5rem; inset-inline-end: 1.5rem; z-index: 40; display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; max-inline-size: calc(100vw - 2rem); border-color: var(--color-accent); box-shadow: var(--shadow-pop); }
    .offer-icon { color: var(--color-accent); font-size: 1.5rem; }
    @media (max-width: 720px) { .offer { inset-block-end: 5rem; inset-inline: 1rem; } }
  `,
})
export class OfferToastComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly accepted = output<AcceptedOffer>();

  readonly offers = signal<WorkOffer[]>([]);
  readonly now = signal(Date.now());
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly offer = computed(() => currentOffer(this.offers(), this.now()));
  readonly left = computed(() => {
    const o = this.offer();
    return o ? secondsLeft(o.expires_at, this.now()) : 0;
  });

  constructor() {
    const destroy = inject(DestroyRef);
    interval(OFFER_POLL_MS).pipe(
      startWith(0),
      switchMap(() => this.sdk.getBackground<Page<WorkOffer>>('/api/v1/queue-offers/mine').pipe(catchError(() => of(null)))),
      takeUntilDestroyed(destroy),
    ).subscribe(page => {
      if (page) this.offers.set(page.items);
    });
    interval(1000).pipe(takeUntilDestroyed(destroy)).subscribe(() => this.now.set(Date.now()));
  }

  icon(channel: string): string {
    switch (channel) {
      case 'chat': return 'las la-comments';
      case 'call': return 'las la-phone';
      case 'email': return 'las la-envelope';
      case 'social': return 'las la-hashtag';
      default: return 'las la-inbox';
    }
  }

  accept(o: WorkOffer): void {
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<WorkOffer>(`/api/v1/queue-offers/${encodeURIComponent(o.id)}/accept`, { body: {} }).subscribe({
      next: taken => {
        this.busy.set(false);
        this.offers.update(list => list.filter(x => x.id !== o.id));
        const entity = taken.record_entity ?? o.record_entity;
        const recordId = taken.record_id ?? o.record_id;
        if (entity && recordId) {
          this.accepted.emit({ entity, recordId, title: this.lang.translate('serviceOffer.channel.' + o.channel) });
        }
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.offers.update(list => list.filter(x => x.id !== o.id));
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  decline(o: WorkOffer): void {
    this.busy.set(true);
    this.sdk.post<WorkOffer>(`/api/v1/queue-offers/${encodeURIComponent(o.id)}/decline`, { body: {} }).subscribe({
      next: () => { this.busy.set(false); this.offers.update(list => list.filter(x => x.id !== o.id)); },
      error: () => { this.busy.set(false); this.offers.update(list => list.filter(x => x.id !== o.id)); },
    });
  }
}
