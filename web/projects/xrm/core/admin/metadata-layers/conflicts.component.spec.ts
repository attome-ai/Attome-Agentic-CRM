import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { MetadataConflictsComponent, PROPOSE_CONFLICT_ACTION, writtenValue } from './conflicts.component';
import type { LayerConflict } from './metadata-layers.model';

const LENGTH: LayerConflict = {
  id: 'c1', object_kind: 'attribute', object_key: 'account.vat_no', property: 'max_length', old_platform: 100, new_platform: 200, customer: 150, created_at: '2026-10-28T08:00:00Z',
};
const AUDIT: LayerConflict = { ...LENGTH, id: 'c2', object_kind: 'entity', object_key: 'account', property: 'is_audited', old_platform: false, new_platform: true, customer: false };
const RESOLVE = '/api/v1/admin/metadata/conflicts/c1/resolve';

describe('MetadataConflictsComponent (Y11-T15)', () => {
  async function open(answer: unknown = { status: 'completed', result: { status: 'proposed', choice: 'combine', value: 250, reasoning: 'Room for both.' } }) {
    const getAllPages = vi.fn((_url: string, _query?: unknown) => of([LENGTH, AUDIT]));
    const post = vi.fn((url: string, _body: unknown) => of(url.includes('/actions/') ? answer : {}));
    TestBed.configureTestingModule({ imports: [MetadataConflictsComponent], providers: pageProviders({ get: vi.fn(() => of({ fields: [], relationships: [] })), getAllPages, post }) });
    const fixture = TestBed.createComponent(MetadataConflictsComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); await settle(); };
    const type = async (text: string) => {
      const field = page.querySelector<HTMLTextAreaElement>('[data-testid="new-value"]')!;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      page.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
      await settle();
    };
    return { page, click, type, getAllPages, post };
  }

  it('lists what an update and somebody here both changed', async () => {
    const { page, getAllPages } = await open();
    expect(getAllPages).toHaveBeenCalledWith('/api/v1/admin/metadata/conflicts', { status: 'open' });
    const rows = [...page.querySelectorAll('[data-testid="conflicts"] tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['account › Vat no', '100', '200', '150']) expect(rows[0]).toContain(part);
    for (const part of ['ui.yes', 'ui.no']) expect(rows[1]).toContain(part);
    // Between yes and no there is nothing to write.
    expect([page.querySelector('[data-write="c1"]'), page.querySelector('[data-write="c2"]')].map(Boolean)).toEqual([true, false]);
  });

  it('keeps the own value, takes the new one, or saves a third', async () => {
    const { page, click, type, post, getAllPages } = await open();
    await click('[data-keep="c1"]');
    expect(post).toHaveBeenLastCalledWith(RESOLVE, { choice: 'keep_customer' });
    expect(getAllPages).toHaveBeenCalledTimes(2);
    await click('[data-take="c1"]');
    expect(post).toHaveBeenLastCalledWith(RESOLVE, { choice: 'take_platform' });
    await click('[data-write="c1"]');
    await type('many');
    expect(page.querySelector('.field-error')?.textContent).toContain('metadataLayers.badValue');
    await type('180');
    expect(post).toHaveBeenLastCalledWith(RESOLVE, { choice: 'combine', value: 180 });
  });

  it('shows what the agent suggests and settles nothing by itself', async () => {
    const { page, click, post } = await open();
    await click('[data-ask="c1"]');
    expect(post).toHaveBeenCalledWith(`/api/v1/actions/${PROPOSE_CONFLICT_ACTION}/invoke`, { args: { conflict_id: 'c1' } });
    for (const part of ['metadataLayers.suggests.combine', '250', 'Room for both.']) expect(page.querySelector('[data-testid="suggestion"]')?.textContent).toContain(part);
    await click('[data-testid="follow"]');
    expect(post).toHaveBeenCalledTimes(1);
    expect(page.querySelector<HTMLTextAreaElement>('[data-testid="new-value"]')?.value).toBe('250');
  });

  it('says so when the agent has no answer', async () => {
    const { page, click } = await open({ status: 'refused' });
    await click('[data-ask="c1"]');
    expect(page.textContent).toContain('metadataLayers.noSuggestion');
    expect(page.querySelector('[data-testid="follow"]')).toBeNull();
  });

  it('reads a typed value by what the setting holds', () => {
    const json = { ...LENGTH, property: 'options', customer: { choices: [] } };
    expect([writtenValue(LENGTH, '12'), writtenValue(LENGTH, '1.5'), writtenValue(json, '{"a":1}'), writtenValue(json, '{'), writtenValue({ ...LENGTH, property: 'name', customer: 'A' }, ' B ')])
      .toEqual([12, undefined, { a: 1 }, undefined, 'B']);
  });
});
