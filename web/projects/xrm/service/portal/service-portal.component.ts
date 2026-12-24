import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { challengeToken } from '@attome/base/pow';
import { MessageComponent, PublicPageComponent, StatusComponent, Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

/** A service everybody may see (`GET /api/v1/service-portal/offerings`). */
export interface OfferedService {
  id: string;
  name: string;
  category: string | null;
  description: string | null;
  /** Somebody without an account may ask for it. */
  takes_requests: boolean;
}

/** How a request stands (`GET /api/v1/service-portal/status`). */
export interface RequestStatus {
  title: string;
  status: string;
  reference: string | null;
  created_at: string | null;
}

interface Accepted { status_token: string; reference: string | null }

/** The team's own states, as whoever asked would say them. */
const STATES: Readonly<Record<string, Tone>> = { new: 'info', triaged: 'info', converted: 'good', rejected: 'neutral' };

/**
 * M70, D-423: the service portal at `/portal`. No session: a visitor reads
 * which services there are, asks for one of those that take requests from
 * outside (G2-T1), and sees how a request stands. What they asked for is
 * known only by its tracking code, which the page keeps after the `#` of the
 * address: a browser never sends that part to a server.
 */
@Component({
  selector: 'xrm-service-portal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, RouterLink, StatusComponent, TranslatePipe],
  template: `
    <base-public-page size="wide">
      @if (code()) {
        @if (request.problem()?.status === 404) {
          <base-message kind="empty" icon="las la-unlink" [heading]="'servicePortal.unknown' | translate" [text]="'servicePortal.unknownText' | translate" data-testid="portal-unknown" />
        } @else if (request.error(); as message) {
          <base-message kind="error" [text]="message" (retry)="again()" />
        } @else if (request.value(); as shown) {
          <h1 class="page-title" dir="auto">{{ shown.title }}</h1>
          <p class="page-lead">{{ 'servicePortal.says.' + stateOf(shown) | translate }}</p>
          <dl class="facts" data-testid="portal-status">
            <dt>{{ 'servicePortal.state' | translate }}</dt>
            <dd><base-status [tone]="tones[stateOf(shown)]" [label]="'servicePortal.is.' + stateOf(shown) | translate" /></dd>
            @if (shown.reference) { <dt>{{ 'servicePortal.number' | translate }}</dt><dd>{{ shown.reference }}</dd> }
            @if (shown.created_at) { <dt>{{ 'servicePortal.asked' | translate }}</dt><dd>{{ format.day(shown.created_at) }}</dd> }
          </dl>
        } @else {
          <base-message kind="loading" />
        }
        <div class="btn-row"><a class="btn" routerLink="/portal" data-testid="portal-all">{{ 'servicePortal.all' | translate }}</a></div>
      } @else if (sent(); as done) {
        <base-message kind="empty" icon="las la-check-circle" [heading]="'servicePortal.sent' | translate" [text]="done.reference ? ('servicePortal.sentAs' | translate: { reference: done.reference }) : ''" data-testid="portal-sent" />
        <div class="field">
          <label for="portal-link">{{ 'servicePortal.link' | translate }}</label>
          <div class="with-buttons">
            <input id="portal-link" type="text" readonly dir="ltr" data-testid="portal-link" [value]="linkTo(done.status_token)" />
            <button type="button" class="btn" data-testid="portal-copy" (click)="copy(linkTo(done.status_token))">{{ (copied() ? 'servicePortal.copied' : 'servicePortal.copy') | translate }}</button>
          </div>
          <span class="hint">{{ 'servicePortal.keep' | translate }}</span>
        </div>
        <div class="btn-row"><a class="btn-primary" routerLink="/portal" [fragment]="done.status_token" data-testid="portal-follow" (click)="sent.set(null)">{{ 'servicePortal.follow' | translate }}</a></div>
      } @else if (asking(); as service) {
        <h1 class="page-title" dir="auto">{{ service.name }}</h1>
        @if (service.description) { <p class="page-lead" dir="auto">{{ service.description }}</p> }
        <form class="public-form" data-testid="portal-form" (submit)="$event.preventDefault(); send(service)">
          <label class="field"><span>{{ 'servicePortal.what' | translate }}</span>
            <input required maxlength="200" data-testid="portal-title" [value]="title()" (input)="title.set($any($event.target).value)" />
          </label>
          <label class="field"><span>{{ 'servicePortal.details' | translate }}</span>
            <textarea rows="4" maxlength="10000" data-testid="portal-details" [value]="details()" (input)="details.set($any($event.target).value)"></textarea>
          </label>
          <label class="field"><span>{{ 'servicePortal.name' | translate }}</span>
            <input maxlength="200" autocomplete="name" data-testid="portal-name" [value]="name()" (input)="name.set($any($event.target).value)" />
          </label>
          <label class="field"><span>{{ 'servicePortal.email' | translate }}</span>
            <input type="email" dir="ltr" maxlength="200" autocomplete="email" data-testid="portal-email" [value]="email()" (input)="email.set($any($event.target).value.trim())" />
            <span class="hint">{{ 'servicePortal.emailHint' | translate }}</span>
          </label>
          @if (refused(); as message) {
            <p class="notice" data-tone="danger" role="alert" data-testid="portal-refused"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
          }
          <div class="btn-row">
            <button type="submit" class="btn-primary" data-testid="portal-send" [disabled]="busy() || !title().trim()">{{ (busy() ? 'servicePortal.sending' : 'servicePortal.send') | translate }}</button>
            <button type="button" class="btn" data-testid="portal-back" [disabled]="busy()" (click)="ask(null)">{{ 'servicePortal.another' | translate }}</button>
          </div>
        </form>
      } @else {
        <div class="page-stack">
          <div>
            <h1 class="page-title">{{ 'servicePortal.title' | translate }}</h1>
            <p class="page-lead">{{ 'servicePortal.lead' | translate }}</p>
          </div>
          @if (services.error(); as message) {
            <base-message kind="error" [text]="message" (retry)="again()" />
          } @else if (services.value(); as offered) {
            @if (offered.length) {
              <ul class="row-list" data-testid="portal-services">
                @for (service of offered; track service.id) {
                  <li>
                    <span class="row-text">
                      <strong dir="auto">{{ service.name }}</strong>
                      @if (service.description) { <span class="row-note" dir="auto">{{ service.description }}</span> }
                    </span>
                    @if (service.category) { <span class="chip" dir="auto">{{ service.category }}</span> }
                    @if (service.takes_requests) {
                      <button type="button" class="btn btn-sm" data-testid="portal-ask" [attr.aria-label]="'servicePortal.askFor' | translate: { name: service.name }" (click)="ask(service)">{{ 'servicePortal.ask' | translate }}</button>
                    }
                  </li>
                }
              </ul>
            } @else {
              <base-message kind="empty" icon="las la-concierge-bell" [heading]="'servicePortal.none' | translate" [text]="'servicePortal.noneText' | translate" data-testid="portal-none" />
            }
          } @else {
            <base-message kind="loading" />
          }
          <form class="field" (submit)="$event.preventDefault(); open(box.value)">
            <label for="portal-code">{{ 'servicePortal.known' | translate }}</label>
            <div class="with-buttons">
              <input #box id="portal-code" type="text" required dir="ltr" autocomplete="off" spellcheck="false" data-testid="portal-code" [attr.aria-describedby]="'portal-code-hint'" />
              <button type="submit" class="btn" data-testid="portal-open">{{ 'servicePortal.show' | translate }}</button>
            </div>
            <span class="hint" id="portal-code-hint">{{ 'servicePortal.codeHint' | translate }}</span>
          </form>
        </div>
      }
    </base-public-page>
  `,
  styles: `
    .row-list { margin-inline: -1rem; }
    .facts { margin-block-start: 1.25rem; }
  `,
})
export class ServicePortalComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly doc = inject(DOCUMENT);
  protected readonly format = inject(LocalFormat);
  protected readonly tones = STATES;

  /** The tracking code of the request the page shows, from the address. */
  protected readonly code = toSignal(inject(ActivatedRoute).fragment, { initialValue: null });

  private readonly turn = signal(0);
  protected readonly services = answerTo(() => ({ turn: this.turn() }), () => this.sdk.get<OfferedService[]>('/api/v1/service-portal/offerings'));
  protected readonly request = answerTo(
    () => {
      const token = this.code();
      return token ? { token, turn: this.turn() } : null;
    },
    ({ token }) => this.sdk.get<RequestStatus>('/api/v1/service-portal/status', { query: { token } }));

  /** The service being asked for. */
  protected readonly asking = signal<OfferedService | null>(null);
  protected readonly title = signal('');
  protected readonly details = signal('');
  protected readonly name = signal('');
  protected readonly email = signal('');
  protected readonly busy = signal(false);
  protected readonly refused = signal<string | null>(null);
  protected readonly sent = signal<Accepted | null>(null);
  protected readonly copied = signal(false);

  protected again(): void {
    this.turn.update(turn => turn + 1);
  }

  protected stateOf({ status }: RequestStatus): string {
    return status in STATES ? status : 'new';
  }

  protected ask(service: OfferedService | null): void {
    this.refused.set(null);
    this.asking.set(service);
  }

  /** Shows a request by what was pasted: its code, or the whole link. */
  protected open(pasted: string): void {
    const code = pasted.replace(/\s+/g, '').split('#').at(-1);
    if (code) void this.router.navigate(['/portal'], { fragment: code });
  }

  protected linkTo(code: string): string {
    return `${this.doc.location.origin}${this.router.serializeUrl(this.router.createUrlTree(['/portal'], { fragment: code }))}`;
  }

  protected copy(link: string): void {
    // Refused (no permission, plain http): the link stays on screen to copy by hand.
    this.doc.defaultView?.navigator.clipboard?.writeText(link).then(() => this.copied.set(true), () => this.copied.set(false));
  }

  protected async send(service: OfferedService): Promise<void> {
    if (this.busy() || !this.title().trim()) return;
    this.busy.set(true);
    this.refused.set(null);
    const captcha_token = await challengeToken(this.sdk);
    this.sdk.post<Accepted>(`/api/v1/service-portal/offerings/${service.id}/requests`, { body: {
      title: this.title().trim(), description: this.details().trim() || null, name: this.name().trim() || null, email: this.email() || null, captcha_token,
    } }).subscribe({
      next: accepted => {
        this.busy.set(false);
        this.asking.set(null);
        this.title.set('');
        this.details.set('');
        this.copied.set(false);
        this.sent.set(accepted);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        const own = e.status === 404 ? 'gone' : e.status === 429 ? 'busy' : e.status === 422 && /email/.test(e.message) ? 'badEmail' : null;
        this.refused.set(own ? this.lang.translate(`servicePortal.${own}`) : this.lang.errorText(e));
      },
    });
  }
}
