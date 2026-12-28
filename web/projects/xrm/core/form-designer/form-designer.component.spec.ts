import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { AdminService, SettingsService } from '@attome/xrm/core/admin/data';
import { ModelService } from '@attome/xrm/model';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { FormDesignerComponent } from './form-designer.component';
import { FIELD_BUDGET, checkForm, fits, fromDesign, placedFields, toDesign } from './form-doc';
import type { FormDoc, FormFacts } from './form-doc';
import { opensRecords } from './form-use.service';

const TABBED: FormDoc = {
  entity: 'e1', form_kind: 'main',
  tabs: [
    {
      label: 'General', label_ar: 'عام', lazy: false, sections: [{
        label: 'Main', columns: 2, fields: ['a1', 'a2'],
        related: [{ entity: 'e2', via: 'l1', label: 'Cases', label_ar: 'الحالات' }, { entity: 'e2' }, { entity: 'e3', via: 'l3', fields: ['b1'], editable: true, totals: ['a2'] }],
        components: [{ type: 'map' }],
      }],
    },
    { label: 'More', sections: [{ label: 'Notes', visible_when: 'any_filled', folded: true, fields: ['a3'] }] },
  ],
  targeting: { stages: ['qualify'] },
};

const FACTS: FormFacts = {
  fields: new Map([['a1', { name: 'Name', required: true }], ['a2', { name: 'Email', required: false }]]),
  links: new Set(['l1', 'e2']),
  filled: true,
};

describe('a form and its parts (A12-T3)', () => {
  // regression: when a section shows and whether a tab loads late were lost on the first save.
  it('comes back whole', () => {
    const design = toDesign(TABBED);
    expect(design.root.children?.map(n => n.type)).toEqual(['tab', 'tab']);
    expect(fromDesign(design, TABBED)).toEqual(TABBED);
    const flat: FormDoc = { entity: 'e1', sections: [{ label: 'Main', fields: ['a1'] }] };
    expect(fromDesign(toDesign(flat), flat)).toEqual(flat);
    expect([...placedFields(design)]).toEqual(['a1', 'a2', 'a3']);
  });

  it('keeps the translated name of a pack\'s form until somebody writes another', () => {
    const doc: FormDoc = { entity: 'e1', sections: [{ label: 'xrmForm.tabs.details', fields: [] }] };
    const design = toDesign(doc, () => 'Details');
    const section = design.root.children?.[0];
    expect(section?.props?.['label']).toBe('Details');
    expect(fromDesign(design, doc).sections?.[0].label).toBe('xrmForm.tabs.details');
    if (section?.props) section.props['label'] = 'Basics';
    expect(fromDesign(design, doc).sections?.[0].label).toBe('Basics');
  });

  it('knows what goes where', () => {
    const flat = { type: 'form', children: [{ type: 'section' }] };
    const tabbed = { type: 'form', children: [{ type: 'tab' }] };
    expect(fits({ type: 'section' }, flat)).toBe(true);
    expect(fits({ type: 'tab' }, flat)).toBe(false);
    expect(fits({ type: 'section' }, tabbed)).toBe(false);
    expect(fits({ type: 'section' }, { type: 'tab', children: [] })).toBe(true);
    expect(fits({ type: 'related' }, { type: 'section', children: [] })).toBe(true);
    expect(fits({ type: 'field' }, { type: 'tab', children: [] })).toBe(false);
  });

  it('says what is left to fix, and where', () => {
    const doc: FormDoc = { entity: 'e1', sections: [{ label: ' ', fields: ['a2', 'a2', 'zz'], related: [{ entity: 'e9', via: 'l9' }] }, { label: 'Empty' }] };
    expect(checkForm(toDesign(doc), FACTS).map(c => [c.level, c.key, c.path])).toEqual([
      ['error', 'sectionName', '/root/children/0'],
      ['error', 'fieldTwice', '/root/children/0/children/1'],
      ['error', 'fieldGone', '/root/children/0/children/2'],
      ['error', 'listGone', '/root/children/0/children/3'],
      ['warning', 'emptySection', '/root/children/1'],
      ['warning', 'missing', null],
    ]);
    const ids = Array.from({ length: FIELD_BUDGET + 1 }, (_, i) => `f${i}`);
    const fields = new Map(ids.map(id => [id, { name: id, required: false }] as const));
    expect(checkForm(toDesign({ entity: 'e1', sections: [{ label: 'All', fields: ids }] }), { ...FACTS, fields }).map(c => c.key)).toEqual(['manyFields']);
  });
});

