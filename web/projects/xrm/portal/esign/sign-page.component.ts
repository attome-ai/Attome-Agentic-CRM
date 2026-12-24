import { ChangeDetectionStrategy, Component, ElementRef, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe, plainCode } from '@attome/base';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

/** A document to sign (`SignerDocument`). */
export interface SignDocument {
  document_id: string;
  name: string;
  sha256: string;
  /** The file, for 15 minutes. */
  download_url: string;
}

/** What the signer sees (`GET /api/v1/esign/sign/{token}`). */
export interface SignerView {
  envelope_title: string;
  envelope_status: string;
  signer_name: string;
  signer_status: string;
  may_sign: boolean;
  documents: SignDocument[];
}

/** The answer to an action (`POST /api/v1/esign/sign/{token}`). */
export interface SignerActionDone {
  result: 'code_sent' | 'signed' | 'declined';
  envelope_status: string;
}

/** Links to the documents are asked for again before they are over. */
const LINKS_LAST = 14 * 60_000;

/** Whether the code looks complete: six digits, in any digits people write. Pure. */
export function codeComplete(code: string): boolean {
  return /^\d{6}$/.test(plainCode(code));
}

/** Where a signer's document stands, as the page says it. Pure. */
export function standing(view: SignerView): { key: string; icon: string } {
  if (view.signer_status === 'signed') return { key: view.envelope_status === 'completed' ? 'allSigned' : 'signed', icon: 'las la-check-circle' };
  if (view.signer_status === 'declined') return { key: 'declinedByYou', icon: 'las la-times-circle' };
  if (view.envelope_status === 'declined') return { key: 'declined', icon: 'las la-times-circle' };
  if (view.envelope_status === 'sent') return { key: 'notYourTurn', icon: 'las la-clock' };
  return { key: 'withdrawn', icon: 'las la-times-circle' };
}

/**
 * The page a signer's emailed link opens (roadmap K4-T1): the documents to
 * read, then "send me a code", and with the six-digit code and their typed
 * name they sign, or refuse with a reason. No sign-in: the link and the
 * emailed code are the authority. A signer whose turn has not come, or who
 * has signed, sees where things stand and can still read the documents.
 */
