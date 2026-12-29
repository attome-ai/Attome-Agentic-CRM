import { inject } from '@angular/core';
import { Router } from '@angular/router';
import type { RecordAction } from '@attome/xrm/core/entity/data';

/**
 * A page of another app about the record, offered where that app is: it gave
 * the type the field `given`.
 */
function pageOf(key: 'orgChart' | 'statement' | 'committee', icon: string, address: (id: string) => string[], given: string, needs: string): RecordAction {
  const router = inject(Router);
  return {
    key, labelKey: `recordPages.${key}`, icon, place: 'menu', needs,
    fits: values => given in values,
    run: async ({ id }) => {
      await router.navigate(address(id));
      return null;
    },
  };
}

/** From an account to its people and to what it owes. */
export function accountActions(): RecordAction[] {
  return [
    pageOf('orgChart', 'las la-sitemap', id => ['/xrm/sales/org-chart', id], 'territory_ref', 'contact.read'),
    pageOf('statement', 'las la-file-invoice-dollar', id => ['/xrm/billing/accounts', id, 'statement'], 'payment_terms_days', 'invoice.read'),
  ];
}

/** From a deal to who decides about it. */
export function dealActions(): RecordAction[] {
  return [pageOf('committee', 'las la-users', id => ['/xrm/sales/committee-map', id], 'pipeline', 'opportunity_contact_role.read')];
}
