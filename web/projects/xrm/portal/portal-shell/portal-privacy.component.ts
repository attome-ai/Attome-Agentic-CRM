import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ApiError, DayPipe, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent, StatusComponent, type Tone } from '@attome/base/ui';

import { type PortalPrivacyRequest, PortalSiteService } from './portal-site.service';

/** The kinds of request a person may make about their own data. */
export const PRIVACY_REQUEST_TYPES = ['access', 'portability', 'rectification', 'restriction', 'objection', 'erasure'] as const;

const TONES: Readonly<Record<string, Tone>> = { pending: 'info', blocked: 'warning', fulfilled: 'good', rejected: 'danger' };

/**
 * R1-T2 — `/p/:keyword/privacy`: the signed-in person asks about their own
 * personal data (a copy, portability, correction, restriction, objection or
 * erasure), giving their password again to prove it is them, and follows
 * each request's status and deadline. Staff work the requests with every
 * other data subject request.
 */
@Component({
  selector: 'xrm-portal-privacy',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, MessageComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'portal-privacy' },
  template: `
    <base-page-header [heading]="'portalSite.privacy' | translate" [lead]="'portalSite.privacyLead' | translate" />
    <form class="card field-stack" (submit)="$event.preventDefault(); submit()">
      <label class="field">
        <span>{{ 'portalSite.privacyType' | translate }}</span>
        <select id="pv-type" (change)="type.set($any($event.target).value)">
          @for (t of types; track t) { <option [value]="t" [selected]="t === type()">{{ 'portalSite.privacyTypes.' + t | translate }}</option> }
        </select>
      </label>
      <label class="field">
        <span>{{ 'portalSite.password' | translate }}</span>
        <input id="pv-password" type="password" autocomplete="current-password" dir="ltr" required
               [value]="password()" (input)="password.set($any($event.target).value)" />
        <span class="hint">{{ 'portalSite.privacyPassword' | translate }}</span>
      </label>
      @if (sent()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'portalSite.privacySent' | translate }}</p> }
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      <div><button type="submit" class="btn-primary" [disabled]="busy() || !password()" data-request>{{ 'portalSite.privacySend' | translate }}</button></div>
    </form>
    <section class="card">
      <h2>{{ 'portalSite.privacyMine' | translate }}</h2>
      @if (requests(); as list) {
        @if (list.length) {
          <ul class="row-list">
            @for (r of list; track r.id) {
              <li [attr.data-request-id]="r.id">
                <span class="row-text">
                  <strong>{{ 'portalSite.privacyTypes.' + r.request_type | translate }}</strong>
                  <span class="row-note">{{ 'portalSite.privacyAsked' | translate: { day: r.requested_at | day } }}@if (r.due_at && r.status === 'pending') { · {{ 'portalSite.privacyDue' | translate: { day: r.due_at | day } }} }</span>
                </span>
                <base-status [state]="r.status" [label]="'portalSite.privacyStatus.' + r.status | translate" [tone]="tones[r.status]" />
              </li>
            }
          </ul>
        } @else { <p class="muted">{{ 'portalSite.privacyNone' | translate }}</p> }
      } @else if (failed(); as message) {
        <base-message kind="error" [text]="message" (retry)="ngOnInit()" />
      } @else {
        <base-message kind="loading" [rows]="2" />
      }
    </section>
  `,
  styles: `.card { max-inline-size: 48rem; }`,
})
export class PortalPrivacyComponent implements OnInit {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);

  protected readonly types = PRIVACY_REQUEST_TYPES;
  protected readonly tones = TONES;
  readonly type = signal<string>('access');
  readonly password = signal('');
  /** `null` until they are read. */
  readonly requests = signal<PortalPrivacyRequest[] | null>(null);
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  ngOnInit(): void {
    const keyword = this.site.keyword();
    if (!keyword) return;
    this.failed.set(null);
    this.site.privacyRequests(keyword).subscribe({
      next: list => this.requests.set(list),
      error: (e: ApiError) => this.failed.set(this.lang.errorText(e)),
    });
  }

  submit(): void {
    const keyword = this.site.keyword();
    if (!keyword || !this.password() || this.busy()) return;
    this.busy.set(true);
    this.sent.set(false);
    this.error.set(null);
    this.site.requestPrivacy(keyword, this.type(), this.password()).subscribe({
      next: created => {
        this.busy.set(false);
        this.password.set('');
        this.sent.set(true);
        this.requests.update(list => [created, ...(list ?? [])]);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        // Only the server's words tell a wrong password from another refusal.
        this.error.set(e.status === 422 && /password/i.test(e.message) ? this.lang.translate('portalSite.wrongPassword') : this.lang.errorText(e));
      },
    });
  }
}
