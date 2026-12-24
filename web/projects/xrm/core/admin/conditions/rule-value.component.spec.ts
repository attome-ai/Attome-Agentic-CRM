import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { pageProviders } from '../../../testing/page-providers';
import { RuleField, RuleValueComponent, scalarFromInput } from './rule-value.component';

const STATUS: RuleField = { name: 'status', label: 'Status', kind: 'choice', choices: ['open', 'on_hold'], choiceLabels: { open: 'Running' } };
const OWNER: RuleField = { name: 'owner_ref', label: 'Owner', kind: 'lookup', choices: [], target: 'user_account' };

describe('RuleValueComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [RuleValueComponent], providers: pageProviders({ get: () => of({ items: [], total: 0 }) }) }));

  function render(field: RuleField, value?: unknown, many = false) {
    const fixture = TestBed.createComponent(RuleValueComponent);
    fixture.componentRef.setInput('field', field);
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('many', many);
    fixture.componentRef.setInput('label', 'Value');
    fixture.detectChanges();
    const sent: unknown[] = [];
    fixture.componentInstance.changed.subscribe(one => sent.push(one));
    return { fixture, el: fixture.nativeElement as HTMLElement, sent };
  }

  function type(box: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
    box.value = value;
    box.dispatchEvent(new Event('change'));
  }

  it('offers the choices of a field by their words', () => {
    const { el, sent } = render(STATUS, 'on_hold');
    const box = el.querySelector('select') as HTMLSelectElement;
    expect([...box.options].map(option => option.textContent)).toEqual(['conditions.choose', 'Running', 'On hold']);
    expect(box.value).toBe('on_hold');
    type(box, 'open');
    type(box, '');
    expect(sent).toEqual(['open', undefined]);
  });

  it('asks yes or no for a yes/no field', () => {
    const { el, sent } = render({ name: 'is_vip', label: 'VIP', kind: 'bool', choices: [] }, true);
    const box = el.querySelector('select') as HTMLSelectElement;
    expect(box.value).toBe('true');
    type(box, 'false');
    expect(sent).toEqual([false]);
  });

  it('ticks several choices', () => {
    const { el, sent } = render(STATUS, ['open'], true);
    const boxes = el.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    expect([...boxes].map(box => box.checked)).toEqual([true, false]);
    boxes[1].click();
    boxes[0].click();
    expect(sent).toEqual([['open', 'on_hold'], undefined]);
  });

  it('finds a linked record by its name', () => {
    const { fixture, el, sent } = render(OWNER);
    const picker = fixture.debugElement.query(By.directive(RecordPickerComponent)).componentInstance as RecordPickerComponent;
    expect(el.querySelector('input[type=text]')?.getAttribute('aria-label') ?? picker.label()).toBe('Value');
    expect(picker.entity()).toBe('user_account');
    picker.value.set('u-1');
    fixture.detectChanges();
    expect(sent).toEqual(['u-1']);
  });

  it('keeps several records as names that can be taken out', async () => {
    const { fixture, el, sent } = render(OWNER, ['u-1', 'u-2'], true);
    await fixture.whenStable();
    fixture.detectChanges();
    const names = [...el.querySelectorAll('.chip')];
    expect(names.map(one => one.textContent?.trim())).toEqual(['name of u-1', 'name of u-2']);
    names[0].querySelector('button')?.click();
    expect(sent).toEqual([['u-2']]);
  });

  it('takes one value on each line where nothing can be offered', () => {
    const { el, sent } = render({ name: 'amount', label: 'Amount', kind: 'number', choices: [] }, undefined, true);
    type(el.querySelector('textarea') as HTMLTextAreaElement, '1\n 2 \n\n3');
    expect(sent).toEqual([[1, 2, 3]]);
  });

  it('shows a number and a day in boxes of their own', () => {
    expect(render({ name: 'amount', label: 'Amount', kind: 'number', choices: [] }, 12.5).el.querySelector('input')?.type).toBe('number');
    expect(render({ name: 'due', label: 'Due', kind: 'date', choices: [] }, '2026-09-01').el.querySelector('input')?.type).toBe('date');
  });
});

describe('scalarFromInput', () => {
  it('reads by the kind of the field, and keeps what is no number for the server to name', () => {
    expect(scalarFromInput('number', '12.5')).toBe(12.5);
    expect(scalarFromInput('number', 'abc')).toBe('abc');
    expect(scalarFromInput('bool', 'false')).toBe(false);
    expect(scalarFromInput('text', '  hi ')).toBe('hi');
    expect(scalarFromInput('date', '')).toBeUndefined();
  });
});
