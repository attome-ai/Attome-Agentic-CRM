import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { type LimitView, LimitsComponent, inRange, peakShare } from './limits.component';

const RECORDS: LimitView = {
  key: 'bulk.max_records_per_request', purpose: 'records one bulk request may carry', kind: 'resource', scope: 'runtime_setting',
  value: 500, default: 500, floor: 1, ceiling: 10000, unit: 'records', hits_7d: 3, peak_7d: 425, warning: true,
};
const SIZE: LimitView = {
  ...RECORDS, key: 'http.max_body_bytes', purpose: 'the largest request body read', scope: 'boot_config',
  value: 10_000_000, default: 10_000_000, ceiling: 1_000_000_000, unit: 'bytes', hits_7d: 0, peak_7d: 0, warning: false,
};

describe('LimitsComponent', () => {
  async function open() {
    const get = vi.fn((_: string) => of({ items: [RECORDS, SIZE] }));
    const put = vi.fn((_url: string, _body: unknown) => of({}));
    TestBed.configureTestingModule({ imports: [LimitsComponent], providers: pageProviders({ get, put }) });
    const fixture = TestBed.createComponent(LimitsComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    return { page: fixture.nativeElement as HTMLElement, put, settle };
  }

  it('writes each limit with its unit and offers a change only where it is a setting', async () => {
    const { page } = await open();
    const [records, size] = [...page.querySelectorAll('[data-testid="limits"] tbody tr')];
    expect(records.textContent).toContain('85%');
    expect(records.textContent).toContain('limitsPage.near');
    expect(records.querySelector('[data-change]')).not.toBeNull();
    expect(size.textContent).toContain('10 MB');
    expect(size.textContent).toContain('limitsPage.inFile');
    expect(size.querySelector('[data-change]')).toBeNull();
  });

  it('saves a value inside the range and no other', async () => {
    const { page, put, settle } = await open();
    page.querySelector<HTMLButtonElement>('[data-change]')?.click();
    await settle();
    const field = page.querySelector<HTMLInputElement>('[data-testid="limit-value"]');
    const write = async (text: string) => {
      if (field) field.value = text;
      field?.dispatchEvent(new Event('input'));
      await settle();
    };
    await write('10001');
    expect(page.querySelector<HTMLButtonElement>('[data-testid="limit-save"]')?.disabled).toBe(true);
    await write('800');
    page.querySelector('#limit-form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(put.mock.calls[0][0]).toBe('/api/v1/admin/settings/limits.bulk.max_records_per_request');
    expect(put.mock.calls[0][1]).toMatchObject({ scope: 'deployment', value: 800 });
  });

  it('knows a share only of a limit that is set', () => {
    expect(peakShare(RECORDS)).toBe(0.85);
    expect(peakShare({ ...RECORDS, value: 0 })).toBe(0);
    expect([0, 2.5, Number.NaN, 500].map(value => inRange(RECORDS, value))).toEqual([false, false, false, true]);
  });
});
