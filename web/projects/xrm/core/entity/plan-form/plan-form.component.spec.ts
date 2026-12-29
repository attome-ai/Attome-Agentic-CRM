import { TestBed } from '@angular/core/testing';
import { EMPTY, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTOME_CONFIG, SdkService } from '@attome/base';
import type { EntitySchema } from '@attome/xrm';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { pageProviders } from '../../../testing/page-providers';
import { PlanFormComponent } from './plan-form.component';
import type { FormPlanShape } from './plan';
import { sdkFromApi } from '../../../testing/sdk-from-api';

/**
 * A12-T5: an entity switched to a metadata form opens on the shared base
 * form, laid out by the published form's plan.
 */
const field = (id: string, name: string) => ({
  id, entity_id: 'e1', name, display_name: name, field_type: 'text', options: null,
  sort_order: 0, is_required: false,
});

const schema = {
  id: 'e1', name: 'Deal', logical_name: 'deal',
  fields: [field('f1', 'name'), field('f2', 'amount'), field('f3', 'notes'), field('f4', 'industry')],
  relationships: [],
} as unknown as EntitySchema;

const PLAN: FormPlanShape = {
  id: 'form-1', name: 'deal', entity: 'deal',
  sections: [
    { label: 'xrmForm.tabs.details', columns: 2, fields: [{ attribute: 'name' }, { attribute: 'amount' }, { attribute: 'gone' }] },
    { label: 'Notes', fields: [{ attribute: 'notes' }] },
    { label: 'Enrichment', visible_when: 'any_filled', fields: [{ attribute: 'industry' }] },
    { label: 'Marketing', fields: [{ attribute: 'email_status' }] },
  ],
};

const INERT = [
  'bulkStatus', 'bulkUpdate', 'delete', 'exportRecords', 'exportStatus', 'hardDelete',
  'invalidateSchema', 'linkRelated', 'list', 'listRelated', 'listTransitions',
  'lookupSearch', 'restore', 'transition', 'unlinkRelated', 'update', 'create',
] as const;

