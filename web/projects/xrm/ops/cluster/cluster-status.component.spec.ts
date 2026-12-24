import { TestBed } from '@angular/core/testing';
import { AccessService } from '@attome/xrm/core/access/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { type ClusterStatus, ClusterStatusComponent, type FailoverEvent, reasonOk } from './cluster-status.component';

const SINGLE: ClusterStatus = { mode: 'single', leader: 'local', members: [], synchronous_standby: null, last_failover: null };
const HA: ClusterStatus = {
  mode: 'ha', leader: 'db1', synchronous_standby: 'db2', last_failover: null,
  members: [
    { name: 'db1', role: 'leader', state: 'running', lag_bytes: null, timeline: 3 },
    { name: 'db2', role: 'sync_standby', state: 'streaming', lag_bytes: 0, timeline: 3 },
    { name: 'db3', role: 'replica', state: 'start failed', lag_bytes: 4_000_000, timeline: 3 },
  ],
};
const FAILOVER: FailoverEvent = {
  id: 'f-1', kind: 'switchover', old_leader: 'db2', new_leader: 'db1', timeline: 3, started_at: '2026-10-01T08:00:00Z',
  ended_at: null, duration_ms: 1500, writes_lost: 0, cause: 'planned kernel patching',
};

describe('ClusterStatusComponent (AB2-T11)', () => {
  async function open(status: ClusterStatus, { mayAsk = true, history = [] as FailoverEvent[] } = {}) {
    const get = vi.fn((url: string) => of(url === '/api/v1/ops/cluster' ? status : { items: history, total: history.length, page: 1, page_size: 20 }));
    const post = vi.fn((_url: string, _body: unknown) => of({ approval_id: 'a-1', status: 'pending' }));
    TestBed.configureTestingModule({
      imports: [ClusterStatusComponent],
      providers: [...pageProviders({ get, post }), { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => mayAsk } }],
    });
    const fixture = TestBed.createComponent(ClusterStatusComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const at = <T extends HTMLElement>(id: string) => page.querySelector<T>(`[data-testid="${id}"]`);
    const rows = (id: string) => [...page.querySelectorAll(`[data-testid="${id}"] tbody tr`)].map(row => row.textContent ?? '');
    return { page, at, rows, settle, post };
  }

  it('says so when there is one database server, and offers nothing', async () => {
    const { at } = await open(SINGLE);
    expect(at('oc-single')?.textContent).toContain('ops.cluster.single');
    for (const id of ['oc-members', 'oc-history', 'oc-request']) expect(at(id)).toBeNull();
  });

  it('lists the servers and every time another one took over', async () => {
    const { rows, at } = await open(HA, { history: [FAILOVER] });
    const servers = rows('oc-members');
    expect(servers).toHaveLength(3);
    expect(servers[1]).toContain('sync_standby');
    for (const part of ['Start failed', '4 MB']) expect(servers[2]).toContain(part);
    expect(at('oc-members')?.querySelectorAll('.chip[data-tone="danger"]')).toHaveLength(1);
    for (const part of ['switchover', 'planned kernel patching', '1.5 seconds']) expect(rows('oc-history')[0]).toContain(part);
  });

  it('asks for a switchover only with a reason, and only for those who may', async () => {
    const { page, at, settle, post } = await open(HA);
    at('oc-request')?.click();
    await settle();
    const write = async (text: string) => {
      const field = at<HTMLTextAreaElement>('oc-reason');
      if (field) field.value = text;
      field?.dispatchEvent(new Event('input'));
      page.querySelector('#switchover-form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    };
    await write('too short');
    expect(post).not.toHaveBeenCalled();
    expect(at('oc-form-error')).not.toBeNull();
    const choice = at<HTMLSelectElement>('oc-candidate');
    expect([...(choice?.options ?? [])].map(option => option.value)).toEqual(['', 'db2', 'db3']);
    if (choice) choice.value = 'db2';
    choice?.dispatchEvent(new Event('change'));
    await write(' planned kernel patching ');
    expect(post).toHaveBeenCalledWith('/api/v1/ops/cluster/switchover', { reason: 'planned kernel patching', candidate: 'db2' });
    expect(page.querySelector('.notice[data-tone="good"]')?.textContent).toContain('ops.cluster.requested');
  });

  it('hides the request from everybody else', async () => {
    expect((await open(HA, { mayAsk: false })).at('oc-request')).toBeNull();
  });

  it('knows how long a reason must be', () => {
    expect(['123456789', '1234567890', 'x'.repeat(501)].map(reasonOk)).toEqual([false, true, false]);
  });
});
