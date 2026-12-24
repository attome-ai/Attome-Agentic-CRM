import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { MetadataVersionsComponent } from './metadata-versions.component';

const BASE = '/api/v1/admin/metadata';
const VERSIONS = [
  { version: 3, published_at: '2026-10-21T08:00:00Z', published_by: 'u-1', current: true, nodes: 2 },
  { version: 2, published_at: '2026-10-20T08:00:00Z', published_by: null, current: false, nodes: 2 },
];

describe('MetadataVersionsComponent (Y8-T12)', () => {
  async function open({ versions = VERSIONS, sure = true, refused = false } = {}) {
    const get = vi.fn((url: string, _query?: unknown) => of(
      url.endsWith('/preview') ? { from: 3, to: 2, added: ['page:old'], removed: ['form:new deal'], changed: ['view:accounts'] }
        : url.endsWith('/nodes') ? { items: [{ node_id: 'node-a:7865', switched_at: '2026-10-21T08:00:02Z' }], total: 1 }
          : { items: versions, total: versions.length, page: 1, page_size: 20 }));
    const post = vi.fn((_url: string, _body: unknown) => refused ? throwError(() => new Error('no')) : of({ from: 3, to: 2 }));
    const confirm = vi.fn(async () => sure);
    TestBed.configureTestingModule({
      imports: [MetadataVersionsComponent], providers: [...pageProviders({ get, post }), { provide: DialogService, useValue: { confirm } }],
    });
    const fixture = TestBed.createComponent(MetadataVersionsComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); await settle(); };
    const at = (id: string) => page.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { page, at, click, get, post };
  }

  it('lists the versions, says which one is in use and who published it', async () => {
    const { page } = await open();
    const rows = [...page.querySelectorAll('[data-testid="versions"] tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['metadataVersions.name 3', 'metadataVersions.current', 'name of u-1']) expect(rows[0]).toContain(part);
    expect(rows[1]).toContain('metadataVersions.platform');
    expect(rows[1]).not.toContain('metadataVersions.current');
  });

  it('opens an older one with what it would change and the servers that had it, and puts it in use', async () => {
    const { at, click, post } = await open();
    await click('[data-version="2"]');
    expect([...at('changes')!.querySelectorAll('li')].map(line => line.textContent)).toEqual([
      expect.stringMatching(/new deal.*metadataVersions\.how\.removed/), expect.stringMatching(/accounts.*how\.changed/), expect.stringMatching(/old.*how\.added/),
    ]);
    expect(at('servers')?.textContent).toContain('node-a:7865');
    await click('[data-testid="switch"]');
    expect(post).toHaveBeenCalledWith(`${BASE}/versions/2/switch`, {});
    expect(at('moved')?.textContent).toContain('metadataVersions.moved 2');
  });

  it('asks nothing about changes for the one in use, and offers no switch to it', async () => {
    const { at, click, get } = await open();
    await click('[data-version="3"]');
    expect(get).not.toHaveBeenCalledWith(`${BASE}/versions/3/preview`);
    expect(at('switch')).toBeNull();
  });

  it('goes back one version only after a question, and only when there is one', async () => {
    const { click, post } = await open({ sure: false });
    await click('[data-testid="rollback"]');
    expect(post).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const sure = await open();
    await sure.click('[data-testid="rollback"]');
    expect(sure.post).toHaveBeenCalledWith(`${BASE}/rollback`, {});
    TestBed.resetTestingModule();
    expect((await open({ versions: [VERSIONS[0]] })).at('rollback')).toBeNull();
  });

  it('says what went wrong', async () => {
    const { page, click } = await open({ refused: true });
    await click('[data-testid="rollback"]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });
});
