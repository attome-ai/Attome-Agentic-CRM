import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { AnyRecordPickerComponent, RecordPickerComponent, type RecordRef } from '@attome/xrm/core/entity/pickers';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { SharingPanelComponent } from './sharing-panel.component';

const share = (id: string, given: Record<string, unknown> = {}) =>
  ({ id, principal_type: 'user', principal_id: 'u-2', capability: 'view', granted_by: 'u-9', granted_at: '2026-10-27T09:00:00Z', ...given });
const RECORD = { owner_ref: 'u-1', owner_type: 0, organization_ref: 'o-1' };
const WHY = [
  { source: 'admin', effect: 'not_applicable', detail: '', winning: false }, { source: 'privilege', effect: 'not_applicable', detail: '', winning: false },
  { source: 'team_share', effect: 'grants', detail: '', winning: true }, { source: 'deny', effect: 'not_applicable', detail: '', winning: false },
];

describe('SharingPanelComponent (Q14-T6)', () => {
  /** The tab of a contact with these shares. */
  async function open(shares: unknown[], { rights = [] as string[], record = RECORD as Record<string, unknown>, explain = (_query: Record<string, string>): unknown => NEVER, api = {} } = {}) {
    const get = vi.fn((path: string, options?: unknown): unknown => (path.endsWith('/access/explain') ? explain(options as Record<string, string>) : of({ id: 'c-1', data: record })));
    const calls = {
      get, getAllPages: vi.fn((_path: string): unknown => of(shares)), post: vi.fn((_path: string, _body: unknown): unknown => of(share('s-new'))),
      delete: vi.fn((_path: string): unknown => of(undefined)), ...api,
    };
    TestBed.configureTestingModule({ providers: [
      ...pageProviders(calls), { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (right: string) => rights.includes(right) } },
    ] });
    const page = await openInTest(SharingPanelComponent, { entityName: 'contact', recordId: 'c-1' });
    return {
      ...page, ...calls,
      people: () => [...page.page.querySelectorAll('[data-sharer]')].map(row => row.textContent!.replace(/\s+/g, ' ').trim()),
      withOne: async (who: RecordRef | null, level?: string) => {
        page.part(AnyRecordPickerComponent).value.set(who);
        await page.settle();
        if (level) await page.type('[data-level]', level, 'change');
      },
    };
  }

  it('says who owns it, which unit it belongs to and who may do what, each once', async () => {
    const page = await open([
      share('s-1'), share('s-2', { capability: 'action', granted_at: '2026-11-02T09:00:00Z' }), share('s-3', { principal_type: 'team', principal_id: 't-1' }),
      share('s-4', { principal_id: 'u-3', capability: 'deny' }), share('s-5', { principal_id: 'u-4', capability: 'action', granted_by: 'u-4' }), share('s-6', { principal_id: 'u-1' }),
    ]);
    expect(page.getAllPages).toHaveBeenCalledWith('/api/v1/contact/c-1/shares');
    expect(page.text('.hint')).toBe('sharingPanel.leadUnit name of o-1');
    expect(page.text('[data-owner]')).toMatch(/name of u-1.*sharingPanel\.owner/);
    expect(page.people()).toEqual([
      expect.stringMatching(/name of u-2.*sharingPanel\.since sharingPanel\.capability\.action 2 Nov 2026/),
      expect.stringMatching(/name of t-1.*sharingPanel\.capability\.view/),
      expect.stringMatching(/name of u-3.*sharingPanel\.capability\.deny/),
      expect.stringMatching(/name of u-4.*sharingPanel\.made/),
    ]);
    const ending = ['u-2', 't-1', 'u-3', 'u-4'].filter(id => page.has(`[data-sharer="${id}"] [data-end]`));
    expect(ending, 'an administrator\'s "no" and the creator\'s own share stay').toEqual(['u-2', 't-1']);
  });

  it('shares it with a team, says so and starts anew', async () => {
    const page = await open([], { record: { owner_ref: null, organization_ref: '00000000-0000-0000-0000-000000000000' } });
    expect(page.text('.hint')).toBe('sharingPanel.lead');
    expect(page.has('[data-owner]')).toBe(false);
    expect(page.has('[data-nobody]')).toBe(true);
    expect(page.find<HTMLButtonElement>('[data-share]').disabled).toBe(true);
    await page.withOne({ entity: 'team', id: 't-1' }, 'action');
    await page.submit('form');
    expect(page.post).toHaveBeenCalledExactlyOnceWith('/api/v1/contact/c-1/shares', { capability: 'action', user_id: null, team_id: 't-1' });
    expect(page.delete).not.toHaveBeenCalled();
    expect(page.text('[data-done]')).toBe('sharingPanel.shared name of t-1');
    expect(page.getAllPages).toHaveBeenCalledTimes(2);
    expect(page.part(AnyRecordPickerComponent).value()).toBeNull();
  });

  // regression: somebody given less than before kept what they had, and stood on the list twice.
  it('gives somebody the new level in place of the old one', async () => {
    const page = await open([share('s-1', { capability: 'action' }), share('s-2', { principal_id: 'u-3' })]);
    await page.withOne({ entity: 'user_account', id: 'u-2' });
    await page.submit('form');
    expect(page.post).toHaveBeenCalledExactlyOnceWith('/api/v1/contact/c-1/shares', { capability: 'view', user_id: 'u-2', team_id: null });
    expect(page.delete.mock.calls.map(([path]) => path)).toEqual(['/api/v1/contact/c-1/shares/s-1']);
  });

  it('ends what somebody was given, and says why when that is refused', async () => {
    const page = await open([share('s-1'), share('s-2', { capability: 'action' })]);
    await page.press('[data-sharer="u-2"] [data-end]');
    expect(page.delete.mock.calls.map(([path]) => path)).toEqual(['/api/v1/contact/c-1/shares/s-1', '/api/v1/contact/c-1/shares/s-2']);
    expect(page.text('[data-done]')).toBe('sharingPanel.ended name of u-2');
    page.delete.mockReturnValue(throwError(() => apiErrorOf(403, { error: 'forbidden' }, null)));
    await page.press('[data-sharer="u-2"] [data-end]');
    expect(page.has('[data-done]')).toBe(false);
    expect(page.text('[data-failed]')).toBe('words for the error');
  });

  it('says who is shown this when it is refused', async () => {
    const page = await open([], { api: { getAllPages: () => throwError(() => apiErrorOf(403, { error: 'forbidden' }, null)) } });
    expect(page.text('[data-testid="message-denied"]')).toContain('sharingPanel.forbidden');
  });

  it('tells whoever looks after security what one person may do, and why', async () => {
    const explain = vi.fn(({ user, action }: Record<string, string>): unknown =>
      (action === 'delete' ? NEVER : of({ user_id: user, action, allowed: action === 'read', sources: action === 'read' ? WHY : WHY.map(one => ({ ...one, effect: 'not_applicable', winning: false })) })));
    const page = await open([], { rights: ['admin.security'], explain });
    expect(explain).not.toHaveBeenCalled();
    page.part(RecordPickerComponent, '[aria-labelledby="sharing-why"]').value.set('u-5');
    await page.settle();
    expect(explain).toHaveBeenCalledWith({ user: 'u-5', action: 'read' });
    expect(page.text('[data-verdict]')).toBe('sharingPanel.can.read name of u-5 sharingPanel.yes.team_share');
    expect([...page.page.querySelectorAll('[data-source]')].map(row => row.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      'sharingPanel.no.admin', 'sharingPanel.yes.privilege', expect.stringMatching(/sharingPanel\.yes\.team_share.*sharingPanel\.deciding/), 'sharingPanel.yes.deny',
    ]);
    await page.type('[data-action]', 'update', 'change');
    expect(page.text('[data-verdict]')).toBe('sharingPanel.cannot.update name of u-5 sharingPanel.nothing');
    await page.type('[data-action]', 'delete', 'change');
    expect(page.has('[data-verdict]'), 'the last answer is not one to this question').toBe(false);
    TestBed.resetTestingModule();
    expect((await open([])).has('[data-action]')).toBe(false);
  });

  it('never shows who has another record, and starts anew with it', async () => {
    const page = await open([share('s-1')]);
    await page.withOne({ entity: 'team', id: 't-1' });
    page.getAllPages.mockReturnValue(NEVER);
    await page.give({ recordId: 'c-2' });
    expect(page.people()).toEqual([]);
    expect(page.has('[data-testid="message-loading"]')).toBe(true);
    page.getAllPages.mockReturnValue(of([]));
    await page.give({ recordId: 'c-3' });
    expect(page.part(AnyRecordPickerComponent).value()).toBeNull();
  });
});
