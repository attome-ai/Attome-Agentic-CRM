import { Injectable, inject } from '@angular/core';
import { LangService } from '@attome/base';
import { humanise } from '@attome/xrm/core/admin/data';

import { EntityNames } from './shipped-names';

/** What can be allowed on every record type, in the order it is said. */
export const USUAL = ['read', 'create', 'update', 'delete', 'hard_delete', 'bulk', 'share'] as const;

/** The other permissions of the product, by their code. */
export const OWN_PRIVILEGES: readonly string[] = [
  'admin.ai', 'admin.audit', 'admin.automation', 'admin.communication', 'admin.compliance', 'admin.data_model',
  'admin.deployment', 'admin.integrations', 'admin.reports', 'admin.roles', 'admin.security', 'admin.users',
  'attome_metric.certify', 'attome_metric.enter_value', 'attome_metric.set_target', 'attome_metric.snapshot',
  'attome_report.author_sql', 'billing.credit', 'billing.issue', 'billing.payment_reverse', 'billing.write_off',
  'call_list.call', 'contract.activate', 'contract.approve', 'contract.counterparty_confirm', 'contract.submit',
  'contract.terminate', 'develop.build', 'develop.publish', 'duplicate.bypass', 'einvoice.manage', 'enrichment.contact.run',
  'expense.approve', 'fulfilment_hold.release', 'fulfilment_order.override_sourcing', 'marketing_list.grant_wide_access',
  'metadata.read', 'metadata.rollout', 'ops.auditor.read', 'ops.chaos.run', 'ops.cluster.switchover', 'ops.dr.declare',
  'ops.drill.manage', 'ops.drill.run', 'ops.incident.publish', 'ops.read', 'ops.upgrade.run', 'payment.refund',
  'project_change_request.approve', 'project_timesheet.approve', 'records.bulk_quiet', 'security.cross_company',
  'sidebar.manage', 'subscription.amend_price', 'subscription.cancel', 'subscription_metrics.read', 'subscription_usage.write',
  'system.admin', 'webportal.trusted_login', 'wfm_adherence.read',
];
const OWN = new Set(OWN_PRIVILEGES);

/** A permission on the records of one type (`account.read`), taken apart; nothing for any other (`metadata.read`, `invoice.issue`). */
export function recordRight(code: string): { type: string; verb: string } | null {
  const at = code.lastIndexOf('.');
  const [type, verb] = [code.slice(0, at), code.slice(at + 1)];
  return at > 0 && (USUAL as readonly string[]).includes(verb) && !OWN.has(code) ? { type, verb } : null;
}

/** The text key of such a permission: `ops.drill.run` is `ops_drill_run`. */
export function privilegeKey(code: string): string { return code.replace(/\W+/g, '_'); }

/**
 * A permission in words instead of its code: `billing.issue` is "Issue
 * invoices", `invoice.read` "Invoice: see". One that came with an app keeps
 * the name it was given.
 */
@Injectable({ providedIn: 'root' })
export class PrivilegeNames {
  private readonly lang = inject(LangService);
  private readonly types = inject(EntityNames);

  of(code: string, given?: string | null): string {
    if (OWN.has(code)) return this.lang.translate(`privileges.own.${privilegeKey(code)}`);
    if (given && given !== code) return given;
    const right = recordRight(code);
    return right ? this.lang.translate(`privileges.on.${right.verb}`, { type: this.types.label(right.type) }) : humanise(code);
  }
}
