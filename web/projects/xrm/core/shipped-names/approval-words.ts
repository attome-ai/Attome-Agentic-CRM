import { Injectable, inject } from '@angular/core';
import { LangService } from '@attome/base';

/** What can be made to wait for an approval, by its action code. */
export const APPROVAL_KINDS: readonly string[] = [
  'billing.issue', 'billing.write_off', 'commission.adjustment_apply', 'commission.period_close', 'content.page_publish',
  'dashboard.publish', 'data.bulk_transform', 'develop.workspace_publish', 'dsr.fulfill_erasure', 'hr.leave_decide',
  'mdm.auto_merge', 'metadata.break_glass', 'metadata.changeset_apply', 'procurement.po_change', 'procurement.requisition_approve',
  'project_change_request.decide', 'project_timesheet.decide', 'query.publish', 'record.hard_delete', 'records.bulk_edit',
  'records.import_apply', 'retention.approve_action', 'sales.split_change', 'schema.attribute_change', 'schema.entity_delete',
  'schema.entity_hard_delete', 'security.erasure', 'security.mfa_reset_admin', 'security.rewrap', 'security.role_grant',
  'service.order_item',
];

/** The text key of an approval's action: `security.role_grant` is `security_role_grant`. */
export function kindKey(kind: string): string {
  return kind.startsWith('attome-ai/') ? 'ai_action' : kind.replace(/[^a-z0-9]+/gi, '_');
}

/** What an approval asks for, in words instead of its action code. */
@Injectable({ providedIn: 'root' })
export class ApprovalWords {
  private readonly lang = inject(LangService);

  /** The words of a known action, else the title the request was sent with, else the code written out. */
  of(kind: string, title?: string | null): string {
    const key = `approvalKind.${kindKey(kind)}`;
    const words = this.lang.translate(key);
    if (words !== key) return words;
    if (title) return title;
    const plain = kind.replace(/[^a-z0-9]+/gi, ' ').trim();
    return plain.charAt(0).toUpperCase() + plain.slice(1);
  }

  /** The same with the record it is about: "Write off an invoice: INV-2026-014". */
  about(kind: string, name?: string | null, title?: string | null): string {
    const what = this.of(kind, title);
    return name ? this.lang.translate('work.requestAbout', { what, name }) : what;
  }
}
