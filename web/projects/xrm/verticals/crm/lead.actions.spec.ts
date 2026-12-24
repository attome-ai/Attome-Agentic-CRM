import { TestBed } from '@angular/core/testing';
import { LeadConvertApiService } from '@attome/xrm/sales';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAD_ACTIONS } from './lead.actions';

describe('bulk actions on leads (D3-T3)', () => {
  const [convert, disqualify] = LEAD_ACTIONS;
  const api = { lead: vi.fn(), convert: vi.fn(), disqualify: vi.fn() };
  const run = (action: typeof convert, choice: string | null) =>
    TestBed.runInInjectionContext(() => action.run('a', choice)).subscribe();

  beforeEach(() => {
    api.lead.mockReset().mockImplementation((id: string) => of({ id, row_version: 3, name: id, status: 'qualified' }));
    api.convert.mockReset().mockReturnValue(of({}));
    api.disqualify.mockReset().mockReturnValue(of({}));
    TestBed.configureTestingModule({ providers: [{ provide: LeadConvertApiService, useValue: api }] });
  });

  it('converts a lead with the version it has now', () => {
    run(convert, null);
    expect(api.convert).toHaveBeenCalledWith('a', {}, 3);
  });

  it('turns a lead down for the reason chosen', () => {
    expect(disqualify.choices?.map(choice => choice.key)).toContain('competitor');
    run(disqualify, 'competitor');
    expect(api.disqualify).toHaveBeenCalledWith('a', 'competitor', 3);
  });

  it('asks before it changes several leads, and takes a hundred at most', () => {
    for (const action of LEAD_ACTIONS) {
      expect(action.confirmKey).toBeTruthy();
      expect(action.most).toBe(100);
    }
  });
});
