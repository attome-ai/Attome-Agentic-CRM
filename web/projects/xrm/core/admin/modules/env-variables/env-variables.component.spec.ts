import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { type EnvVariable, EnvVariablesComponent, standing, typedValue } from './env-variables.component';

const BASE = '/api/v1/admin/env-variables';
const URL: EnvVariable = {
  name: 'erp_url', type: 'url', required: true, default: null, description_en: 'Where the ERP answers', description_ar: null, value: null, is_set: false, updated_at: null, updated_by: null, row_version: null,
};
const KEY: EnvVariable = { ...URL, name: 'erp_key', type: 'secret', description_en: null, is_set: true, updated_at: '2026-10-16T08:00:00Z', updated_by: 'u-1', row_version: 2 };
const LIVE: EnvVariable = { ...URL, name: 'erp_live', type: 'boolean', required: false, default: false };

describe('EnvVariablesComponent (A30-T3)', () => {
  async function open(sure = true) {
    const get = vi.fn((url: string) => of({
      items: url.endsWith('/history') ? [
        { id: '2', change: 'cleared', value: null, is_secret: true, changed_by: 'u-1', changed_at: '2026-10-17T08:00:00Z' },
        { id: '1', change: 'set', value: null, is_secret: true, changed_by: 'u-1', changed_at: '2026-10-16T08:00:00Z' },
      ] : [URL, KEY, LIVE],
    }));
    const put = vi.fn((_url: string, _body: unknown) => of(undefined));
    const remove = vi.fn((_url: string) => of(undefined));
    const confirm = vi.fn(async () => sure);
    TestBed.configureTestingModule({
      imports: [EnvVariablesComponent], providers: [...pageProviders({ get, put, delete: remove }), { provide: DialogService, useValue: { confirm } }],
    });
    const fixture = TestBed.createComponent(EnvVariablesComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); await settle(); };
    const type = async (text: string) => {
      const field = page.querySelector<HTMLInputElement>('[data-testid="new-value"]')!;
      field.value = text;
      field.dispatchEvent(new Event('input'));
      page.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
      await settle();
    };
    const rows = (id: string) => [...page.querySelectorAll(`[data-testid="${id}"] tbody tr`)].map(row => row.textContent ?? '');
    return { page, click, type, rows, put, remove };
  }

  it('says which values are needed, set or left as they came, and never shows a secret', async () => {
    const { page, rows } = await open();
    expect(page.querySelector('[data-testid="needed"]')?.textContent).toContain('envVariablesPage.neededCount 1');
    const row = (name: string) => rows('variables').find(text => text.includes(name)) ?? '';
    for (const part of ['Where the ERP answers', 'envVariablesPage.states.needed']) expect(row('erp_url')).toContain(part);
    for (const part of ['envVariablesPage.hidden', 'envVariablesPage.states.set', 'name of u-1']) expect(row('erp_key')).toContain(part);
    for (const part of ['ui.no', 'envVariablesPage.states.default']) expect(row('erp_live')).toContain(part);
  });

  it('saves a value of the right kind with the version it was read at', async () => {
    const { page, click, type, put } = await open();
    await click('[data-set="erp_url"]');
    await type('not an address');
    expect(page.querySelector('.field-error')?.textContent).toContain('envVariablesPage.wrong.url');
    await type('https://erp.test.local');
    expect(put).toHaveBeenCalledWith(`${BASE}/erp_url`, { value: 'https://erp.test.local', row_version: null });
    await click('[data-set="erp_key"]');
    expect(page.querySelector<HTMLInputElement>('[data-testid="new-value"]')?.type).toBe('password');
    await type('s3cret');
    expect(put).toHaveBeenLastCalledWith(`${BASE}/erp_key`, { value: 's3cret', row_version: 2 });
  });

  it('clears a value only after a question, and shows who changed it', async () => {
    const { click, rows, remove } = await open(false);
    await click('[data-clear="erp_key"]');
    expect(remove).not.toHaveBeenCalled();
    await click('[data-history="erp_key"]');
    expect(rows('changes')[0]).toMatch(/envVariablesPage\.cleared.*name of u-1/);
    expect(rows('changes')[1]).toContain('envVariablesPage.hidden');
    TestBed.resetTestingModule();
    const sure = await open();
    await sure.click('[data-clear="erp_key"]');
    expect(sure.remove).toHaveBeenCalledWith(`${BASE}/erp_key`);
  });

  it('reads a typed value by its kind', () => {
    expect([typedValue('number', '3.5'), typedValue('number', ''), typedValue('boolean', 'true'), typedValue('url', 'ftp://x'), typedValue('text', ''), typedValue('text', ' a ')])
      .toEqual([3.5, undefined, true, undefined, undefined, ' a ']);
    expect(standing({ ...URL, required: false })).toBe('empty');
  });
});
