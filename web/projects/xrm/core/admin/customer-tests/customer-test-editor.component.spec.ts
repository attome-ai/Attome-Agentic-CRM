import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DialogService } from '@attome/base/dialog';
import { apiErrorOf } from '@attome/base';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { testField, testLink } from '../../../testing/list';
import { CustomerTestEditorComponent } from './customer-test-editor.component';
import type { CustomerTest } from './customer-test.model';

const KEPT = {
  id: 't1', name: 'Discounts', description: null, blocking: true, live_safe: false, is_active: true, row_version: 4, created_at: '', updated_at: '',
  definition: {
    given: [{ entity: 'account', ref: 'Account 1', record: { name: 'Acme' } }],
    when: [{ op: 'update', entity: 'account', ref: 'Account 1', values: { parent: { $ref: 'Account 1' } } }],
    expect: [{ entity: 'account', ref: 'Account 1', attribute: 'name', equals: 'Acme' }],
  },
} as unknown as CustomerTest;

describe('CustomerTestEditorComponent (Z15-T15)', () => {
  let post: ReturnType<typeof vi.fn>;
  let patch: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    post = vi.fn((path: string, body: object | null) => of(path.endsWith('/run') ? { test_id: 't1', name: 'Discounts', run_id: 'r1', passed: false, failures: ['account Account 1.name is 1, expected 2'] } : { ...KEPT, ...body, id: 't9' }));
    patch = vi.fn((_: string, body: object) => of({ ...KEPT, ...body, row_version: 5 }));
    remove = vi.fn(() => of(undefined));
    const schema = { id: 'e1', name: 'Account', plural_name: 'Accounts', fields: [testField('name', 'text'), testField('amount', 'number'), testLink('parent', 'account')], relationships: [] };
    const get = vi.fn((path: string) => of(path.includes('/admin/entities') ? [{ id: 'e1', logicalname: 'account', name: 'Account', is_active: true }] : path.includes('schema') || path.includes('/entities/') ? schema : { items: [], total: 0 }));
    TestBed.configureTestingModule({
      imports: [CustomerTestEditorComponent],
      providers: [...pageProviders({ get, post, patch, delete: remove, getAllPages: get }), { provide: DialogService, useValue: { confirm: vi.fn(async () => true) } }],
    });
  });

  async function render(test: CustomerTest | null) {
    const fixture = TestBed.createComponent(CustomerTestEditorComponent);
    fixture.componentRef.setInput('test', test);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const write = async (selector: string, value: string, event = 'change') => { const box = root.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!; box.value = value; box.dispatchEvent(new Event(event)); await settle(); };
    const choose = async (at: number) => { (fixture.debugElement.queryAll(By.directive(TypePickerComponent))[at].componentInstance as TypePickerComponent).chosen.emit({ value: 'account', label: 'Account' }); await settle(); };
    return { fixture, root, press, write, choose };
  }

  it('builds a test by choosing: the records get names the later rows offer', async () => {
    const { root, press, write, choose } = await render(null);
    await write('[data-part="name"]', 'Names stay', 'input');
    await press('[data-add="start"]');
    await choose(0);
    await press('[data-add="value"]');
    await write('[data-row="start"] [data-part="field"]', 'name');
    await write('[data-row="start"] xrm-rule-value input', 'Acme');
    await press('[data-add="checks"]');
    expect([...root.querySelectorAll<HTMLOptionElement>('[data-row="checks"] [data-part="which"] option')].map(option => option.value)).toEqual(['', 'Account 1']);
    await write('[data-row="checks"] [data-part="which"]', 'Account 1');
    await write('[data-row="checks"] [data-part="field"]', 'amount');
    await write('[data-row="checks"] xrm-rule-value input', '12');
    await press('[data-testid="test-save"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/customer-tests', {
      name: 'Names stay', description: '', blocking: false, live_safe: false,
      definition: { given: [{ entity: 'account', ref: 'Account 1', record: { name: 'Acme' } }], when: [], expect: [{ entity: 'account', ref: 'Account 1', attribute: 'amount', equals: 12 }] },
    });
    expect(root.querySelector('[data-tone="good"]')?.textContent).toContain('customerTestsPage.saved');
  });

  it('says what is missing before it asks the server', async () => {
    const { root, write, press } = await render(null);
    await write('[data-part="name"]', 'Half', 'input');
    await press('[data-testid="test-save"]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('customerTestsPage.missing.checks');
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps the rows together when a record gets another name', async () => {
    const { write, press } = await render(KEPT);
    await write('[data-row="start"] [data-part="called"]', 'Head office');
    await press('[data-testid="test-save"]');
    const [, body, version] = patch.mock.calls[0] as [string, { definition: unknown }, number];
    expect(version).toBe(4);
    expect(body.definition).toEqual({
      given: [{ entity: 'account', ref: 'Head office', record: { name: 'Acme' } }],
      when: [{ op: 'update', entity: 'account', ref: 'Head office', values: { parent: { $ref: 'Head office' } } }],
      expect: [{ entity: 'account', ref: 'Head office', attribute: 'name', equals: 'Acme' }],
    });
  });

  it('saves and runs, and shows what was not as expected', async () => {
    const { root, press } = await render(KEPT);
    await press('[data-testid="test-save-run"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/customer-tests/t1/run', null);
    expect(root.querySelector('[data-testid="test-result"]')?.textContent).toContain('account Account 1.name is 1, expected 2');
  });

  it('writes the steps a person tries, one on each line', async () => {
    const { root, press, write } = await render(null);
    await write('[data-part="name"]', 'Try it', 'input');
    root.querySelector<HTMLInputElement>('input[value="person"]')!.click();
    await press('[data-testid="test-save"]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('customerTestsPage.missing.todo');
    await write('[data-part="todo"]', 'Open a lead\nConvert it', 'input');
    await press('[data-testid="test-save"]');
    expect(post.mock.calls[0][1]).toMatchObject({ definition: { checklist: ['Open a lead', 'Convert it'] } });
    // A person's test is not run from here.
    expect(root.querySelector('[data-testid="test-save-run"]')).toBeNull();
  });

  it('turns a test off, and deletes it only once confirmed', async () => {
    const { fixture, root, press } = await render(KEPT);
    const gone = vi.fn();
    fixture.componentInstance.gone.subscribe(gone);
    await press('[data-testid="test-turn"]');
    expect(patch).toHaveBeenCalledWith('/api/v1/admin/customer-tests/t1', { is_active: false }, 4);
    expect(root.textContent).toContain('customerTestsPage.isOff');
    await press('[data-testid="test-delete"]');
    expect(TestBed.inject(DialogService).confirm).toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith('/api/v1/admin/customer-tests/t1');
    expect(gone).toHaveBeenCalled();
  });

  it('says so when it could not be kept', async () => {
    patch.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    const { root, press } = await render(KEPT);
    await press('[data-testid="test-save"]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });
});
