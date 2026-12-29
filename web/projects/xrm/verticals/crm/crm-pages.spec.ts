import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';

import { tryActions } from '../../testing/record-actions';
import { accountActions, dealActions } from './crm-pages';

describe('the pages about an account and a deal', () => {
  it('are offered where their app is', () => {
    const { fitting } = tryActions(accountActions);
    expect(fitting({ name: 'Acme' })).toEqual([]);
    expect(fitting({ territory_ref: null })).toEqual(['orgChart']);
    expect(fitting({ territory_ref: null, payment_terms_days: 30 })).toEqual(['orgChart', 'statement']);
  });

  it('open for the record on the page', async () => {
    const { run, actions } = tryActions(dealActions);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    expect(actions.map(action => [action.place, action.needs])).toEqual([['menu', 'opportunity_contact_role.read']]);
    expect(await run('committee')).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/xrm/sales/committee-map', 'r1']);
  });
});
