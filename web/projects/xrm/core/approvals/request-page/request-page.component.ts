import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, AuthService, LangService, LocalFormat, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { AddressPipe, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { ApprovalWords, EntityNamePipe, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable } from 'rxjs';
import { ChangeTableComponent, ChangedAttribute, changeLabel } from '../changes/change-table.component';
import { ApprovalRecommendation, DECISION_COMMENT_MAX, MyApprovalsService } from '../services/my-approvals.service';

/** `attome_api::approval_process::DecisionEntry`. */
export interface DecisionEntry {
  approver_id: string;
  approver_name: string | null;
  decided_by: string | null;
  step: number;
  decision: 'approved' | 'rejected';
  comment: string | null;
  decided_at: string;
}

/** `attome_api::approval_process::ApprovalDetail` (`GET /api/v1/approvals/{id}`). */
export interface ApprovalDetail {
  id: string;
  action_type: string;
  title: string | null;
  status: string;
  step: number;
  step_count: number;
  requested_by: string;
  requested_by_name: string | null;
  requested_at: string;
  expires_at: string;
  executed_at: string | null;
  row_version: number;
  reason: string | null;
  regarding_entity: string | null;
  regarding_id: string | null;
  changes: ChangedAttribute[];
  payload: unknown;
  can_decide: boolean;
  decisions: DecisionEntry[];
}

/** Where people's requests about their data are answered. */
const DATA_REQUESTS = '/xrm/admin/data-protection/dsr';

/**
 * One request (roadmap M9-T4): what is asked, by whom and why, each changed
 * field with its value now and after, every decision so far, and for whoever
 * may decide it the decision itself (`POST /api/v1/approvals/{id}/decide`).
 * The person who asked can take it back, correct it and send it again.
 */
@Component({
  selector: 'xrm-approval-request-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddressPipe, ChangeTableComponent, EntityNamePipe, MessageComponent, MomentPipe, PageHeaderComponent, RecordNameComponent, RouterLink, StatusComponent, TranslatePipe],
  templateUrl: './request-page.component.html',
})
export class ApprovalRequestPageComponent {
  private readonly sdk = inject(SdkService);
  private readonly approvals = inject(MyApprovalsService);
  private readonly auth = inject(AuthService);
  private readonly lang = inject(LangService);
  private readonly words = inject(ApprovalWords);
  private readonly names = inject(RecordNames);
  private readonly router = inject(Router);
  private readonly menu = inject(MenuService);
  private readonly format = inject(LocalFormat);

  /** The request id, bound from the route's `:id`. */
  readonly id = input('');

  readonly detail = signal<ApprovalDetail | null>(null);
  readonly error = signal<string | null>(null);
  /** There is no such request, or this person may not see it. */
  readonly missing = signal(false);
  readonly busy = signal(false);
  readonly commentMax = DECISION_COMMENT_MAX;
  readonly comment = signal('');
  /** Z10-T13: what approvers and their agents recommend. */
  readonly recommendations = signal<ApprovalRecommendation[]>([]);
  /** What the person who asked changed in a recalled request. */
  readonly corrected = signal<Readonly<Record<string, string>>>({});
  /** The same for a request that changes no single fields. */
  readonly payloadText = signal('');

  readonly heading = computed(() => {
    const d = this.detail();
    if (!d) return '';
    const name = d.regarding_entity && d.regarding_id ? this.names.record(d.regarding_entity, d.regarding_id) : null;
    return this.words.about(d.action_type, name, d.title);
  });
  /** What an erasure of a person's data empties, and the request it answers for whoever may open that one. */
  readonly erases = computed(() => {
    const d = this.detail();
    if (d?.action_type !== 'dsr.fulfill_erasure') return null;
    const { records, request_id } = d.payload as { records: number; request_id: string };
    const text = records ? this.lang.translate('dataRequests.eraseText', { count: records, n: this.format.number(records) }) : this.lang.translate('dataRequests.eraseListsText');
    const opens = this.menu.pages().some(page => page.route.split('?')[0] === DATA_REQUESTS);
    return { text, link: opens ? `${DATA_REQUESTS}?id=${request_id}` : null };
  });
  /** The latest decision first. */
  readonly decisions = computed(() => [...(this.detail()?.decisions ?? [])].reverse());
  /** The asked-for values as they are stored, for whoever corrects the request. */
  readonly corrections = computed(() => {
    const d = this.detail();
    // An agent's request keeps its changes in its own shape; that one is corrected as a whole.
    if (!d || !(d.payload as { changes?: unknown } | null)?.changes) return [];
    return d.changes.map(change => ({ name: change.attribute, label: changeLabel(change), value: stored(change.to) }));
  });

  constructor() {
    effect(() => {
      if (this.id()) untracked(() => this.load());
    });
  }

  /** Whether the signed-in person submitted `d`. */
  isRequester(d: ApprovalDetail): boolean {
    return this.auth.userId() === d.requested_by;
  }

  load(): void {
    this.error.set(null);
    this.missing.set(false);
    if (this.detail()?.id !== this.id()) this.detail.set(null);
    this.sdk.get<ApprovalDetail>(`/api/v1/approvals/${encodeURIComponent(this.id())}`, { query: { locale: this.lang.intlLocale() } }).subscribe({
      next: d => {
        this.detail.set(d);
        this.corrected.set({});
        this.payloadText.set(JSON.stringify(d.payload ?? null, null, 2));
        // Only the requester and eligible approvers may read them; anyone
        // else simply sees none.
        this.approvals.recommendations(d.id).subscribe({
          next: page => this.recommendations.set(page.items ?? []),
          error: () => this.recommendations.set([]),
        });
      },
      error: (e: ApiError) => {
        if (e.kind === 'not_found') this.missing.set(true);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  decide(decision: 'approve' | 'reject'): void {
    const d = this.detail();
    if (!d) return;
    const comment = this.comment().trim();
    this.settle(
      this.sdk.post<unknown>(`/api/v1/approvals/${encodeURIComponent(d.id)}/decide`, {
        body: { decision, row_version: d.row_version, ...(comment ? { comment } : {}) },
      }),
      () => this.comment.set(''),
    );
  }

  /** Z10-T13: takes the person's own pending request back to change it. */
  recall(d: ApprovalDetail): void {
    this.settle(this.approvals.recall(d.id, d.row_version));
  }

  correct(name: string, value: string): void {
    this.corrected.update(all => ({ ...all, [name]: value }));
  }

  /** Z10-T13: sends a recalled request again with what was corrected. */
  resubmit(d: ApprovalDetail): void {
    let payload: unknown;
    if (this.corrections().length) {
      const changes = Object.fromEntries(d.changes.map(change => [change.attribute, this.correctedValue(change)]));
      payload = { ...(d.payload as Record<string, unknown>), changes };
    } else {
      try {
        payload = JSON.parse(this.payloadText() || 'null');
      } catch {
        this.error.set(this.lang.translate('approvalRequest.invalidJson'));
        return;
      }
    }
    this.settle(this.approvals.resubmit(d.id, payload), answer => {
      // What was sent again is a new request; this one stays as it was taken back.
      void this.router.navigate(['/xrm/my-work/approvals', (answer as { id: string }).id]);
    });
  }

  /** The value to send for a changed field, in the kind it was asked for with. */
  private correctedValue(change: ChangedAttribute): unknown {
    const text = this.corrected()[change.attribute];
    if (text === undefined) return change.to;
    if (typeof change.to === 'number') return Number(text);
    if (typeof change.to === 'boolean') return text.trim().toLowerCase() === 'true';
    return text;
  }

  private settle(request: Observable<unknown>, done?: (answer: unknown) => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    request.subscribe({
      next: answer => { this.busy.set(false); done?.(answer); this.load(); },
      error: (e: ApiError) => { this.busy.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}

/** A stored value as it is typed. */
function stored(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
