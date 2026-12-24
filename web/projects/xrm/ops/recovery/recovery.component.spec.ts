import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import type { Disaster } from './disaster.component';
import { RecoveryComponent, type RecoveryTarget, type RpoSource } from './recovery.component';

const TARGET: RecoveryTarget = {
  id: 't-1', profile: 'solo', scenario: 'corruption', rpo_seconds: 86400, rto_seconds: 14400, evidence_kind: 'recovery', proven: false, proven_on: null,
  measured_rpo_seconds: null, measured_rto_seconds: null, row_version: 1,
};
const PROVEN: RecoveryTarget = { ...TARGET, id: 't-2', scenario: 'node_loss', proven: true, proven_on: '2026-10-01T00:00:00Z', measured_rto_seconds: 1500 };
const BACKUP: RpoSource = { source: 'backup', value_seconds: 90000, target_seconds: 86400, status: 'over' };
const STANDBY: RpoSource = { source: 'standby', value_seconds: null, target_seconds: 86400, status: 'off' };
const DISASTER: Disaster = { id: 'd-1', declared_by: 'u-1', declared_at: '2026-10-02T08:00:00Z', scenario: 'site_loss', summary: 'The site lost power', closed_at: null, row_version: 4 };

describe('RecoveryComponent (AB3-T10)', () => {
  async function open({ mayDeclare = true, sources = [BACKUP, STANDBY], disasters = [] as Disaster[] } = {}) {
    const answers: Record<string, unknown[]> = {
      '/api/v1/ops/recovery-targets': [TARGET, PROVEN], '/api/v1/ops/rpo': sources, '/api/v1/ops/disasters': disasters,
      '/api/v1/ops/disasters/d-1/actions': [{ approval_id: 'a-1', status: 'pending', action: 'switch_site', disaster_id: 'd-1' }],
    };
    const get = vi.fn((url: string) => of({ items: answers[url] ?? [] }));
    const post = vi.fn((_url: string, _body: unknown, _options?: unknown) => of({}));
    TestBed.configureTestingModule({
      imports: [RecoveryComponent],
      providers: [
        ...pageProviders({ get, post }),
        { provide: DialogService, useValue: { confirm: vi.fn(async () => true) } },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => mayDeclare } },
      ],
    });
    const fixture = TestBed.createComponent(RecoveryComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const at = <T extends HTMLElement>(name: string) => page.querySelector<T>(`[data-testid="${name}"]`);
    const rows = (name: string) => [...page.querySelectorAll(`[data-testid="${name}"] tbody tr`)].map(row => row.textContent ?? '');
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); };
    return { page, at, rows, click, settle, post };
  }

  it('says what would be lost now and what is promised, in words', async () => {
    const { page, at, rows } = await open({ mayDeclare: false });
    for (const part of ['ops.recovery.sources.backup', 'ops.recovery.status.over', '1 day 1 hr', '1 day']) expect(rows('rc-now')[0]).toContain(part);
    for (const part of ['ops.recovery.notProven', '1 day', '4 hrs']) expect(rows('rc-targets')[0]).toContain(part);
    for (const part of ['ops.recovery.proven', '1 Oct 2026', '25 mins']) expect(rows('rc-targets')[1]).toContain(part);
    expect(at('rc-unprotected')).toBeNull();
    expect(at('rc-declare')).toBeNull();
    expect(page.querySelector('[data-runbook="ar-pdf"]')?.getAttribute('href')).toMatch(/\/api\/v1\/ops\/dr-runbook\?lang=ar&format=pdf$/);
  });

  it('warns when nothing holds a copy of the data', async () => {
    expect((await open({ sources: [STANDBY] })).at('rc-unprotected')).not.toBeNull();
  });

  it('declares a disaster only with what happened', async () => {
    const { page, at, click, settle, post } = await open();
    await click('[data-testid="rc-declare"]');
    const send = async () => { page.querySelector('#disaster-form')?.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    await send();
    expect(post).not.toHaveBeenCalled();
    expect(at('rc-form-error')).not.toBeNull();
    const field = at<HTMLTextAreaElement>('rc-summary');
    if (field) field.value = 'The Riyadh site lost power';
    field?.dispatchEvent(new Event('input'));
    await send();
    expect(post).toHaveBeenCalledWith('/api/v1/ops/disasters', { scenario: 'site_loss', summary: 'The Riyadh site lost power' });
  });

  it('shows how far each step of a disaster is, asks for more, and closes it', async () => {
    const { page, at, click, post } = await open({ disasters: [DISASTER] });
    expect(at('rc-steps')?.textContent).toMatch(/ops\.recovery\.actions\.switch_site.*ops\.recovery\.approval\.pending/);
    expect(at('rc-disaster')?.textContent).toContain('name of u-1');
    await click('[data-step="failback"]');
    expect(post).toHaveBeenCalledWith('/api/v1/ops/disasters/d-1/actions', { action: 'failback' });
    await click('[data-testid="rc-close"]');
    expect(post).toHaveBeenCalledWith('/api/v1/ops/disasters/d-1/close', {}, { ifMatch: 4 });
    expect(page.querySelectorAll('[data-testid="rc-disaster"]')).toHaveLength(1);
  });

  it('leaves a closed disaster as it is', async () => {
    const { page } = await open({ disasters: [{ ...DISASTER, closed_at: '2026-10-03T08:00:00Z' }] });
    expect(page.querySelector('[data-step]')).toBeNull();
  });
});
