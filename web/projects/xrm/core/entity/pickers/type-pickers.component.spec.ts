import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ComboComponent } from '@attome/base/ui';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { RecordPickerComponent } from './record-picker.component';
import { FieldPickerComponent, FieldsPickerComponent, PrivilegePickerComponent, TypePickerComponent } from './type-pickers.component';

const SCHEMA = { name: 'Contact', plural_name: 'Contacts', relationships: [], fields: ['first_name', 'email'].map(name => ({ name, display_name: name === 'email' ? 'Email address' : 'First name', field_type: 'text', options: null })) };

describe('FieldsPickerComponent', () => {
  it('collects fields by their labels, each once, and takes them out again', async () => {
    TestBed.configureTestingModule({ providers: pageProviders({ get: () => of(SCHEMA) }) });
    const fixture = TestBed.createComponent(FieldsPickerComponent);
    fixture.componentRef.setInput('entity', 'contact');
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const combo = fixture.debugElement.query(By.directive(ComboComponent)).componentInstance as ComboComponent;
    for (const value of ['email', 'first_name', 'email']) { combo.choose({ value, label: value }); await settle(); }
    expect(fixture.componentInstance.names()).toEqual(['email', 'first_name']);
    const page: HTMLElement = fixture.nativeElement;
    expect([...page.querySelectorAll('.chip')].map(chip => chip.textContent?.trim())).toEqual(['Email address', 'First name']);
    page.querySelector<HTMLElement>('.chip-remove')!.click();
    expect(fixture.componentInstance.names()).toEqual(['first_name']);
  });
});

describe('a picker whose choices cannot be fetched', () => {
  const FAILED = '[data-testid="choices-failed"]';
  const refusal = (kind: string) => throwError(() => ({ kind }));
  /** Fails while `down`; the picker is asked to try again once it is up. */
  const create = async <T>(type: new () => T, inputs: Record<string, unknown>, up: () => unknown) => {
    const state = { down: true };
    const ask = vi.fn(() => (state.down ? refusal('internal') : up()));
    TestBed.configureTestingModule({ providers: pageProviders({ get: ask, getAllPages: ask, post: ask }) });
    const fixture = TestBed.createComponent(type);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    return { state, settle, page: fixture.nativeElement as HTMLElement, combo: fixture.debugElement.query(By.directive(ComboComponent)).componentInstance as ComboComponent };
  };

  it('says so for record types, and finds them once they can be read', async () => {
    const { state, settle, page, combo } = await create(TypePickerComponent, {}, () => of([{ id: 'e1', logicalname: 'account', name: 'Account' }]));
    expect(page.querySelector(FAILED)?.getAttribute('role')).toBe('alert');
    state.down = false;
    page.querySelector<HTMLButtonElement>(`${FAILED} button`)!.click();
    await settle();
    expect(page.querySelector(FAILED)).toBeNull();
    expect(combo.options().map(option => option.label)).toEqual(['Account']);
  });

  it('says so for the fields of a record type', async () => {
    const { state, settle, page, combo } = await create(FieldPickerComponent, { entity: 'contact' }, () => of(SCHEMA));
    expect(page.querySelector(FAILED)).not.toBeNull();
    state.down = false;
    page.querySelector<HTMLButtonElement>(`${FAILED} button`)!.click();
    await settle();
    expect(page.querySelector(FAILED)).toBeNull();
    expect(combo.options()).toHaveLength(2);
  });

  it('says so for records that are searched for', async () => {
    vi.useFakeTimers();
    try {
      TestBed.configureTestingModule({ providers: pageProviders({ get: () => refusal('internal'), post: () => refusal('internal') }) });
      const fixture = TestBed.createComponent(RecordPickerComponent);
      fixture.componentRef.setInput('entity', 'account');
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      expect(page.querySelector(FAILED)).toBeNull();
      fixture.componentInstance.look('faisal');
      vi.advanceTimersByTime(250);
      fixture.detectChanges();
      expect(page.querySelector(FAILED)).not.toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('PrivilegePickerComponent', () => {
  const create = async (getAllPages: () => unknown) => {
    TestBed.configureTestingModule({ providers: pageProviders({ get: vi.fn(() => of([])), getAllPages: vi.fn(getAllPages) }) });
    const fixture = TestBed.createComponent(PrivilegePickerComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };

  it('offers the permissions in words and by their code, sorted', async () => {
    const fixture = await create(() => of([{ id: '1', key: 'ops.read', name: 'ops.read' }, { id: '2', key: 'acme.lift', name: 'Lift the crane' }]));
    expect(fixture.componentInstance.options()).toEqual([
      { value: 'acme.lift', label: 'Lift the crane', note: 'acme.lift' }, { value: 'ops.read', label: 'privileges.own.ops_read', note: 'ops.read' },
    ]);
  });

  it('still shows what is chosen, and takes a typed code, for who may not read the list', async () => {
    const fixture = await create(() => throwError(() => ({ kind: 'forbidden' })));
    fixture.componentInstance.value.set('billing.issue');
    fixture.detectChanges();
    const box = (fixture.nativeElement as HTMLElement).querySelector('input')!;
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="choices-failed"]')).toBeNull();
    expect(box.value).toBe('privileges.own.billing_issue');
    box.value = 'acme.lift';
    box.dispatchEvent(new Event('input'));
    box.dispatchEvent(new Event('blur'));
    expect(fixture.componentInstance.value()).toBe('acme.lift');
  });
});
