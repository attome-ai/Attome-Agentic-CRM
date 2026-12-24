import { TestBed } from '@angular/core/testing';
import { SdkService } from '@attome/base';
import { FieldChangeService } from '@attome/xrm/core/admin/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { RefactorDialogComponent } from './refactor-dialog.component';

const FIELDS = [
  { logicalname: 'full_name', name: 'Full name', field_type: 'text' },
  { logicalname: 'first_name', name: 'First name', field_type: 'text' },
  { logicalname: 'phone_1', name: 'Phone 1', field_type: 'phone' },
  { logicalname: 'phone_2', name: 'Phone 2', field_type: 'phone' },
  { logicalname: 'account_ref', name: 'Account', field_type: 'lookup', lookup_entity_name: 'account' },
];

describe('RefactorDialogComponent', () => {
  function setup() {
    const post = vi.fn((path: string, _opts?: unknown) =>
      path.endsWith('/preview')
        ? of({ rows_read: 10, rows_changed: 8, rows_unconvertible: 2, more_rows: false, examples: [{ id: 'r1', source: 'Sara Ali', values: { first_name: 'Sara' } }] })
        : of({ run_id: 'run-1', to_review: [{ kind: 'view', id: 'v1', label: 'All contacts', attribute: 'account_ref' }] }));
    TestBed.configureTestingModule({
      imports: [RefactorDialogComponent],
      providers: [
        ...pageProviders({}),
        { provide: SdkService, useValue: { post } },
        { provide: FieldChangeService, useValue: { runStatus: () => of({ status: 'completed', rows_scanned: 10, rows_total: 10 }) } },
      ],
    });
    const fixture = TestBed.createComponent(RefactorDialogComponent);
    fixture.componentRef.setInput('entityId', 'e1');
    fixture.componentRef.setInput('entity', 'contact');
    fixture.componentRef.setInput('name', 'Contact');
    fixture.componentRef.setInput('fields', FIELDS);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const choose = (id: string, value: string) => {
      const select = root.querySelector(`[data-testid="${id}"]`) as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };
    const run = () => { root.querySelector('form')!.dispatchEvent(new Event('submit')); fixture.detectChanges(); };
    const button = (id: string) => root.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
    return { fixture, root, post, choose, run, button };
  }

  it('tries a split before it can start', () => {
    const { fixture, root, post, choose, run, button } = setup();
    choose('rf-source', 'full_name');
    choose('rf-target', 'first_name');
    run();
    expect(post).not.toHaveBeenCalled();
    expect(button('rf-run').disabled).toBe(true);
    button('rf-preview').click();
    fixture.detectChanges();
    const body = { source: 'full_name', targets: [{ field: 'first_name', expression: 'word(full_name, 1)' }] };
    expect(post).toHaveBeenCalledWith('/api/v1/admin/entities/e1/refactor/preview', { body });
    expect(root.querySelector('[data-testid="rf-preview-result"]')?.textContent).toContain('8 2 10');
    expect(root.querySelector('[data-testid="rf-examples"] tbody')?.textContent).toContain('Sara AliSara');
    run();
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/entities/e1/refactor', { body });
  });

  it('moves repeating fields into a record type of their own', () => {
    const { fixture, post, choose, run, button } = setup();
    choose('rf-kind', 'extract_child');
    fixture.componentInstance.addSource('phone_1');
    fixture.componentInstance.childName.set('Contact phone');
    fixture.detectChanges();
    expect(button('rf-run').disabled).toBe(true);
    fixture.componentInstance.addSource('phone_2');
    fixture.detectChanges();
    run();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/entities/e1/refactor/extract-child', {
      body: { sources: ['phone_1', 'phone_2'], child_logicalname: 'contact_phone', child_name: 'Contact phone' },
    });
  });

  it('turns a lookup into a link with many on both sides, and lists what to change by hand', () => {
    const { root, post, choose, run } = setup();
    choose('rf-kind', 'to_many_to_many');
    choose('rf-lookup', 'account_ref');
    run();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/entities/e1/refactor/to-many-to-many', {
      body: { lookup: 'account_ref', name: 'contact_account', role_a: 'Contact', role_b: 'Account' },
    });
    expect(root.querySelector('[data-testid="rf-queued"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="rf-review"] li')?.textContent).toContain('All contacts');
  });
});
