import { TestBed } from '@angular/core/testing';
import { EMPTY, Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTOME_CONFIG, SdkService, apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import type { EntitySchema } from '@attome/xrm';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity';
import { RuntimeFormAnswers } from '@attome/xrm/core/entity/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { pageProviders } from '../../../testing/page-providers';
import { PlanFormComponent } from './plan-form.component';
import { CHANGE_DEBOUNCE_MS } from './plan';
import type { FormHookAnswer, FormPlanShape } from './plan';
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
  let inert: Record<string, ReturnType<typeof vi.fn>>;
  /** Whether the form a record type was said to have is looked for again when it is not there. */
  const gone = vi.fn((_entity: string, _form: string) => false);

  beforeEach(() => {
    get = vi.fn((path: string) => (path.endsWith('/plan') ? of(PLAN) : EMPTY));
    post = vi.fn().mockReturnValue(of({ changes: {}, rejection: null, rejection_translations: {}, events: [] }));
    gone.mockClear();
    inert = {};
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
        { provide: RuntimeFormAnswers, useValue: { gone } },
        { provide: DialogService, useValue: { confirm: () => Promise.resolve(true) } },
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

  // regression: the record showed without a field until its plan was there, and then went to the first tab from
  // whichever one somebody had opened meanwhile.
  it('shows nothing of the record before its plan is there', async () => {
    const plan = new Subject<FormPlanShape>();
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? plan : EMPTY));
    const { fixture, html } = await render('d-1');
    expect(html.querySelector('[data-testid="message-loading"]')).not.toBeNull();
    expect(html.querySelector('[role="tab"], h1')).toBeNull();
    plan.next(PLAN);
    fixture.detectChanges();
    expect(html.querySelector('[data-testid="message-loading"]')).toBeNull();
    expect(html.querySelectorAll('attome-field-input')).toHaveLength(3);
    expect(fixture.componentInstance.activeTab()).toBe('plan-0');
  });

  // regression: the record showed without a field, and nothing said why.
  it('says that its plan could not be read, and tries again', async () => {
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? throwError(() => apiErrorOf(500, null, null)) : EMPTY));
    const { fixture, html } = await render('d-1');
    expect(html.querySelector('[data-testid="message-error"]')?.textContent).toContain('words for the error');
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? of(PLAN) : EMPTY));
    html.querySelector<HTMLButtonElement>('[data-testid="try-again"]')!.click();
    fixture.detectChanges();
    expect(html.querySelectorAll('attome-field-input')).toHaveLength(3);
  });

  it('waits to be opened with another form when its own is not there any more, or shows every field', async () => {
    get.mockImplementation((path: string) => (path.endsWith('/plan') ? throwError(() => apiErrorOf(404, null, null)) : EMPTY));
    gone.mockReturnValueOnce(true);
    const first = await render('d-1');
    expect(gone).toHaveBeenCalledExactlyOnceWith('deal', 'form-1');
    expect(first.html.querySelector('[data-testid="message-loading"]')).not.toBeNull();
    const second = await render('d-1');
    expect(second.html.querySelectorAll('attome-field-input')).toHaveLength(schema.fields.length);
    expect(second.fixture.componentInstance.activeTab()).toBe('plan-0');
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

  describe('with extensions on its type', () => {
    interface Question { event: string; values: Record<string, unknown> }
    const said = (changes: Record<string, unknown> = {}, rejection: string | null = null): FormHookAnswer =>
      ({ changes, rejection, rejection_translations: rejection ? { ar: 'لا' } : {}, events: ['load', 'change', 'before_save'] });
    /** The questions that were asked, and the answers they wait for. */
    let asked: Question[];
    let answers: Subject<FormHookAnswer>[];

    beforeEach(() => {
      vi.useFakeTimers();
      [asked, answers] = [[], []];
      post.mockImplementation((path: string, question: Question): Observable<FormHookAnswer> => {
        if (!path.endsWith('/form-hooks')) return EMPTY;
        asked.push(question);
        answers.push(new Subject());
        return answers.at(-1)!;
      });
      inert['update'].mockImplementation((_entity: string, _id: string, values: object) =>
        of({ id: 'd-1', data: { name: 'Deal', amount: 5, ...values }, row_version: 2 }));
    });
    afterEach(() => vi.useRealTimers());

    /** The page of a record, or of a new one, once what its extensions say of it at first is there. */
    function open(id: string | null, first = said()) {
      const fixture = TestBed.createComponent(PlanFormComponent);
      for (const [name, value] of Object.entries({ name: 'deal', id, formId: 'form-1' })) fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
      const page = fixture.componentInstance;
      const html = fixture.nativeElement as HTMLElement;
      const answer = async (what: FormHookAnswer) => {
        answers.at(-1)!.next(what);
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
      };
      answers[0].next(first);
      fixture.detectChanges();
      return {
        fixture, page, html, answer, value: (field: string) => page.form().get(field)!.value as unknown,
        type: (field: string, value: unknown) => { page.form().get(field)!.markAsDirty(); page.form().get(field)!.setValue(value); },
        rests: (ms = CHANGE_DEBOUNCE_MS) => vi.advanceTimersByTimeAsync(ms),
        message: () => html.querySelector('[data-testid="form-hook-message"]')?.textContent?.trim() ?? null,
        stored: () => inert['update'].mock.calls.map(call => call[2] as unknown),
      };
    }

    it('starts a new record with what they set, which is nothing to lose yet', () => {
      const { page, value } = open(null, said({ industry: 'Trade' }));
      expect([value('industry'), page.dirty(), page.hasUnsavedChanges()]).toEqual(['Trade', false, false]);
    });

    // regression: a record that an extension had something to say of opened as if somebody was changing it, and
    // whoever had only read it was asked about unsaved changes.
    it('leaves a record as it is stored while it is read, and fills in once somebody edits it', async () => {
      const { page, value, message } = open('d-1', said({ industry: 'Trade' }, 'Ask first.'));
      expect([value('industry'), page.reading(), message()]).toEqual([null, true, 'Ask first.']);
      page.edit();
      expect([value('industry'), page.canSave()]).toEqual(['Trade', true]);
      await page.stopEditing();
      expect([value('industry'), page.reading(), page.hookMessage()]).toEqual([null, true, 'Ask first.']);
    });

    it('is not changed by an answer that says what stands there already', async () => {
      const { page, type, rests, answer } = open('d-1', said({ name: 'Deal' }));
      page.edit();
      expect(page.dirty()).toBe(false);
      type('amount', 6);
      await rests();
      await answer(said({ name: 'Deal', amount: 6 }));
      expect(page.form().get('name')!.dirty).toBe(false);
    });

    // regression: the answer to an earlier question came last and stayed, and a field typed in meanwhile was written over.
    it('listens to the answer to its last question, and never writes over what was typed since', async () => {
      const { page, type, rests, answer, value, message } = open('d-1');
      page.edit();
      type('amount', 10);
      await rests();
      type('amount', 20);
      await rests();
      expect(asked.map(({ event, values }) => [event, values['amount']])).toEqual([['load', 5], ['change', 10], ['change', 20]]);
      type('notes', 'typed');
      await answer(said({ notes: 'filled in', industry: 'Trade' }, 'Too much.'));
      answers[1].next(said({ industry: 'Old' }));
      expect([value('notes'), value('industry'), message()]).toEqual(['typed', 'Trade', 'Too much.']);
    });

    it('asks them about what somebody changes, not about what comes back from a save', async () => {
      const { page, type, rests, answer } = open('d-1');
      page.edit();
      type('amount', 6);
      page.save();
      await answer(said());
      expect(page.reading()).toBe(true);
      await rests(2 * CHANGE_DEBOUNCE_MS);
      expect(asked.map(({ event }) => event)).toEqual(['load', 'before_save']);
    });

    // regression: a second press on Save while they were asked stored a new record twice.
    it('asks them once before it saves, as a part of the save, and stores what they filled in', async () => {
      const { page, type, answer, stored } = open('d-1');
      page.edit();
      type('amount', 6);
      page.save();
      expect([page.saving(), page.canSave()]).toEqual([true, false]);
      page.save();
      expect(asked.map(({ event }) => event)).toEqual(['load', 'before_save']);
      type('notes', 'a word more');
      await answer(said({ industry: 'Trade' }));
      expect(stored()).toEqual([{ amount: 6, notes: 'a word more', industry: 'Trade' }]);
      expect([page.saving(), page.reading()]).toEqual([false, true]);
    });

    it('stores nothing when they refuse, and says why over every tab', async () => {
      const { page, html, type, answer, stored, message } = open('d-1');
      page.edit();
      type('amount', 6);
      const waiting = page.saveFirst();
      await answer(said({}, 'Not this month.'));
      expect(await waiting).toBeNull();
      expect([stored(), page.saving(), page.dirty(), message()]).toEqual([[], false, true, 'Not this month.']);
      expect(html.querySelector('.xf-tab-panel [data-testid="form-hook-message"]')).toBeNull();
    });

    // regression: whoever left the page while they were asked had it saved all the same.
    it('is not saved any more once somebody has left it', async () => {
      const { fixture, page, type, stored } = open('d-1');
      page.edit();
      type('amount', 6);
      page.save();
      fixture.destroy();
      answers.at(-1)!.next(said());
      await vi.advanceTimersByTimeAsync(2 * CHANGE_DEBOUNCE_MS);
      expect([stored(), asked.length]).toEqual([[], 2]);
    });

    it('is saved when they cannot be asked: the server runs them with the save', async () => {
      const { page, type, stored } = open('d-1');
      page.edit();
      type('amount', 6);
      page.save();
      answers.at(-1)!.error(apiErrorOf(503, null, null));
      await vi.advanceTimersByTimeAsync(0);
      expect(stored()).toEqual([{ amount: 6 }]);
    });
  });
});
