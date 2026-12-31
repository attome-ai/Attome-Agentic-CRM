import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { LayerStackComponent } from './layer-stack.component';
import { type PropertyStack, partsOf } from './metadata-layers.model';

const BASE = '/api/v1/admin/metadata';
const STACK: PropertyStack[] = [
  { property: 'name', winner: 'customer', values: [{ layer: 'platform', app: '', value: 'Account' }, { layer: 'app', app: 'sales', value: 'Customer' }, { layer: 'customer', app: '', value: 'Client' }] },
  { property: 'is_audited', winner: 'platform', values: [{ layer: 'platform', app: '', value: true }] },
  { property: 'category', winner: 'customer', values: [{ layer: 'platform', app: '', value: null }, { layer: 'customer', app: '', value: 'Sales' }] },
];

describe('LayerStackComponent (Y11-T15)', () => {
  async function open(address: Record<string, string> = { type: 'account' }, refused = false) {
    const get = vi.fn((url: string) => of(url.endsWith('/layers') ? { items: STACK } : { items: [], name: '', plural_name: '', fields: [], relationships: [] }));
    const post = vi.fn((url: string, _body: unknown) => refused ? throwError(() => new Error('no'))
      : of(url.endsWith('/undo') ? undefined : { reset_id: url.includes('preview') ? null : 'r1', changes: [{ property: 'name', current: 'Client', after: 'Customer' }, { property: 'category', current: 'Sales', after: null }] }));
    TestBed.configureTestingModule({ imports: [LayerStackComponent], providers: pageProviders({ get, getAllPages: vi.fn(() => of([])), post }) });
    const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(LayerStackComponent);
    for (const [name, value] of Object.entries(address)) fixture.componentRef.setInput(name, value);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); await settle(); };
    const rows = (id: string) => [...page.querySelectorAll(`[data-testid="${id}"] tbody tr`)].map(row => row.textContent ?? '');
    return { page, click, rows, get, post, go };
  }

  it('shows the value that applies, who set it, and what the layers below set', async () => {
    const { page, rows, get } = await open();
    expect(get).toHaveBeenCalledWith(`${BASE}/entity/account/layers`);
    for (const part of ['Client', 'metadataLayers.here', 'Sales: Customer · Attome: Account']) expect(rows('layers')[0]).toContain(part);
    expect(rows('layers')[1]).toContain('ui.yes');
    expect([...page.querySelectorAll('[data-take-back]')].map(button => button.getAttribute('data-take-back'))).toEqual(['name', 'category']);
  });

  it('reads one field, and asks for nothing until a record type is chosen', async () => {
    expect((await open({ type: 'account', field: 'vat_no' })).get).toHaveBeenCalledWith(`${BASE}/attribute/account.vat_no/layers`);
    TestBed.resetTestingModule();
    const { page, get } = await open({});
    expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/layers'));
    expect(page.textContent).toContain('metadataLayers.choose');
  });

  it('shows what taking a change back would do, does it, and undoes it', async () => {
    const { page, click, rows, post } = await open();
    await click('[data-take-back="name"]');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/entity/account/reset?preview=true`, { properties: ['name'] });
    expect(rows('changes')[0]).toMatch(/Client.*Customer/);
    expect(rows('changes')[1]).toContain('metadataLayers.stays');
    await click('[data-testid="confirm"]');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/entity/account/reset`, { properties: ['name'] });
    await click('[data-testid="undo"]');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/resets/r1/undo`, null);
    expect(page.querySelector('[data-testid="undo"]')).toBeNull();
    await click('[data-testid="take-back-all"]');
    expect(post).toHaveBeenLastCalledWith(`${BASE}/entity/account/reset?preview=true`, {});
  });

  it('says why a change cannot be taken back', async () => {
    const { page, click } = await open({ type: 'account' }, true);
    await click('[data-take-back="name"]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });

  it('reads a key', () => {
    expect([partsOf('entity', 'account'), partsOf('attribute', 'account.vat_no')]).toEqual([{ entity: 'account', field: '' }, { entity: 'account', field: 'vat_no' }]);
  });
});
