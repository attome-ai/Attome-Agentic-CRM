import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ComboComponent } from '@attome/base/ui';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { FieldsPickerComponent, PrivilegePickerComponent } from './type-pickers.component';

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
    expect(box.value).toBe('privileges.own.billing_issue');
    box.value = 'acme.lift';
    box.dispatchEvent(new Event('input'));
    box.dispatchEvent(new Event('blur'));
    expect(fixture.componentInstance.value()).toBe('acme.lift');
  });
});