@Component({
  selector: 'xrm-esign-sign-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, TranslatePipe],
  template: `
    <base-public-page data-testid="es">
      @if (over()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'esignSign.over' | translate" [text]="'esignSign.overText' | translate" data-testid="es-invalid" />
      } @else if (view(); as shown) {
        <h1 class="page-title" dir="auto">{{ shown.envelope_title }}</h1>
        @if (shown.may_sign) {
          <p class="page-lead">{{ 'esignSign.hello' | translate: { name: shown.signer_name } }}</p>
        } @else {
          <p class="notice" [attr.data-tone]="shown.signer_status === 'signed' ? 'good' : 'info'" role="status" data-testid="es-status"><i [class]="stands().icon" aria-hidden="true"></i>{{ 'esignSign.' + stands().key | translate }}</p>
        }
        <div class="file-stack">
          @for (each of shown.documents; track each.document_id) {
            <a class="file-row" target="_blank" rel="noopener" data-testid="es-document" [href]="each.download_url" (click)="refresh($event)">
              <i class="las la-file-alt" aria-hidden="true"></i><span class="file-name" dir="auto">{{ each.name }}</span><span>{{ 'esignSign.open' | translate }}</span>
            </a>
          }
        </div>
        @if (shown.may_sign) {
          <form class="public-form" (submit)="$event.preventDefault(); act()">
            @if (codeSent()) {
              @if (declining()) {
                <label class="field"><span>{{ 'esignSign.reason' | translate }}</span>
                  <textarea rows="3" maxlength="1000" data-testid="es-reason" [value]="reason()" (input)="reason.set($any($event.target).value)"></textarea>
                </label>
              } @else {
                <label class="field"><span>{{ 'esignSign.typedName' | translate }}</span>
                  <input required maxlength="200" autocomplete="name" data-testid="es-name" [value]="typedName()" (input)="typedName.set($any($event.target).value)" />
                </label>
              }
              <label class="field"><span>{{ 'esignSign.code' | translate }}</span>
                <input #codeField required dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="12" aria-describedby="es-code-hint" data-testid="es-code-input"
                       [value]="code()" (input)="code.set($any($event.target).value)" />
                <span class="hint" id="es-code-hint" role="status" data-testid="es-code-sent">{{ 'esignSign.codeSent' | translate }}</span>
              </label>
            }
            @if (error(); as message) {
              <p class="notice" data-tone="danger" role="alert" data-testid="es-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
            }
            @if (!codeSent()) {
              <p class="muted">{{ 'esignSign.why' | translate }}</p>
              <button type="button" class="btn-primary" data-testid="es-code" [disabled]="busy()" (click)="sendCode()">{{ 'esignSign.sendCode' | translate }}</button>
            } @else if (declining()) {
              <button type="submit" class="btn-danger-fill" data-testid="es-decline" [disabled]="busy() || !complete()">{{ 'esignSign.decline' | translate }}</button>
              <button type="button" class="btn" data-testid="es-back" [disabled]="busy()" (click)="declining.set(false)">{{ 'esignSign.back' | translate }}</button>
            } @else {
              <button type="submit" class="btn-primary" data-testid="es-sign" [disabled]="busy() || !complete() || !typedName().trim()">{{ (busy() ? 'esignSign.signing' : 'esignSign.sign') | translate }}</button>
              <button type="button" class="btn" data-testid="es-refuse" [disabled]="busy()" (click)="declining.set(true)">{{ 'esignSign.refuse' | translate }}</button>
              <button type="button" class="btn-text" data-testid="es-again" [disabled]="busy()" (click)="sendCode()">{{ 'esignSign.again' | translate }}</button>
            }
          </form>
        }
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else {
        <base-message kind="loading" />
      }
    </base-public-page>
  `,
  styles: `
    .file-stack { margin-block-start: 1.25rem; }
    .file-row { color: inherit; text-decoration: none; }
    .file-row > :last-child { color: var(--color-accent); font-size: var(--text-label); font-weight: 600; }
    .file-row:hover { border-color: var(--color-accent); }
    .muted, .notice { margin: 0; }
    h1 + .notice { margin-block-start: 1rem; }
  `,
})
export class SignPageComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  /** The signer's link token (route parameter). */
  readonly token = input.required<string>();

  readonly view = signal<SignerView | null>(null);
  /** The link names nothing to sign. */
  readonly over = signal(false);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly codeSent = signal(false);
  /** The signer means to refuse. */
  readonly declining = signal(false);
  readonly code = signal('');
  readonly typedName = signal('');
  readonly reason = signal('');

  protected readonly complete = computed(() => codeComplete(this.code()));
  protected readonly stands = computed(() => standing(this.view()!));
  private readonly codeField = viewChild<ElementRef<HTMLInputElement>>('codeField');
  private readAt = 0;

  ngOnInit(): void {
    this.load();
  }

  private path(): string {
    return `/api/v1/esign/sign/${encodeURIComponent(this.token())}`;
  }

  load(): void {
    this.error.set(null);
    this.sdk.get<SignerView>(this.path()).subscribe({
      next: view => {
        this.readAt = Date.now();
        this.view.set(view);
      },
      error: (e: ApiError) => this.refused(e),
    });
  }

  /** The links to the documents end after a while: get new ones instead of opening an old one. */
  protected refresh(event: Event): void {
    if (Date.now() - this.readAt < LINKS_LAST) return;
    event.preventDefault();
    this.load();
    this.error.set(this.lang.translate('esignSign.openAgain'));
  }

  sendCode(): void {
    this.send({ action: 'code' }, () => {
      this.code.set('');
      this.codeSent.set(true);
      setTimeout(() => this.codeField()?.nativeElement.focus());
    });
  }

  act(): void {
    if (!this.codeSent() || !this.complete()) return;
    const code = plainCode(this.code());
    if (this.declining()) this.send({ action: 'decline', code, reason: this.reason().trim() || null }, () => this.load());
    else if (this.typedName().trim()) this.send({ action: 'sign', code, typed_name: this.typedName().trim() }, () => this.load());
  }

  private send(body: { action: string; [name: string]: unknown }, then: () => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<SignerActionDone>(this.path(), { body }).subscribe({
      next: () => {
        this.busy.set(false);
        then();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        if (e.status === 422) {
          this.error.set(this.lang.translate('esignSign.wrongCode'));
        } else if (e.status === 409 && body.action === 'code' && this.view()?.may_sign) {
          // One code a minute: the one sent just now still works.
          this.codeSent.set(true);
          this.error.set(this.lang.translate('esignSign.wait'));
        } else if (e.status === 409) {
          // Somebody refused or withdrew it meanwhile: show where it stands.
          this.load();
        } else {
          this.refused(e);
        }
      },
    });
  }

  private refused(e: ApiError): void {
    if (e.status === 404) this.over.set(true);
    else this.error.set(this.lang.errorText(e));
  }
}
