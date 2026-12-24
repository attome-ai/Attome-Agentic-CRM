import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { FirstRunComponent, type RegionSetupView, SETUP_URL } from './first-run.component';

const VIEW: RegionSetupView = {
  country: null, language: null, calendar: null, pack_available: true,
  countries: [
    { code: 'AE', name: 'United Arab Emirates', name_ar: 'الإمارات', currency_code: 'AED', time_zone: 'Asia/Dubai', default_date_calendar: 'gregorian', week_start: 'mon' },
    { code: 'SA', name: 'Saudi Arabia', name_ar: 'السعودية', currency_code: 'SAR', time_zone: 'Asia/Riyadh', default_date_calendar: 'both', week_start: 'sun' },
  ],
};
const IN_UAE: RegionSetupView = { ...VIEW, country: 'AE', language: 'en', calendar: 'hijri' };

describe('FirstRunComponent (X12-T3)', () => {
  async function open(view: RegionSetupView, sure = true) {
    const api = { get: vi.fn(() => of(view)), post: vi.fn(() => of(view)) };
    const confirm = vi.fn(async () => sure);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
    const set = vi.fn(async () => undefined);
    Object.assign(TestBed.inject(LangService), { set });
    const fixture = TestBed.createComponent(FirstRunComponent);
    const page: HTMLElement = fixture.nativeElement;
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const chosen = (): (string | undefined)[] => ['country', 'language', 'calendar'].map(name => page.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value);
    const pick = async (selector: string): Promise<void> => { page.querySelector<HTMLInputElement>(`${selector} input`)!.click(); await settle(); };
    const save = async (): Promise<void> => { page.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    return { api, confirm, set, page, chosen, pick, save };
  }

  it('starts on Saudi Arabia, in Arabic, with its own calendar', async () => {
    const { page, chosen, pick } = await open(VIEW);
    expect(chosen()).toEqual(['SA', 'ar', 'both']);
    expect(page.querySelector('[data-country="AE"]')?.textContent).toContain('firstRun.brings United Arab Emirates Dirham Gulf Standard Time Monday');
    await pick('[data-country="AE"]');
    expect(chosen()).toEqual(['AE', 'ar', 'gregorian']);
  });

  it('sets up the country, and starts the person in its language', async () => {
    const { api, confirm, set, page, pick, save } = await open(VIEW);
    await pick('[data-language="en"]');
    await save();
    expect(api.post).toHaveBeenCalledWith(SETUP_URL, { country: 'SA', language: 'en', calendar: 'both' });
    expect(confirm).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith('en');
    expect(page.querySelector('[data-done]')?.textContent).toContain('firstRun.done Saudi Arabia');
  });

  it('opens on what is set, and leaves the person\'s own language alone', async () => {
    // regression: it always opened on Arabic, so saving again turned an English deployment Arabic.
    const { api, set, chosen, page, save } = await open(IN_UAE);
    expect(chosen()).toEqual(['AE', 'en', 'hijri']);
    expect(page.querySelector('[data-country="AE"] .chip')).not.toBeNull();
    await save();
    expect(api.post).toHaveBeenCalledWith(SETUP_URL, { country: 'AE', language: 'en', calendar: 'hijri' });
    expect(set).not.toHaveBeenCalled();
  });

  it('asks before the country changes', async () => {
    const { api, confirm, pick, save } = await open(IN_UAE, false);
    await pick('[data-country="SA"]');
    await save();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'firstRun.ask Saudi Arabia', message: 'firstRun.askText Saudi Riyal' }));
    expect(api.post).not.toHaveBeenCalled();
  });

  it('says what to do when the countries are not on the server', async () => {
    const { page } = await open({ ...VIEW, pack_available: false, countries: [] });
    expect(page.querySelector('base-message')?.textContent).toContain('firstRun.missingText');
    expect(page.querySelector('form')).toBeNull();
  });
});
