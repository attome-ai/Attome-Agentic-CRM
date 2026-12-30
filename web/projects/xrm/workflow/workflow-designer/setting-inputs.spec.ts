import type { Type } from '@angular/core';
import { By } from '@angular/platform-browser';
import { RuleValueComponent } from '@attome/xrm/core/admin/conditions';
import { EntityService } from '@attome/xrm/core/entity/data';
import { FieldPickerComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { MappingEditorComponent, mappingOf, mappingRows } from './mapping-editor.component';
import { NamedValuesComponent } from './named-values.component';
import { OwnerRulesComponent } from './owner-rules.component';
import { ScheduleEditorComponent } from './schedule-editor.component';
import { SharesEditorComponent } from './shares-editor.component';
import { SpanInputComponent, unitOf } from './span-input.component';
import { TypedValueComponent } from './typed-value.component';

// The inputs that a flow's settings are given with: each takes a value as the server keeps it, and gives one back.

const LEAD = { name: 'lead', fields: [{ name: 'source', display_name: 'Source', field_type: 'text' }] };

/** Draws an input; what it gives back is given to it again, as the settings do. */
async function open<T extends { changed: { subscribe(next: (value: unknown) => void): unknown } }>(type: Type<T>, takes: string, value: unknown, more: Record<string, unknown> = {}, empty?: unknown) {
  adminPage('/none', {}, { providers: [{ provide: EntityService, useValue: { getSchema: () => of(LEAD) } }] });
  const page = await openInTest(type, { [takes]: value, ...more });
  const changed = vi.fn((next: unknown) => page.fixture.componentRef.setInput(takes, next ?? empty));
  page.fixture.componentInstance.changed.subscribe(changed);
  const part = (name: string, nth = 0) => {
    const found = page.page.querySelectorAll<HTMLInputElement>(`[data-part="${name}"]`)[nth];
    if (!found) throw new Error(`there is no ${name} no. ${nth}`);
    return found;
  };
  return {
    ...page, changed, part,
    last: () => changed.mock.lastCall?.[0],
    write: async (name: string, text: string, nth = 0) => { const field = part(name, nth); field.value = text; field.dispatchEvent(new Event('input')); field.dispatchEvent(new Event('change')); await page.settle(); },
    click: async (name: string, nth = 0) => { part(name, nth).click(); await page.settle(); },
  };
}

describe('a value of one kind or another', () => {
  it('keeps a number a number, a yes a yes, and a text a text', async () => {
    const page = await open(TypedValueComponent, 'value', 'new');
    expect(page.part('kind').value).toBe('text');
    await page.write('kind', 'number');
    await page.write('value', '12.5');
    expect(page.last()).toBe(12.5);
    await page.write('kind', 'yes');
    await page.write('value', 'true');
    expect(page.last()).toBe(true);
    await page.write('kind', 'text');
    await page.write('value', '007');
    expect(page.last()).toBe('007');
  });

  it('is asked for as what it has to be, when that is known', async () => {
    const page = await open(TypedValueComponent, 'value', 3, { as: 'number' });
    expect(page.has('[data-part="kind"]')).toBe(false);
    await page.write('value', '');
    expect(page.last()).toBeUndefined();
  });
});

describe('a length of time', () => {
  it('is said in the largest unit that fits', () => {
    expect([[90, 'minute'], [86_400, 'second'], [48, 'hour'], [0, 'second'], [1500, 'millisecond'], [60_000, 'millisecond']].map(([value, of]) => unitOf(value as number, of as 'second'))).toEqual(['minute', 'day', 'day', 'second', 'millisecond', 'minute']);
  });

  it('is kept in the unit the server counts in', async () => {
    const page = await open(SpanInputComponent, 'value', 259_200, { of: 'second' });
    expect([page.part('number').value, page.part('unit').value]).toEqual(['3', 'day']);
    await page.write('number', '2');
    expect(page.last()).toBe(172_800);
    await page.write('unit', 'hour');
    expect(page.last()).toBe(7200);
    // 24 hours stay hours while somebody writes them.
    await page.write('number', '24');
    expect([page.last(), page.part('number').value, page.part('unit').value]).toEqual([86_400, '24', 'hour']);
    await page.write('number', '');
    expect(page.last()).toBeUndefined();
  });

  it('shows what counts while nothing is given', async () => {
    const page = await open(SpanInputComponent, 'value', undefined, { of: 'hour', default: 72 });
    expect([page.part('number').placeholder, page.part('unit').value]).toEqual(['3', 'day']);
  });
});

describe('when a flow starts by itself', () => {
  it('is at a time of day, on all days or some', async () => {
    const page = await open(ScheduleEditorComponent, 'schedule', undefined);
    await page.write('way', 'daily_at');
    expect(page.last()).toEqual({ daily_at: '09:00' });
    const day = async (n: number) => { page.find(`[data-day="${n}"]`).click(); await page.settle(); };
    await day(6);
    await day(7);
    await page.write('time', '07:30');
    expect(page.last()).toEqual({ daily_at: '07:30', weekdays: [1, 2, 3, 4, 5] });
    await day(6);
    await day(7);
    // Every day is no choice of days.
    expect(page.last()).toEqual({ daily_at: '07:30' });
  });

  it('never is on no day at all', async () => {
    const page = await open(ScheduleEditorComponent, 'schedule', { daily_at: '9:00', weekdays: [1] });
    expect(page.part('time').value).toBe('09:00');
    page.find('[data-day="1"]').click();
    await page.settle();
    expect(page.changed).not.toHaveBeenCalled();
  });

  it('is every so often, at most a day apart, or by a cron rule', async () => {
    const page = await open(ScheduleEditorComponent, 'schedule', { every_minutes: 30 });
    await page.write('number', '9000');
    expect(page.last()).toEqual({ every_minutes: 1440 });
    await page.write('way', 'cron');
    await page.write('cron', '0 6 1 * *');
    expect(page.last()).toEqual({ cron: '0 6 1 * *' });
    expect(page.part('words').textContent).toBeTruthy();
  });
});

describe('values by their names', () => {
  it('asks for those that are known, and takes any other', async () => {
    const page = await open(NamedValuesComponent, 'values', { extra: 'x' }, { asked: [{ name: 'vat_number', label: 'VAT number', kind: 'text', required: true, note: '15 digits' }] });
    expect(page.text('[data-value="vat_number"]')).toContain('15 digits');
    await page.type('[data-value="vat_number"] [data-part="value"]', '300000000000003');
    expect(page.last()).toEqual({ extra: 'x', vat_number: '300000000000003' });
    await page.write('name', ' depth ');
    await page.click('add');
    expect(page.last()).toEqual({ extra: 'x', vat_number: '300000000000003', depth: '' });
    page.find('[data-value="extra"] [data-part="remove"]').click();
    await page.settle();
    expect(page.last()).toEqual({ vat_number: '300000000000003', depth: '' });
  });

  it('does not take a name twice, and is nothing once the last one is gone', async () => {
    const page = await open(NamedValuesComponent, 'values', { a: 1 }, {}, {});
    await page.write('name', 'a');
    expect(page.part('add').disabled).toBe(true);
    await page.click('remove');
    expect(page.last()).toBeUndefined();
  });
});

describe('what a step puts together', () => {
  it('is read and written as the server does it', () => {
    const mapping = { name: '/record/full_name', city: { from: '/city', default: 'Riyadh' }, source: { value: 'web' }, nothing: { value: null }, all: '' };
    expect(mappingRows(mapping)).toEqual([
      { to: 'name', from: 'record.full_name' }, { to: 'city', from: 'city', otherwise: 'Riyadh' }, { to: 'source', from: null, value: 'web' }, { to: 'nothing', from: null, value: null },
      { to: 'all', from: '' },
    ]);
    expect(mappingOf(mappingRows(mapping))).toEqual(mapping);
    expect([mappingRows(null), mappingOf([])]).toEqual([[], undefined]);
  });

  it('takes what comes in under the same name, a fixed value, or something else when nothing comes', async () => {
    const page = await open(MappingEditorComponent, 'mapping', undefined, { names: [{ value: 'record.email', label: 'Email' }], targets: [{ value: 'email', label: 'Email address' }, { value: 'city', label: 'City' }] });
    await page.choose('mapping-add', 'email');
    expect(page.last()).toEqual({ email: '/record/email' });
    await page.type('[data-row="email"] [role="combobox"]', 'mail');
    page.find('[data-row="email"] [role="combobox"]').dispatchEvent(new Event('blur'));
    await page.settle();
    // What has a value is not offered again.
    await expect(page.choose('mapping-add', 'email')).rejects.toThrow('does not offer');
    await page.choose('mapping-add', 'city');
    expect(page.last()).toEqual({ email: '/mail', city: '/city' });
    await page.write('kind', 'value', 1);
    await page.type('[data-row="city"] [data-part="value"]', 'Jeddah');
    expect(page.last()).toEqual({ email: '/mail', city: { value: 'Jeddah' } });
    page.find('[data-row="email"] [data-part="otherwise"]').click();
    await page.settle();
    await page.type('[data-row="email"] [data-part="value"]', 'none');
    expect(page.last()).toEqual({ email: { from: '/mail', default: 'none' }, city: { value: 'Jeddah' } });
    page.find('[data-row="email"] [data-part="remove"]').click();
    await page.settle();
    expect(page.last()).toEqual({ city: { value: 'Jeddah' } });
  });

  // regression: a name that was emptied means all of it to the server, and looked like nothing at all.
  it('says so when all of it is taken', async () => {
    const page = await open(MappingEditorComponent, 'mapping', { payload: '/record' });
    await page.type('[role="combobox"]', '');
    page.find('[role="combobox"]').dispatchEvent(new Event('blur'));
    await page.settle();
    expect([page.last(), page.part('kind').value, page.has('[data-part="otherwise"]')]).toEqual([{ payload: '' }, 'all', false]);
    await page.write('kind', 'from');
    expect(page.last()).toEqual({ payload: '/payload' });
  });
});

describe('who gets which records', () => {
  it('is said by a field, its value and a person', async () => {
    const page = await open(OwnerRulesComponent, 'rules', undefined, { entity: 'lead' });
    await page.click('add');
    expect(page.last()).toEqual([{}]);
    page.fixture.debugElement.query(By.directive(FieldPickerComponent)).componentInstance.value.set('source');
    await page.settle();
    page.fixture.debugElement.query(By.directive(RuleValueComponent)).componentInstance.changed.emit('web');
    await page.settle();
    page.fixture.debugElement.query(By.directive(RecordPickerComponent)).componentInstance.value.set('u-7');
    await page.settle();
    expect(page.last()).toEqual([{ field: 'source', equals: 'web', user: 'u-7' }]);
    // Another field has other values.
    page.fixture.debugElement.query(By.directive(FieldPickerComponent)).componentInstance.value.set('city');
    await page.settle();
    expect(page.last()).toEqual([{ field: 'city', user: 'u-7' }]);
    await page.click('remove');
    expect(page.last()).toBeUndefined();
  });
});

describe('how people are split', () => {
  it('names the ways A, B, C and says what part each gets', async () => {
    const page = await open(SharesEditorComponent, 'value', undefined);
    await page.click('add');
    await page.click('add');
    expect(page.last()).toEqual([{ name: 'A', weight: 1 }, { name: 'B', weight: 1 }]);
    await page.write('weight', '3', 1);
    expect(page.page.querySelectorAll('.hint')[1].textContent).toContain('75');
    // negative: a weight below one is no weight.
    await page.write('weight', '0', 1);
    expect(page.last()).toEqual([{ name: 'A', weight: 1 }, { name: 'B', weight: 3 }]);
    await page.click('remove', 0);
    await page.click('add');
    expect((page.last() as { name: string }[]).map(one => one.name)).toEqual(['B', 'A']);
  });
});