describe('which form records open with', () => {
  const form = { id: 'f1', name: 'contact', entity: 'contact', published: true };
  it('is the chosen one, else the one named after its record type', () => {
    expect(opensRecords(form, {}, false)).toBe(true);
    expect(opensRecords({ ...form, published: false }, {}, false)).toBe(false);
    expect(opensRecords({ ...form, name: 'Short' }, {}, false)).toBe(false);
    // The web app's own form stays until this one is chosen.
    expect(opensRecords(form, {}, true)).toBe(false);
    expect(opensRecords(form, { contact: 'f1' }, true)).toBe(true);
    expect(opensRecords(form, { contact: 'f2' }, false)).toBe(false);
  });
});

describe('FormDesignerComponent (A12-T3)', () => {
  let model: Record<string, ReturnType<typeof vi.fn>>;
  let put: ReturnType<typeof vi.fn>;
  let chosen: Record<string, string>;

  const stored = (over: Record<string, unknown> = {}) => ({
    id: 'f1', kind: 'form', name: 'Short form', version_no: 1, kind_schema_version: 1, state: 'published', content_hash: 'h1',
    doc: { entity: 'e1', sections: [{ label: 'Main', label_ar: 'الرئيسي', fields: ['a1'] }] }, ...over,
  });

  beforeEach(() => {
    chosen = {};
    model = {
      object: vi.fn(() => of(stored())),
      saveDraft: vi.fn(() => of({ id: 'f1', version_no: 2, content_hash: 'h2', issues: [] })),
      publish: vi.fn(() => of({ id: 'f1', version_no: 2 })),
    };
    put = vi.fn(() => of({}));
    const entity = {
      id: 'e1', logicalname: 'contact', name: 'Contact', attributes: [
        { id: 'a1', logicalname: 'full_name', name: 'Full name', field_type: 'text', is_required: true, is_active: true },
        { id: 'a2', logicalname: 'email', name: 'Email', field_type: 'text', is_required: false, is_active: true },
        { id: 'a3', logicalname: 'old', name: 'Old', field_type: 'text', is_required: false, is_active: false },
      ],
      referenced_by: [{ entity_id: 'e2', entity: 'case', entity_name: 'Case', attribute_id: 'l1', attribute: 'contact_ref', attribute_name: 'Contact' }],
    };
    const schema = (path: string, query?: Record<string, string>) => of(path.startsWith('/api/v1/schema/')
      ? { fields: [{ id: 'a2', name: 'email', display_name: query?.['locale'] === 'ar' ? 'البريد' : 'Email address', field_type: 'text' }] }
      : {});
    TestBed.configureTestingModule({
      imports: [FormDesignerComponent],
      providers: [
        ...pageProviders({ get: schema }),
        { provide: ModelService, useValue: model },
        { provide: AdminService, useValue: { getEntity: () => of(entity) } },
        { provide: SettingsService, useValue: { listAdminSettings: () => of({ items: [{ key: 'forms.runtime_entities', value: chosen }] }), putAdminSetting: put } },
      ],
    });
  });

  function render(inputs: Record<string, unknown> = { id: 'f1' }) {
    const fixture = TestBed.createComponent(FormDesignerComponent);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    const draw = () => { fixture.detectChanges(); TestBed.flushEffects(); fixture.detectChanges(); };
    draw();
    const root: HTMLElement = fixture.nativeElement;
    const press = (selector: string) => {
      const button = root.querySelector<HTMLElement>(selector);
      if (!button) throw new Error(`no ${selector}`);
      button.click();
      draw();
    };
    return { page: fixture.componentInstance, root, draw, press, doc: () => fromDesign(fixture.componentInstance.current() ?? { root: { type: 'form' } }, { entity: 'e1' }) };
  }

  it('draws the form, and puts one of the other fields on it', () => {
    const { root, press, doc } = render();
    expect(root.querySelector('.xf-section-title')?.textContent).toBe('Main');
    // Not the one that is on the form, nor one that is switched off.
    expect(Array.from(root.querySelectorAll('[data-add]')).map(b => b.getAttribute('data-add'))).toEqual(['email']);
    press('[data-add="email"]');
    expect(doc().sections?.[0].fields).toEqual(['a1', 'a2']);
    expect(root.querySelector('xrm-canvas')?.textContent).toContain('Email address');
    expect(root.querySelector('xrm-tool-list')?.textContent).toContain('formDesigner.allPlaced');
  });

  it('is drawn in Arabic with the Arabic names', () => {
    const { page, root, draw } = render();
    page.current.set(toDesign({ entity: 'e1', sections: [] }));
    root.querySelector<HTMLButtonElement>('[lang="ar"]')?.click();
    draw();
    expect(root.querySelector('.xf-section-title')?.textContent).toBe('الرئيسي');
    expect(root.querySelector('[dir="rtl"] xrm-canvas')).not.toBeNull();
  });

  it('makes what is on the form the first of two tabs, and saves against the form\'s version', () => {
    const { root, press, doc } = render();
    press('#fd-tab-layout');
    press('[data-add="tab"]');
    expect(doc().tabs?.map(t => [t.label, t.sections.length])).toEqual([['xrmForm.tabs.details', 1], ['formDesigner.newTab', 1]]);
    expect(root.querySelector('[role="tab"][aria-selected="true"]:not([id])')?.textContent).toBe('formDesigner.newTab');
    press('[data-testid="designer-save"]');
    expect(model['saveDraft']).toHaveBeenCalledWith('form', 'f1', 'h1', null, [
      { op: 'set', path: '/tabs', value: [
        { label: 'xrmForm.tabs.details', sections: [{ label: 'Main', label_ar: 'الرئيسي', fields: ['a1'] }] },
        { label: 'formDesigner.newTab', sections: [{ label: 'formDesigner.newSection', columns: 2, fields: [] }] },
      ] },
      { op: 'remove', path: '/sections' },
    ]);
    expect(root.querySelector<HTMLButtonElement>('[data-testid="designer-save"]')?.disabled).toBe(true);
  });

  it('adds a list of the records that link here', () => {
    const { root, press, doc } = render();
    press('#fd-tab-lists');
    press('[data-add="case.contact_ref"]');
    expect(doc().sections?.[0].related).toEqual([{ entity: 'e2', via: 'l1' }]);
    // Called what its record type is called until it is given a name.
    expect(root.querySelector('.fd-list h3')?.textContent).toBe('case');
  });

  it('starts the first form of a record type as the one its records open with', () => {
    model['object'].mockReturnValue(throwError(() => ({ status: 404 })));
    const { root, press } = render({ id: 'new', entity: 'e1' });
    expect(root.querySelector('[data-testid="form-name"]')).toBeNull();
    expect(root.querySelector('[data-testid="form-use"]')?.textContent).toContain('formDesigner.useSoon');
    press('[data-add="full_name"]');
    press('[data-testid="designer-publish"]');
    const [kind, id, hash, name, commands] = model['saveDraft'].mock.calls[0];
    expect([kind, hash, name]).toEqual(['form', '', 'contact']);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(commands).toEqual([
      { op: 'set', path: '/entity', value: 'e1' },
      { op: 'set', path: '/form_kind', value: 'main' },
      { op: 'set', path: '/sections', value: [{ label: 'xrmForm.tabs.details', columns: 2, fields: ['a1'] }] },
    ]);
    expect(model['publish']).toHaveBeenCalledWith('form', id);
    // The new field is chosen; a click beside it shows the form's own settings.
    press('[data-path="/root"]');
    expect(root.querySelector('[data-testid="form-use"]')?.textContent).toContain('formDesigner.useThis');
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('can be made the form people see, and taken back', () => {
    const { root, press } = render();
    expect(root.querySelector('[data-testid="form-use"]')?.textContent).toContain('formDesigner.useOther');
    press('[data-testid="form-use-this"]');
    expect(put).toHaveBeenCalledWith('forms.runtime_entities', 'deployment', { contact: 'f1' });
    chosen = { contact: 'f1' };
    press('[data-testid="form-stop-using"]');
    expect(put).toHaveBeenLastCalledWith('forms.runtime_entities', 'deployment', {});
  });

  it('gives the form another name', () => {
    const { root, draw, press } = render();
    const box = root.querySelector<HTMLInputElement>('[data-testid="form-name"]');
    if (box) { box.value = 'Long form'; box.dispatchEvent(new Event('input')); }
    draw();
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    model['saveDraft'].mockReturnValue(throwError(() => ({ status: 409, kind: 'conflict', code: 'conflict' })));
    press('[data-testid="designer-save"]');
    expect(model['saveDraft'].mock.calls[0][3]).toBe('Long form');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('canvas.nameTaken');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
  });

  // negative: a form with a field that is gone is not sent.
  it('shows what to fix instead of publishing a broken form', () => {
    model['object'].mockReturnValue(of(stored({ doc: { entity: 'e1', sections: [{ label: 'Main', fields: ['gone'] }] } })));
    const { root, press } = render();
    press('[data-testid="designer-publish"]');
    expect(model['publish']).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('canvas.fixFirst');
    expect(root.querySelector('[data-path="/root/children/0/children/0"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('says so when somebody else saved it meanwhile, and keeps the changes', () => {
    model['saveDraft'].mockReturnValue(throwError(() => ({ status: 409, kind: 'conflict', code: 'version_conflict' })));
    const { root, press } = render();
    press('[data-add="email"]');
    press('[data-testid="designer-save"]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('canvas.conflict');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
  });

  it('offers the list of forms when there is none at the address', () => {
    model['object'].mockReturnValue(throwError(() => ({ status: 404 })));
    const { root } = render();
    expect(root.querySelector('[data-testid="message-empty"]')?.textContent).toContain('formDesigner.noForm');
  });
});
