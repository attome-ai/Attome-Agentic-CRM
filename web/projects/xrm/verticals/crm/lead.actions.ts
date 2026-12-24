import { inject } from '@angular/core';
import type { SelectionAction } from '@attome/xrm/core/entity/data';
import { DISQUALIFY_REASONS, DisqualifyReason, LeadConvertApiService } from '@attome/xrm/sales';
import { switchMap } from 'rxjs';

/** Leads one bulk action works on, at most. */
export const LEADS_AT_ONCE = 100;

/**
 * D3-T3: convert or turn down several leads from their list. Converting makes
 * an account, a contact and an opportunity of each; a lead that looks like an
 * account there already is better converted from its own page, which asks.
 * Each is read for its version first, so one that somebody else just changed,
 * or that is in the wrong state, fails by itself.
 */
export const LEAD_ACTIONS: readonly SelectionAction[] = [
  {
    key: 'lead-convert',
    labelKey: 'leadConvert.bulkConvert',
    confirmKey: 'leadConvert.bulkConvertAsk',
    doneKey: 'leadConvert.bulkConverted',
    most: LEADS_AT_ONCE,
    run: id => {
      const leads = inject(LeadConvertApiService);
      return leads.lead(id).pipe(switchMap(lead => leads.convert(id, {}, lead.row_version)));
    },
  },
  {
    key: 'lead-disqualify',
    labelKey: 'leadConvert.bulkDisqualify',
    confirmKey: 'leadConvert.bulkDisqualifyAsk',
    doneKey: 'leadConvert.bulkDisqualified',
    danger: true,
    most: LEADS_AT_ONCE,
    choices: DISQUALIFY_REASONS.map(key => ({ key, labelKey: `leadConvert.reasons.${key}` })),
    run: (id, reason) => {
      const leads = inject(LeadConvertApiService);
      return leads.lead(id).pipe(switchMap(lead => leads.disqualify(id, reason as DisqualifyReason, lead.row_version)));
    },
  },
];
