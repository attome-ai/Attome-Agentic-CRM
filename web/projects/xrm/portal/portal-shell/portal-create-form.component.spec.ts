import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CLOCK } from '../../testing/clock';
import { pageProviders } from '../../testing/page-providers';
import { PortalCreateFormComponent, createOf, formFields } from './portal-create-form.component';
import { enteredOf, valueFor } from './portal-field.component';
import { PortalPageData } from './portal-page-data';
import { type PortalField, PortalSiteService } from './portal-site.service';

const field = (name: string, field_type = 'text', more: Partial<PortalField> = {}): PortalField =>
  ({ name, label: null, field_type, required: false, writable: true, lookup_entity: null, options: null, ...more });

describe('portal create form (AC11-T2)', () => {
  it('reads a well-formed create target from the page root', () => {
    const doc = { root: { id: 'main', type: 'container', props: { create: { entity: 'deal_registration', fields: ['amount', 'Bad Name', 3] } } } };
    expect(createOf(doc as never)).toEqual({ entity: 'deal_registration', fields: ['amount'] });
    expect(createOf({ root: { id: 'main', type: 'container', props: { create: { entity: 'x; drop', fields: ['a'] } } } } as never)).toBeNull();
    expect(createOf({ root: { id: 'main', type: 'container', props: { create: { entity: 'deal', fields: [] } } } } as never)).toBeNull();
    expect(createOf(null)).toBeNull();
  });

  it('asks only for the writable fields, in the page order, and nothing without create', () => {
    const view = { entity: 'deal', can_create: true, fields: [field('amount', 'currency'), field('status', 'choice', { writable: false }), field('customer_name')] };
    expect(formFields(view, ['customer_name', 'status', 'amount', 'missing']).map(f => f.name)).toEqual(['customer_name', 'amount']);
    expect(formFields({ ...view, can_create: false }, ['amount'])).toEqual([]);
  });

  it('sends numbers as numbers, moments as moments, and leaves empty values out', () => {
    expect(valueFor(field('amount', 'currency'), ' 1500 ', CLOCK)).toBe(1500);
    expect(valueFor(field('name'), '  ', CLOCK)).toBeUndefined();
    expect(valueFor(field('name'), ' Acme ', CLOCK)).toBe('Acme');
    expect(valueFor(field('on', 'bool'), 'true', CLOCK)).toBe(true);
    expect(valueFor(field('regions', 'choice'), ['north', 'east'], CLOCK)).toEqual(['north', 'east']);
    expect(valueFor(field('regions', 'choice'), [], CLOCK)).toBeUndefined();
    const at = field('starts_at', 'date_time');
    expect(valueFor(at, enteredOf(at, '2026-12-24T09:30:00.000Z', CLOCK), CLOCK)).toBe('2026-12-24T09:30:00.000Z');
    expect(enteredOf(field('due', 'date'), '2026-12-24T00:00:00Z', CLOCK)).toBe('2026-12-24');
  });

  it('asks for each field in words with the control it needs, and sends what was entered', async () => {
    const DEAL = {
      entity: 'deal_registration', label: 'Deal', primary_name: null, can_create: true,
      fields: [
        field('customer_name', 'text', { label: 'Customer', required: true }),
        field('stage', 'choice', { options: { choices: ['new', 'in_talks'], option_labels: { new: 'Just met' } } }),
        field('product_ref', 'lookup', { lookup_entity: 'product' }),
        field('description', 'text'), field('expected_close', 'date'), field('is_public', 'bool'),
      ],
    };
    const get = vi.fn((path: string): unknown => path.endsWith('/metadata/deal_registration') ? of(DEAL)
      : path.endsWith('/metadata/product') ? of({ entity: 'product', primary_name: 'title', can_create: false, fields: [field('title')] })
      : of({ items: [{ id: 'p1', row_version: 1, created_at: null, data: { title: 'Lamp' } }], total: 1, page: 1, page_size: 100 }));
    const post = vi.fn(() => of({ id: 'd1' }));
    TestBed.configureTestingModule({ providers: [...pageProviders({ get, post }), PortalPageData] });
    TestBed.inject(PortalSiteService).keyword.set('acme');
    const fixture = TestBed.createComponent(PortalCreateFormComponent);
    fixture.componentRef.setInput('target', { entity: 'deal_registration', fields: DEAL.fields.map(f => f.name) });
    const created = vi.fn();
    fixture.componentInstance.created.subscribe(created);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const control = <T extends HTMLElement>(name: string) => root.querySelector<T>(`#pcf-${name}`)!;

    expect(root.querySelector('h2')?.textContent).toContain('Deal');
    expect([...root.querySelectorAll('label')].map(label => label.textContent?.trim())).toEqual(['Customer', 'Stage', 'Product', 'Description', 'Expected close', 'Is public']);
    expect([...control('stage').querySelectorAll('option')].slice(1).map(option => option.textContent)).toEqual(['Just met', 'In talks']);
    expect([...control('product_ref').querySelectorAll('option')].slice(1).map(option => option.textContent)).toEqual(['Lamp']);
    expect(control('description').tagName).toBe('TEXTAREA');
    expect(control<HTMLInputElement>('expected_close').type).toBe('date');
    expect(root.querySelector<HTMLButtonElement>('[data-create]')!.disabled).toBe(true);

    const enter = (name: string, value: string, event = 'input') => {
      control<HTMLInputElement>(name).value = value;
      control(name).dispatchEvent(new Event(event));
    };
    enter('customer_name', 'Najd');
    enter('stage', 'in_talks', 'change');
    enter('product_ref', 'p1', 'change');
    control<HTMLInputElement>('is_public').click();
    fixture.detectChanges();
    root.querySelector<HTMLElement>('[data-create]')!.click();
    fixture.detectChanges();
    expect(post).toHaveBeenCalledWith('/acme/api/v1/records/deal_registration', { customer_name: 'Najd', stage: 'in_talks', product_ref: 'p1', is_public: true });
    expect(created).toHaveBeenCalled();
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(control<HTMLInputElement>('customer_name').value).toBe('');
  });

  it('says so when the records to choose from could not be read, and reads them again', async () => {
    const choices = vi.fn().mockReturnValueOnce(throwError(() => ({ kind: 'internal' }))).mockReturnValue(of([{ id: 'p1', name: 'Lamp' }]));
    const view = { entity: 'deal', label: 'Deal', primary_name: null, can_create: true, fields: [field('product_ref', 'lookup', { lookup_entity: 'product', required: true })] };
    TestBed.configureTestingModule({ providers: [...pageProviders({}), { provide: PortalPageData, useValue: { view: () => of(view), choices } }] });
    const fixture = TestBed.createComponent(PortalCreateFormComponent);
    fixture.componentRef.setInput('target', { entity: 'deal', fields: ['product_ref'] });
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLElement>('[data-testid="choices-failed"] button')!.click();
    await fixture.whenStable();
    expect(root.querySelector('[data-testid="choices-failed"]')).toBeNull();
    expect(root.querySelector('option:last-of-type')?.textContent).toBe('Lamp');
  });
});