describe('PlanFormComponent (A12-T5)', () => {
  let get: ReturnType<typeof vi.fn>;
  let post: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    get = vi.fn((path: string) => (path.endsWith('/plan') ? of(PLAN) : EMPTY));
    post = vi.fn().mockReturnValue(of({ changes: {}, rejection: null, rejection_translations: {}, events: [] }));
    const inert: Record<string, unknown> = {};
    for (const m of INERT) inert[m] = vi.fn().mockReturnValue(EMPTY);
    TestBed.configureTestingModule({
      imports: [PlanFormComponent],
      providers: [
        ...pageProviders({}),
        {
          provide: EntityService,
          useValue: {
            ...inert,
            getSchema: vi.fn().mockReturnValue(of(schema)),
            get: vi.fn().mockReturnValue(of({ id: 'd-1', data: { name: 'Deal', amount: 5 }, row_version: 1 })),
          },
        },
        { provide: SdkService, useValue: sdkFromApi({ get, post, put: vi.fn().mockReturnValue(EMPTY), patch: vi.fn().mockReturnValue(EMPTY), delete: vi.fn().mockReturnValue(EMPTY) }) },
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
        { provide: MenuService, useValue: { listName: (entity: string) => (entity === 'quote_line' ? 'Quote lines' : null) } },
        { provide: RecordNames, useValue: { type: (entity: string) => ({ name: `type ${entity}`, given_name: entity }) } },
      ],
    });
  });

  async function render(id: string | null, formId: string | null = 'form-1') {
    const fixture = TestBed.createComponent(PlanFormComponent);
    fixture.componentRef.setInput('name', 'deal');
    fixture.componentRef.setInput('id', id);
    fixture.componentRef.setInput('formId', formId);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, html: fixture.nativeElement as HTMLElement };
  }

  it('reads the plan of the form it is switched to', async () => {
    await render('d-1');
    expect(get).toHaveBeenCalledWith('/api/v1/model/forms/form-1/plan');
  });

  it('lays out every field of the schema when the entity has no form, asking for no plan', async () => {
    const { fixture, html } = await render('d-1', null);
    expect(get).not.toHaveBeenCalledWith(expect.stringContaining('/plan'));
    expect(html.querySelectorAll('attome-field-input').length).toBe(schema.fields.length);
    expect(fixture.componentInstance.activeTab()).toBe('plan-0');
  });

  it('lays the record out by the plan: sections in order, fields the schema has, no empty section', async () => {
    const { html } = await render('d-1');
    const titles = [...html.querySelectorAll('.xf-section-title')].map(t => t.textContent?.trim());
    expect(titles).toEqual(['xrmForm.tabs.details', 'Notes']);
    expect(html.querySelectorAll('attome-field-input').length).toBe(3);
    expect(html.querySelector('.xf-grid-2')).not.toBeNull();
  });

  // regression: a lead given up without its reason was refused, and nothing on the page asked for one.
  it('shows a section that waits for a value once the server refused what is in it', async () => {
    const { fixture, html } = await render('d-1');
    fixture.componentInstance.edit();
    fixture.componentInstance.serverFieldErrors.set(new Map([['industry', 'It needs a reason.']]));
    fixture.detectChanges();
    const section = [...html.querySelectorAll('.xf-section')].find(one => one.querySelector('.xf-section-title')?.textContent?.trim() === 'Enrichment');
    expect(section?.textContent).toContain('It needs a reason.');
  });

  // regression: a list placed on a form never showed on the record.
  it('draws the lists under a section by their names, and asks to save a new record first', async () => {
    const lists: FormPlanShape = { ...PLAN, sections: [
      { label: 'Lines', fields: [], related: [
        { entity: 'quote_line', via: 'quote_ref' }, { entity: 'task', via: 'deal_ref' }, { entity: 'task', via: 'parent_ref', label: 'Follow-up' },
      ] },
    ] };
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? of(lists) : EMPTY));
    const { html } = await render(null);
    const names = [...html.querySelectorAll('xrm-plan-related h3')].map(h => h.textContent?.trim());
    expect(names).toEqual(['Quote lines', 'type task', 'Follow-up']);
    expect(html.querySelector('xrm-plan-related p')?.textContent).toContain('xrmForm.saveBeforeList');
    expect(html.querySelector('xrm-related-grid')).toBeNull();
  });

  it('folds a section away until somebody opens it', async () => {
    const folded: FormPlanShape = { ...PLAN, tabs: undefined, sections: [
      { label: 'Main', fields: [{ attribute: 'name' }] }, { label: 'More', folded: true, fields: [{ attribute: 'amount' }] },
    ] };
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? of(folded) : EMPTY));
    const { html } = await render('d-1');
    const fold = html.querySelector<HTMLDetailsElement>('details.xf-section')!;
    expect([fold.open, fold.querySelector('summary')?.textContent?.trim(), fold.querySelectorAll('attome-field-input').length]).toEqual([false, 'More amount', 1]);
    expect(html.querySelectorAll('section.xf-section')).toHaveLength(1);
  });

  // regression: a quote opened without its lines, and a new one had to be saved before a line could be added.
  it('draws the lines of a document as a table of its own, also on a new one', async () => {
    const lines: FormPlanShape = { ...PLAN, sections: [
      { label: 'Lines', fields: [], related: [{ entity: 'quote_line', via: 'quote_ref', fields: ['quantity'], editable: true, totals: ['amount'] }] },
    ] };
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? of(lines) : EMPTY));
    const { fixture, html } = await render(null);
    await vi.waitFor(() => { fixture.detectChanges(); expect(html.querySelector('xrm-line-table')).not.toBeNull(); });
    // It goes by the name of its section.
    expect(html.querySelector('.xf-section-title')?.textContent?.trim()).toBe('Lines');
    expect(html.querySelector('xrm-plan-related h3')).toBeNull();
    expect(html.textContent).not.toContain('xrmForm.saveBeforeList');
  });

  describe('a record made of lines', () => {
    const quote: FormPlanShape = { ...PLAN, sections: [
      { label: 'Customer and terms', columns: 4, fields: [{ attribute: 'name' }, { attribute: 'amount' }] },
      { label: 'Lines', fields: [], related: [{ entity: 'quote_line', via: 'quote_ref', fields: ['quantity'] }] },
      { label: 'Answer', visible_when: 'any_filled', fields: [{ attribute: 'notes' }] },
      { label: 'More', folded: true, fields: [{ attribute: 'industry' }] },
    ] };
    const named = (html: HTMLElement, names: string) => [...html.querySelectorAll(names)].map(name => name.textContent?.trim());
    const [IN_TAB, BESIDE] = ['.xf-section-title', 'xrm-record-facts h2'];

    it('is read by them, with what is filled in on cards beside them, but for its name', async () => {
      get.mockImplementation((path: string) => (path.endsWith('/plan') ? of(quote) : EMPTY));
      const { html } = await render('d-1');
      expect(named(html, IN_TAB)).toEqual(['Lines']);
      expect(named(html, BESIDE)).toEqual(['Customer and terms']);
      expect(named(html, 'xrm-record-facts dt')).toEqual(['amount']);
    });

    it('has everything in its planned place while it is changed, and the same table', async () => {
      get.mockImplementation((path: string) => (path.endsWith('/plan') ? of(quote) : EMPTY));
      const { fixture, html } = await render('d-1');
      const lines = html.querySelector('xrm-plan-section');
      fixture.componentInstance.edit();
      fixture.detectChanges();
      expect(named(html, IN_TAB)).toEqual(['Customer and terms', 'Lines', 'More']);
      expect(named(html, BESIDE)).toEqual([]);
      expect(html.querySelectorAll('xrm-plan-section')[1]).toBe(lines);
    });
  });

  it('opens the details tab first and keeps the platform record tabs', async () => {
    const { fixture } = await render('d-1');
    const tabs = fixture.componentInstance.tabs().map(t => t.id);
    expect(tabs[0]).toBe('plan-0');
    expect(tabs.length).toBeGreaterThan(1);
    expect(fixture.componentInstance.activeTab()).toBe('plan-0');
  });

  it('runs the load hook once the record is loaded', async () => {
    await render('d-1');
    expect(post).toHaveBeenCalledWith('/api/v1/deal/form-hooks', expect.objectContaining({ event: 'load', record_id: 'd-1' }));
  });
});
