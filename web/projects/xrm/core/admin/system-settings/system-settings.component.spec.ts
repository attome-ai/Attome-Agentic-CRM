import { TestBed } from '@angular/core/testing';
import type { WritableSignal } from '@angular/core';
import { LangService, SdkService } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { sdkFromApi } from '../../../testing/sdk-from-api';
import { SystemSettingsComponent } from './system-settings.component';
import { plainDescription, settingName } from '@attome/xrm/core/admin/data';

const setting = (key: string, schema: object, value: unknown) =>
  ({ key, schema, value, area: 'ai', description: `About ${key}`, description_ar: 'وصف', source: 'default' });
const TIME = { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' };
const QUIET = { type: 'array', items: { type: 'object', properties: { start: TIME, end: TIME }, required: ['start', 'end'] } };
const ITEMS = [
  setting('ai.mcp_entity_admission', { type: 'object' }, { contact: ['read'] }),
  setting('compliance.double_opt_in_countries', { type: 'array', items: { type: 'string' } }, ['DE', 'AT']),
  setting('jobs.quiet_windows', QUIET, [{ start: '08:00', end: '18:00' }]),
  setting('approval.email_decide_actions', { type: 'array', items: { type: 'string' } }, ['approval_process']),
  setting('feature.scan.enabled', { type: 'object' }, { deployment: false, roles: ['x'] }),
  setting('commerce.guest_account', { type: ['string', 'null'] }, null),
];

const ENTITIES = [{ logicalname: 'contact', name: 'Contact', label: 'جهة الاتصال' }, { logicalname: 'lead', name: 'Lead' }];

/** `mine` are the person's own settings, `refused` the kind of refusal the deployment's are answered with. */
function setUp(lang = 'en', answers: { mine?: typeof ITEMS; refused?: string } = {}) {
  const put = vi.fn((path: string, body: { value: unknown }) =>
    of({ ...ITEMS.find(i => path.endsWith(i.key))!, value: body.value }));
  const get = (p: string) => (!p.includes('admin') ? of({ items: answers.mine ?? [] }) : answers.refused ? throwError(() => ({ kind: answers.refused })) : of({ items: ITEMS }));
  TestBed.configureTestingModule({
    imports: [SystemSettingsComponent],
    providers: [
      ...pageProviders({}),
      { provide: SdkService, useValue: sdkFromApi({ get, getAllPages: () => of(ENTITIES), put }) },
    ],
  });
  (TestBed.inject(LangService).current as WritableSignal<string>).set(lang);
  const fixture = TestBed.createComponent(SystemSettingsComponent);
  fixture.detectChanges();
  const c = fixture.componentInstance;
  return { fixture, c, put, root: fixture.nativeElement as HTMLElement, row: (key: string) => c.deploymentSettings().find(r => r.view.key === key)! };
}

describe('SystemSettingsComponent', () => {
  it('shows names, never [object Object], for every kind of value', async () => {
    const { fixture, root } = setUp('ar');
    await fixture.whenStable();
    const names = Array.from(root.querySelectorAll('.setting .row-text > strong')).map(e => e.textContent);
    expect(names).toEqual(ITEMS.map(i => settingName(i.key, 'ar')));
    const values = Array.from(root.querySelectorAll<HTMLInputElement>('.setting-control input')).map(e => e.value);
    expect(values.join()).not.toMatch(/\[object|[[{]/);
    const picked = Array.from(root.querySelectorAll<HTMLSelectElement>('.setting-control select')).map(e => e.selectedOptions[0].textContent?.trim());
    expect(picked).toEqual(['جهة الاتصال', 'ألمانيا', 'النمسا', 'خطوة في مسار موافقة']);
    expect(Array.from(root.querySelectorAll<HTMLInputElement>('input[type=time]')).map(e => e.value)).toEqual(['08:00', '18:00']);
    expect(root.querySelector('.setting code')).toBeNull();
  });

  it('saves a structured value with its button, without the empty rows', () => {
    const { fixture, c, put, row, root } = setUp();
    const quiet = row('jobs.quiet_windows');
    c.edit(quiet, [{ start: '22:00', end: '06:00' }, { start: '', end: '' }], false);
    expect(put).not.toHaveBeenCalled();
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('[data-testid="setting-save"]')!.click();
    expect(put.mock.lastCall?.[1].value).toEqual([{ start: '22:00', end: '06:00' }]);
    expect(quiet.dirty()).toBe(false);
  });

  it('adds a row, names it, and puts a map back as it was stored', async () => {
    const { fixture, c, put, row, root } = setUp();
    await fixture.whenStable();
    const admission = row('ai.mcp_entity_admission');
    const part = root.querySelector('[data-setting="ai.mcp_entity_admission"]')!;
    [...part.querySelectorAll<HTMLButtonElement>('[data-testid="value-add"]')].at(-1)!.click();
    fixture.detectChanges();
    const added = part.querySelectorAll<HTMLSelectElement>('select')[1];
    added.value = 'lead';
    added.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    c.save(admission, false);
    expect(put.mock.lastCall?.[1].value).toEqual({ contact: ['read'], lead: [] });
  });

  it('never says "nothing found" when the settings could not be loaded', async () => {
    const answers: { refused?: string } = { refused: 'internal' };
    const { fixture, root } = setUp('en', answers);
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="message-error"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="message-empty"]')).toBeNull();
    answers.refused = undefined;
    root.querySelector<HTMLButtonElement>('[data-testid="try-again"]')!.click();
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="message-error"]')).toBeNull();
    expect(root.querySelectorAll('.setting')).toHaveLength(ITEMS.length);
  });

  it('shows only their own settings to somebody who may not see the deployment\'s', async () => {
    const { fixture, root } = setUp('en', { refused: 'forbidden', mine: [ITEMS[0]] });
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="message-error"]')).toBeNull();
    expect(root.querySelectorAll('.setting')).toHaveLength(1);
  });

  it('undoes an unsaved change', () => {
    const { c, row } = setUp();
    const countries = row('compliance.double_opt_in_countries');
    c.edit(countries, ['FR'], false);
    c.undo(countries);
    expect(countries.draft()).toEqual(['DE', 'AT']);
    expect(countries.dirty()).toBe(false);
  });

  it('switches a feature and keeps the rest of its policy', () => {
    const { c, put, row } = setUp();
    row('feature.scan.enabled').draft.set(true);
    c.save(row('feature.scan.enabled'), false);
    expect(put.mock.lastCall?.[1].value).toEqual({ deployment: true, roles: ['x'] });
  });

  it('finds a setting by its name', () => {
    const { c } = setUp();
    c.query.set('barcode');
    expect(c.areas().flatMap(a => a.rows.map(r => r.view.key))).toEqual(['feature.scan.enabled']);
  });

  it('leaves internal task numbers out of descriptions', () => {
    expect(plainDescription('How many hours (F6-T14). 48 by default.')).toBe('How many hours. 48 by default.');
    expect(plainDescription('A phone number (E.164) or extension')).toBe('A phone number (E.164) or extension');
  });
});
