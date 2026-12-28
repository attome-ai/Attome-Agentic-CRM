import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { DerivedEntitiesComponent, type DerivedEntityDef } from './derived-entities.component';

const ITEMS: DerivedEntityDef[] = [
  { name: 'big_open_deal', anchor: 'deal', condition: 'amount > 100000', mode: 'stored' },
  { name: 'vip_account', anchor: 'account', condition: 'tier == "vip"', mode: 'live' },
];
const FLOWS = [
  { logicalname: 'welcome_mail', name: 'Welcome mail', is_active: true, published_version: 2 },
  { logicalname: 'draft_flow', name: 'Draft', is_active: true, published_version: null },
];

describe('DerivedEntitiesComponent (A26-T5)', () => {
  async function render() {
    const getAllPages = vi.fn((path: string) => of<unknown[]>(path.startsWith('/api/v1/workflow') ? FLOWS : ITEMS));
    const get = vi.fn((path: string) => of<unknown>(path.includes('/admin/entities') ? [{ id: 'e1', logicalname: 'deal', name: 'Deal', is_active: true }] : { items: [], total: 0, fields: [] }));
    const post = vi.fn((path: string, _: unknown) => of<unknown>(
      path.endsWith('/preview') ? { matching: 42, entering: 5, leaving: 2, sample: [{ id: 'd1', name: 'Tower deal' }] }
        : path.endsWith('/mass') ? { operation: { id: 'op1', status: 'queued', rows_total: 42, rows_done: 0 } }
          : path.endsWith('/start-flow') ? { started: 7 } : { entered: 3, left: 1 }));
    const put = vi.fn((_: string, _body: unknown) => of(ITEMS[0]));
    const remove = vi.fn(() => of(undefined));
    TestBed.configureTestingModule({
      imports: [DerivedEntitiesComponent],
      providers: [...pageProviders({ get, getAllPages, post, put, delete: remove }), { provide: DialogService, useValue: { confirm: vi.fn(async () => true) } }],
    });
    const fixture = TestBed.createComponent(DerivedEntitiesComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const part = <T>(type: new (...args: never[]) => T): T => fixture.debugElement.query(By.directive(type)).componentInstance as T;
    return { root, press, settle, part, getAllPages, post, put, remove };
  }

  it('lists them by what they are records of, and lets only a stored one continue', async () => {
    const { root, getAllPages } = await render();
    expect(getAllPages).toHaveBeenCalledWith('/api/v1/admin/derived-entities');
    expect([...root.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].slice(0, 3).map(cell => cell.textContent?.trim())))
      .toEqual([['big_open_deal', 'deal', 'amount > 100000'], ['vip_account', 'account', 'tier == "vip"']]);
    expect([...root.querySelectorAll('[data-resume]')].map(button => button.getAttribute('data-resume'))).toEqual(['big_open_deal']);
  });

  it('makes a new one, whose name may be written in words', async () => {
    const { root, press, part, settle, put, post } = await render();
    await press('[data-testid="new-derived"]');
    const name = root.querySelector<HTMLInputElement>('[data-part="name"]')!;
    name.value = 'Big open deals';
    name.dispatchEvent(new Event('change'));
    part(TypePickerComponent).value.set('deal');
    await settle();
    part(ExpressionEditorComponent).value.set('amount > 5');
    await settle();
    await press('[data-testid="derived-try"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/derived-entities/preview', { name: 'big_open_deals', anchor: 'deal', condition: 'amount > 5' });
    expect(root.querySelector('[data-testid="derived-preview"]')?.textContent).toContain('Tower deal');
    // Another condition selects something else.
    part(ExpressionEditorComponent).value.set('amount > 6');
    await settle();
    expect(root.querySelector('[data-testid="derived-preview"]')).toBeNull();
    await press('[data-testid="derived-save"]');
    expect(put).toHaveBeenCalledWith('/api/v1/admin/derived-entities/big_open_deals', { anchor: 'deal', condition: 'amount > 6', mode: 'live' });
    expect(root.querySelector('[role="status"]')?.textContent).toContain('derivedEntitiesPage.saved big_open_deals');
  });

  // regression: Enter in the name saved the name from before.
  it('saves with Enter what was just written as the name', async () => {
    const { root, press, part, settle, put } = await render();
    await press('[data-testid="new-derived"]');
    part(TypePickerComponent).value.set('deal');
    await settle();
    part(ExpressionEditorComponent).value.set('amount > 5');
    await settle();
    const name = root.querySelector<HTMLInputElement>('[data-part="name"]')!;
    name.value = 'Big open deals';
    name.dispatchEvent(new Event('change'));
    name.form!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(put).toHaveBeenCalledWith('/api/v1/admin/derived-entities/big_open_deals', expect.anything());
  });

  it('gives all its records to a team that is chosen by name', async () => {
    const { press, part, settle, post, root } = await render();
    await press('[data-act="big_open_deal"]');
    part(RecordPickerComponent).chosen.emit({ value: 't1', label: 'Key accounts' });
    await settle();
    await press('[data-testid="derived-go"]');
    expect(post).toHaveBeenCalledWith('/api/v1/derived-entities/big_open_deal/mass', { kind: 'reassign', payload: { team_name: 'Key accounts' }, reason: 'big_open_deal members' });
    expect(root.querySelector('[role="status"]')?.textContent).toContain('derivedEntitiesPage.started 42 42');
  });

  it('starts a published flow for each of its records', async () => {
    const { root, press, post } = await render();
    await press('[data-act="big_open_deal"]');
    await press('input[value="flow"]');
    await press('[data-testid="derived-flow"] input, input[data-testid="derived-flow"]');
    expect([...root.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value'))).toEqual(['welcome_mail']);
    await press('[role="option"][data-value="welcome_mail"]');
    await press('[data-testid="derived-go"]');
    expect(post).toHaveBeenCalledWith('/api/v1/admin/derived-entities/big_open_deal/start-flow', { definition: 'welcome_mail' });
  });

  it('continues a paused one, and deletes one only once confirmed', async () => {
    const { root, press, post, remove } = await render();
    await press('[data-resume="big_open_deal"]');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('derivedEntitiesPage.resumed big_open_deal 3 1');
    await press('[data-delete="vip_account"]');
    expect(remove).toHaveBeenCalledWith('/api/v1/admin/derived-entities/vip_account');
    post.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    await press('[data-resume="big_open_deal"]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });
});
