import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../../testing/page-providers';
import { EntityEditorComponent } from './entity-editor.component';

const field = (id: string, field_type: string, more: Record<string, unknown> = {}) => ({
  id, logicalname: id, name: `${id[0].toUpperCase()}${id.slice(1)}`, field_type, is_required: false, is_active: true, owner_layer: 'product', options: null, ...more,
});
const CONTACT = {
  id: 'e1', logicalname: 'contact', name: 'Contact', owner_layer: 'product', is_active: true,
  attributes: [
    field('title', 'text', { is_required: true, max_length: 200 }),
    field('account', 'lookup', { lookup_entity_name: 'account' }),
    field('rating', 'choice', { options: { choices: ['hot', 'cold'] } }),
    field('score', 'formula', { options: { expression: 'visits * 2' } }),
  ],
};
const LINK = { id: 'r1', name: 'contact_event', entity_a: 'contact', entity_b: 'event', role_a: 'Guests', role_b: 'Events', cascade: 'orphan', owner_layer: 'project' };
const LABEL = { id: 'l1', object_kind: 'attribute', object_ref: 'contact.title', locale: 'ar', display_name: 'العنوان', description: null, row_version: 1 };

async function setUp(over: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    '/api/v1/admin/entities/e1': CONTACT,
    '/api/v1/admin/relationships': [LINK],
    '/api/v1/admin/entities/e1/labels': [LABEL],
    '/api/v1/admin/lineage/impact': { affected: [], breaking: [], hidden: 0 },
    ...over,
  };
  const api = {
    get: vi.fn((path: string) => {
      const answer = answers[path];
      if (answer instanceof Error) return throwError(() => answer);
      return of(answer ?? { items: [], total: 0, page: 1, page_size: 25 });
    }),
    post: vi.fn((_path: string, body: object) => of({ id: 'new', owner_layer: 'project', ...body })),
    delete: vi.fn(() => of(undefined)),
    getAllPages: vi.fn((path: string) => of(answers[path] ?? [])),
  };
  const confirm = vi.fn(async () => true);
  TestBed.configureTestingModule({
    imports: [EntityEditorComponent],
    providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }],
  });
  const fixture = TestBed.createComponent(EntityEditorComponent);
  fixture.componentRef.setInput('id', 'e1');
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  const settle = async (): Promise<void> => { for (let turn = 0; turn < 3; turn++) { fixture.detectChanges(); await fixture.whenStable(); } };
  await settle();
  const root = fixture.nativeElement as HTMLElement;
  const row = (table: string, n: number) => root.querySelectorAll(`[data-testid="${table}"] tbody tr`)[n]?.textContent?.replace(/\s+/g, ' ') ?? '';
  const press = async (selector: string): Promise<void> => { (root.querySelector(selector) as HTMLElement).click(); await settle(); };
  return { fixture, root, api, confirm, row, press, settle };
}

describe('EntityEditorComponent', () => {
  it('lists the fields with what each one holds', async () => {
    const { root, row } = await setUp();
    expect(root.querySelector('h1')?.textContent).toContain('contact');
    expect(row('fields', 0)).toContain('recordType.fields.upTo 200');
    expect(row('fields', 1)).toContain('fieldTypes.lookupaccount');
    expect(row('fields', 2)).toContain('recordType.fields.choiceCount');
    expect(root.querySelector('[data-testid="formula-expression"]')?.textContent).toBe('visits * 2');
  });

  it('opens the dialog of a change for one field, and reads the fields again only after a change', async () => {
    const { fixture, root, api, press } = await setUp();
    const reads = () => api.get.mock.calls.filter(([path]) => path === '/api/v1/admin/entities/e1').length;
    expect(root.querySelectorAll('[data-testid="field-choices"]').length).toBe(1);
    await press('[data-testid="field-rename"]');
    expect(fixture.componentInstance.change()).toMatchObject({ field: { id: 'title' }, mode: 'rename' });
    fixture.componentInstance.closed(false);
    expect(fixture.componentInstance.change()).toBeNull();
    expect(reads()).toBe(1);
    fixture.componentInstance.closed(true);
    expect(reads()).toBe(2);
  });

  it('adds and deletes a link to another record type', async () => {
    const { fixture, root, api, confirm, row, press } = await setUp({}, { tab: 'links' });
    expect(row('links', 0)).toContain('Events');
    expect(row('links', 0)).toContain('recordType.links.rules.orphan');
    await press('[data-testid="link-add"]');
    const panel = fixture.debugElement.query(node => node.name === 'xrm-links-panel').componentInstance;
    panel.other.set('campaign');
    panel.headingHere.set('Campaigns');
    panel.headingThere.set('Members');
    fixture.detectChanges();
    root.querySelector('#link-form')!.dispatchEvent(new Event('submit'));
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/relationships', {
      name: 'contact_campaign', entity_a: 'contact', entity_b: 'campaign', role_a: 'Members', role_b: 'Campaigns', cascade: 'orphan',
    });
    await panel.remove(LINK);
    expect(confirm).toHaveBeenCalled();
    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/relationships/r1');
  });

  it('shows and adds names in other languages', async () => {
    const { fixture, root, api, row, press } = await setUp({}, { tab: 'names' });
    expect(row('names', 0)).toContain('Title');
    expect(row('names', 0)).toContain('Arabic');
    await press('[data-testid="name-add"]');
    const panel = fixture.debugElement.query(node => node.name === 'xrm-names-panel').componentInstance;
    panel.shown.set('جهة اتصال');
    fixture.detectChanges();
    root.querySelector('#name-form')!.dispatchEvent(new Event('submit'));
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/entities/e1/labels', {
      object_kind: 'entity', locale: 'ar', display_name: 'جهة اتصال', description: null,
    });
  });

  it('says so when the record type cannot be read', async () => {
    const { root } = await setUp({ '/api/v1/admin/entities/e1': new Error('no') });
    expect(root.querySelector('[data-testid="message-error"]')?.textContent).toContain('words for the error');
  });
});
