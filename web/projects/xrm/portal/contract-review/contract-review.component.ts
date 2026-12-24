import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

/** Something that was sent through this link. */
export interface ReviewEntry {
  kind: 'comment' | 'upload';
  body: string | null;
  file_name: string | null;
  created_at: string;
}

/** `GET /api/v1/contract/review/{token}`. */
export interface ReviewView {
  contract_title: string;
  round: number;
  expires_at: string;
  /** The latest version with a file; its address works for 15 minutes. */
  version: { version_no: number | null; download_url: string | null } | null;
  entries: ReviewEntry[];
}

/** The largest file the server takes. */
export const MAX_FILE_BYTES = 7_000_000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** A little less than the address of the file works. */
const LINK_LASTS = 14 * 60_000;

/** A file's bytes as base64. */
function encoded(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',').at(-1) ?? '');
    reader.onerror = () => reject(new Error('unreadable file'));
    reader.readAsDataURL(file);
  });
}

/**
 * What the other side of a contract opens from the review link they were
 * emailed: the version to read, what they have said so far, a comment, and
 * their own version, which ends the round and with it the link. No sign-in:
 * the link is the authority.
 */
@Component({
  selector: 'xrm-contract-review',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, TranslatePipe],
  template: `
    <base-public-page size="wide">
      @if (done()) {
        <base-message kind="empty" icon="las la-check-circle" [heading]="'contractReview.done' | translate" [text]="'contractReview.doneText' | translate" data-testid="cr-done" />
      } @else if (over()) {
        <base-message kind="empty" icon="las la-unlink" [heading]="'contractReview.over' | translate" [text]="'contractReview.overText' | translate" data-testid="cr-missing" />
      } @else if (view(); as shown) {
        <h1 class="page-title" dir="auto">{{ shown.contract_title }}</h1>
        <p class="page-lead">{{ 'contractReview.lead' | translate: { day: format.day(shown.expires_at) } }}</p>
        <div class="page-stack parts">
          @if (shown.version?.download_url; as address) {
            <a class="file-row" target="_blank" rel="noopener" data-testid="cr-file" [href]="address" (click)="refresh($event)">
              <i class="las la-file-alt" aria-hidden="true"></i>
              <span class="file-name">{{ shown.version.version_no ? ('contractReview.version' | translate: { n: shown.version.version_no }) : ('contractReview.file' | translate) }}</span>
              <span class="open">{{ 'contractReview.open' | translate }}</span>
            </a>
          } @else {
            <p class="muted">{{ 'contractReview.noFile' | translate }}</p>
          }
          @if (error(); as message) {
            <p class="notice" data-tone="danger" role="alert" data-testid="cr-error"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
          }
          @if (shown.entries.length) {
            <h2>{{ 'contractReview.said' | translate }}</h2>
            <ol class="timeline" data-testid="cr-entries">
              @for (entry of shown.entries; track $index) {
                <li>
                  <strong dir="auto">{{ entry.kind === 'upload' ? entry.file_name : entry.body }}</strong>
                  <span class="row-note">{{ format.moment(entry.created_at) }}</span>
                </li>
              }
            </ol>
          }
          <form class="field-stack" (submit)="$event.preventDefault(); say()">
            <label class="field"><span>{{ 'contractReview.comment' | translate }}</span>
              <textarea rows="4" maxlength="4000" data-testid="cr-comment" [value]="comment()" (input)="comment.set($any($event.target).value)"></textarea>
            </label>
            <div><button type="submit" class="btn" data-testid="cr-say" [disabled]="busy() || !comment().trim()">{{ 'contractReview.say' | translate }}</button></div>
          </form>
          <h2>{{ 'contractReview.yours' | translate }}</h2>
          <p class="muted">{{ 'contractReview.yoursText' | translate }}</p>
          <div>
            <input #file id="cr-file" type="file" class="visually-hidden" accept=".pdf,.docx" data-testid="cr-choose" [disabled]="busy()" (change)="choose(file.files?.item(0) ?? null); file.value = ''" />
            <label class="file-drop" for="cr-file"><i class="las la-file-upload" aria-hidden="true"></i><span class="file-name" dir="auto">{{ chosen()?.name ?? ('contractReview.choose' | translate) }}</span></label>
          </div>
          <div><button type="button" class="btn-primary" data-testid="cr-send" [disabled]="busy() || !chosen()" (click)="sendVersion()">{{ (busy() ? 'contractReview.sending' : 'contractReview.send') | translate }}</button></div>
        </div>
      } @else if (error(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else {
        <base-message kind="loading" />
      }
    </base-public-page>
  `,
  styles: `
    .parts { margin-block-start: 1.25rem; }
    .file-row { color: inherit; text-decoration: none; }
    .file-row:hover { border-color: var(--color-accent); }
    .open { color: var(--color-accent); font-size: var(--text-label); font-weight: 600; }
    .notice, .muted { margin: 0; }
    .timeline strong { font-weight: 400; white-space: pre-line; overflow-wrap: anywhere; }
  `,
})
export class ContractReviewComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly dialog = inject(DialogService);
  protected readonly format = inject(LocalFormat);

  /** The review link's token, from the route. */
  readonly token = input.required<string>();

  readonly view = signal<ReviewView | null>(null);
  /** The link is unknown, over, or its round has ended; the page never says which. */
  readonly over = signal(false);
  /** Their version is sent. */
  readonly done = signal(false);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly comment = signal('');
  readonly chosen = signal<File | null>(null);
  private readAt = 0;

  ngOnInit(): void {
    this.load();
  }

  private path(): string {
    return `/api/v1/contract/review/${encodeURIComponent(this.token())}`;
  }

  load(): void {
    this.sdk.get<ReviewView>(this.path()).subscribe({
      next: view => {
        this.readAt = Date.now();
        this.error.set(null);
        this.view.set(view);
      },
      error: (e: ApiError) => this.refused(e),
    });
  }

  /** The address of the file ends after a while: get a new one instead of opening an old one. */
  protected refresh(event: Event): void {
    if (Date.now() - this.readAt < LINK_LASTS) return;
    event.preventDefault();
    this.load();
  }

  protected choose(file: File | null): void {
    if (!file) return;
    this.error.set(null);
    const wrong = !/\.(pdf|docx)$/i.test(file.name) ? 'wrongKind' : file.size > MAX_FILE_BYTES ? 'tooLarge' : null;
    this.chosen.set(wrong ? null : file);
    if (wrong) this.error.set(this.lang.translate(`contractReview.${wrong}`));
  }

  say(): void {
    const comment = this.comment().trim();
    if (!comment) return;
    this.send({ comment }, () => {
      this.comment.set('');
      this.load();
    });
  }

  async sendVersion(): Promise<void> {
    const file = this.chosen();
    if (!file || this.busy()) return;
    const sure = await this.dialog.confirm({
      title: this.lang.translate('contractReview.send'),
      message: this.lang.translate('contractReview.sendAsk', { name: file.name }),
      confirmText: this.lang.translate('contractReview.send'),
      variant: 'primary',
    });
    if (!sure) return;
    let content_base64: string;
    try {
      content_base64 = await encoded(file);
    } catch {
      this.error.set(this.lang.translate('contractReview.unreadable'));
      return;
    }
    this.send({
      comment: this.comment().trim() || null, file_name: file.name, content_type: /\.pdf$/i.test(file.name) ? 'application/pdf' : DOCX, content_base64,
    }, () => this.done.set(true));
  }

  private send(body: Record<string, unknown>, then: () => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post(this.path(), { body }).subscribe({
      next: () => {
        this.busy.set(false);
        then();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.refused(e);
      },
    });
  }

  private refused(e: ApiError): void {
    if (e.status === 404) this.over.set(true);
    else this.error.set(this.lang.errorText(e));
  }
}
