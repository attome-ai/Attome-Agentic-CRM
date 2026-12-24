import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiError, LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';
import { ApprovalWords } from '@attome/xrm/core/shipped-names';
import { ChangeTableComponent, ChangedAttribute } from '../changes/change-table.component';
import { DECISION_COMMENT_MAX } from '../services/my-approvals.service';

/** `attome_api::approval_email::LinkView`. */
export interface ApprovalLinkView {
  request_id: string;
  action_type: string;
  title: string | null;
  /** The name of the record it is about. */
  about: string | null;
  status: string;
  requested_by_name: string | null;
  requested_at: string;
  reason: string | null;
  changes: ChangedAttribute[];
  decide_here: boolean;
  link_expires_at: string;
}

/**
 * The page an emailed approval link opens (roadmap M9-T3), public: the
 * token sits in the URL fragment, so it never reaches a server log. A
 * low-risk request is approved or declined here, once; any other request
 * only offers to open the request page, which needs sign-in. A link that no
 * longer works says so and leads to the person's own approvals.
 */
@Component({
  selector: 'xrm-approval-link-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChangeTableComponent, MessageComponent, MomentPipe, PublicPageComponent, RouterLink, TranslatePipe],
  templateUrl: './approval-link-page.component.html',
})
export class ApprovalLinkPageComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly sdk = inject(SdkService);
  private readonly route = inject(ActivatedRoute);
  readonly words = inject(ApprovalWords);

  readonly view = signal<ApprovalLinkView | null>(null);
  /** What became of the request once it was decided here. */
  readonly done = signal<string | null>(null);
  /** Why the link opens nothing: it was used, or it is wrong or too old. */
  readonly closed = signal<'used' | 'ended' | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly commentMax = DECISION_COMMENT_MAX;
  readonly comment = signal('');
  private token = '';

  ngOnInit(): void {
    this.token = (this.route.snapshot.fragment ?? '').trim();
    if (this.token) this.load();
    else this.closed.set('ended');
  }

  load(): void {
    this.error.set(null);
    this.sdk.post<ApprovalLinkView>('/api/v1/approvals/email-link', { body: { token: this.token, locale: this.lang.intlLocale() } }).subscribe({
      next: v => this.view.set(v),
      error: (e: ApiError) => this.refused(e),
    });
  }

  decide(decision: 'approve' | 'reject'): void {
    if (this.busy()) return;
    const comment = this.comment().trim();
    this.busy.set(true);
    this.error.set(null);
    this.sdk.post<{ request_id: string; status: string }>('/api/v1/approvals/email-link/decide', {
      body: { token: this.token, decision, ...(comment ? { comment } : {}) },
    }).subscribe({
      next: r => { this.busy.set(false); this.done.set(r.status); },
      error: (e: ApiError) => { this.busy.set(false); this.refused(e); },
    });
  }

  private refused(e: ApiError): void {
    if (e.status === 409) this.closed.set('used');
    else if (e.status === 401 || e.status === 404) this.closed.set('ended');
    else this.error.set(this.lang.errorText(e));
  }
}
