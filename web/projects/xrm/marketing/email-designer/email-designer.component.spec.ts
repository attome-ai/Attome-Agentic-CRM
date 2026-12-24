import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { BrandService, UnsavedWork, apiErrorOf } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testField } from '../../testing/list';
import { TEST_MENU, menuProviders } from '../../testing/menu';
import { type EmailDesign, UNSUBSCRIBE } from './email-design';
import { DESIGNS, EmailDesignerComponent } from './email-designer.component';

const DESIGN: EmailDesign = {
  dir: 'ltr', width: 640, primary_colour: '#6d28d9',
  blocks: [
    { type: 'heading', text: 'Hello {{ full_name }}', level: 1 },
    { type: 'columns', columns: [[{ type: 'text', text: 'Left' }], []] },
    { type: 'button', label: 'Shop', href: 'https://shop.example' },
    { type: 'button', label: 'Stop', href: UNSUBSCRIBE, plain: true },
  ],
};
const PEOPLE: Record<string, ReturnType<typeof testField>[]> = {
  contact: [testField('full_name', 'text', { display_name: 'Full name' }), testField('city', 'text', { display_name: 'City' }), testField('national_id', 'text', { display_name: 'National ID', is_sensitive: true })],
  lead: [testField('company_name', 'text', { display_name: 'Company' }), testField('city', 'text', { display_name: 'City' }), testField('is_hot', 'bool', { display_name: 'Hot' })],
};

describe('EmailDesignerComponent (E2-T1)', () => {
  let records: Record<'list' | 'get' | 'getSchema' | 'create' | 'update', ReturnType<typeof vi.fn>>;
  let api: Record<'post', ReturnType<typeof vi.fn>>;
  let saved: Record<string, unknown>;
  let allowed: string[];

  beforeEach(() => {
    saved = { name: 'Spring', subject: 'New sofas', locale: 'en', design: JSON.stringify(DESIGN) };
    allowed = ['read', 'create', 'update'];
    api = { post: vi.fn(() => of({ html: '<p>Hello Sara</p>', text: 'Hello Sara', choices: [] })) };
    records = {
      list: vi.fn((type: string) => of({ data: [{ id: `${type}-1`, data: {} }], meta: { total: 1 } })),
      get: vi.fn((_: string, id: string) => of({ id, row_version: 4, data: saved })),
      getSchema: vi.fn((type: string) => of({ id: type, name: type, fields: PEOPLE[type] ?? [], relationships: [], allowed_actions: allowed })),
      create: vi.fn((_: string, data: object) => of({ id: 'e9', row_version: 1, data })),
      update: vi.fn((_: string, id: string, data: object) => of({ id, row_version: 5, data })),
    };
    TestBed.configureTestingModule({
      imports: [EmailDesignerComponent],
      providers: [
        ...menuProviders(TEST_MENU, api),
        { provide: EntityService, useValue: records },
        { provide: BrandService, useValue: { current: () => ({ variables: { '--color-primary': '#0f766e' } }) } },
      ],
    });
  });

  function render(id = 'e1', more: Record<string, string> = {}) {
    const fixture = TestBed.createComponent(EmailDesignerComponent);
    fixture.componentRef.setInput('id', id);
    for (const [name, value] of Object.entries(more)) fixture.componentRef.setInput(name, value);
    const draw = () => { for (let n = 0; n < 3; n++) { fixture.detectChanges(); TestBed.tick(); } fixture.detectChanges(); };
    draw();
    const root: HTMLElement = fixture.nativeElement;
    const one = <T extends HTMLElement>(selector: string): T => {
      const found = root.querySelector<T>(selector);
      if (!found) throw new Error(`no ${selector}`);
      return found;
    };
    const press = (selector: string) => { one(selector).click(); draw(); };
    const write = (selector: string, value: string, event = 'input') => { const box = one<HTMLInputElement>(selector); box.value = value; box.dispatchEvent(new Event(event)); draw(); };
    const pick = (path: string) => press(`[data-path="${path}"]`);
    const checks = () => [...root.querySelectorAll('[data-testid="email-checks"] [data-check]')].map(check => check.getAttribute('data-check'));
    const blocks = () => (fixture.componentInstance as unknown as { email: () => { design: EmailDesign } }).email().design.blocks;
    return { designer: fixture.componentInstance, root, draw, one, press, write, pick, checks, blocks };
  }
  /** The design the last save sent. */
  const sent = (call: ReturnType<typeof vi.fn>, at: number) => JSON.parse((call.mock.lastCall![at] as { design: string }).design) as EmailDesign;

  it('draws the email as a reader gets it, with the values by their names', () => {
    const { one, root, checks } = render();
    expect(records.get).toHaveBeenCalledWith(DESIGNS, 'e1');
    expect(one('.ed-subject').textContent).toContain('New sofas');
    expect(one('[data-path="/root/children/0"] .mail-value').textContent).toBe('Full name');
    expect(one('.ed-paper').style.maxInlineSize).toBe('640px');
    expect(root.querySelectorAll('.ed-columns > [data-path]').length).toBe(2);
    expect(one('.mail-link').textContent).toBe('Stop');
    // Known about contacts only: leads would not get this email.
    expect(checks()).toEqual(['contactOnly']);
  });

  it('adds a part to the chosen column, and says what it still needs', () => {
    const { press, pick, checks, blocks } = render();
    pick('/root/children/1/children/1');
    press('[data-add="button"]');
    expect(blocks()[1]).toEqual({ type: 'columns', columns: [[{ type: 'text', text: 'Left' }], [{ type: 'button', label: '', href: '' }]] });
    expect(checks()).toEqual(['contactOnly', 'noLabel', 'noLink']);
  });

  it('adds a link to unsubscribe that needs nothing more, and lets it lead elsewhere', () => {
    saved['design'] = JSON.stringify({ blocks: [{ type: 'text', text: 'Hi' }] });
    const { press, checks, blocks, root } = render();
    expect(checks()).toEqual(['noUnsubscribe']);
    press('[data-add="unsubscribe"]');
    expect(blocks()[1]).toEqual({ type: 'button', label: 'emailDesigner.stop', href: UNSUBSCRIBE, plain: true });
    expect(checks()).toEqual([]);
    expect(root.querySelector('[data-prop="href"]')).toBeNull();
    press('[data-testid="email-elsewhere"]');
    expect(root.querySelector('[data-prop="href"]')).not.toBeNull();
    expect(checks()).toEqual(['noLink', 'noUnsubscribe']);
  });

  it('puts something about the reader where somebody was writing', () => {
    const { one, press, pick, root, blocks } = render();
    pick('/root/children/1/children/0/children/0');
    const words = one<HTMLTextAreaElement>('[data-prop="text"]');
    words.setSelectionRange(2, 2);
    words.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    press('#email-value');
    // Only what reads well in a sentence, never what is sensitive.
    expect([...root.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value'))).toEqual(['city', 'company_name', 'full_name']);
    press('[role="option"][data-value="city"]');
    expect((blocks()[1] as { columns: unknown[][] }).columns[0][0]).toEqual({ type: 'text', text: 'Le{{ city }}ft' });
    // The next one stands behind it.
    press('#email-value');
    press('[role="option"][data-value="city"]');
    expect((blocks()[1] as { columns: unknown[][] }).columns[0][0]).toEqual({ type: 'text', text: 'Le{{ city }}{{ city }}ft' });
  });

  it('adds columns until there are four', () => {
    const { press, pick, root, blocks } = render();
    pick('/root/children/1');
    press('[data-testid="email-add-column"]');
    press('[data-testid="email-add-column"]');
    expect(blocks()[1]).toMatchObject({ columns: { length: 4 } });
    expect(root.querySelector('[data-testid="email-add-column"]')).toBeNull();
  });

  it('sets the email itself while no part is chosen', () => {
    const { one, write, blocks, designer } = render();
    write('[data-email="subject"]', 'Beds too');
    write('[data-email="width"]', '9000', 'change');
    write('[data-email="language"]', 'ar', 'change');
    expect(one<HTMLInputElement>('[data-email="width"]').value).toBe('800');
    expect(one('xrm-canvas').getAttribute('dir')).toBe('rtl');
    expect(designer.current()!.root.props).toMatchObject({ subject: 'Beds too', width: 800, language: 'ar' });
    expect(blocks()).toEqual(DESIGN.blocks);
  });

  it('saves with the version it read, and says what is left before it can be sent', () => {
    const { press, one, pick } = render();
    expect(one<HTMLButtonElement>('[data-testid="designer-save"]').disabled).toBe(true);
    pick('/root/children/3');
    press('[data-add="image"]');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    press('[data-testid="designer-save"]');
    expect(records.update.mock.lastCall!.slice(0, 2)).toEqual([DESIGNS, 'e1']);
    expect(records.update.mock.lastCall![2]).toMatchObject({ name: 'Spring', subject: 'New sofas', locale: 'en' });
    expect(records.update.mock.lastCall![3]).toBe(4);
    expect(sent(records.update, 2)).toEqual({ ...DESIGN, blocks: [...DESIGN.blocks, { type: 'image', src: '', alt: '' }] });
    expect(one('.notice[data-tone="good"]').textContent).toContain('emailDesigner.savedUnfinished 2 2');
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
    // The next save carries the new version.
    press('[data-add="divider"]');
    press('[data-testid="designer-save"]');
    expect(records.update.mock.lastCall![3]).toBe(5);
  });

  it('starts a new email in the colour of the brand, asks for a name, and opens at its own address', () => {
    const { press, write, one, root, checks } = render('new');
    const replaced = vi.spyOn(TestBed.inject(Location), 'replaceState');
    expect(one<HTMLInputElement>('[data-email="colour"]').value).toBe('#0f766e');
    expect(checks()).toEqual(['noSubject', 'nothing']);
    press('[data-testid="designer-save"]');
    expect(records.create).not.toHaveBeenCalled();
    expect(root.querySelector('.notice[data-tone="danger"]')?.textContent).toContain('emailDesigner.nameNeeded');
    write('[data-email="name"]', 'Launch');
    press('[data-testid="designer-save"]');
    expect(records.create).toHaveBeenCalledWith(DESIGNS, expect.objectContaining({ name: 'Launch', subject: null }));
    expect(replaced).toHaveBeenCalledWith('/xrm/marketing/email-designer/e9');
  });

  it('starts with a ready design', () => {
    const { one, checks, root } = render('new', { from: 'newsletter' });
    expect(one<HTMLInputElement>('[data-email="name"]').value).toBe('emailDesigner.starters.newsletter.name');
    expect(one('.ed-subject').textContent).toContain('emailDesigner.starters.newsletter.subject');
    expect(root.querySelectorAll('.ed-columns > [data-path]').length).toBe(2);
    expect(checks()).toEqual(['noLink', 'noLink']);
  });

  it('makes a copy under a name of its own', () => {
    const { press, one } = render('new', { copy: 'e1' });
    expect(one<HTMLInputElement>('[data-email="name"]').value).toBe('emailDesigner.copyOf Spring');
    press('[data-testid="designer-save"]');
    expect(records.update).not.toHaveBeenCalled();
    expect(sent(records.create, 1)).toEqual(DESIGN);
  });

  // regression: the preview showed the names of the values, not what a person gets.
  it('shows what one person gets, in a frame that runs nothing', () => {
    const { press, one, write } = render();
    press('[data-testid="designer-preview"]');
    expect(records.list).toHaveBeenCalledWith('contact', { limit: 1, sorts: [{ field: 'modified_at', dir: 'desc' }] });
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/marketing/emails/preview', { design: DESIGN, entity: 'contact', person_id: 'contact-1' });
    const frame = one<HTMLIFrameElement>('[data-testid="email-preview"]');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.srcdoc).toBe('<p>Hello Sara</p>');
    write('[data-testid="email-reader"]', 'lead', 'change');
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/marketing/emails/preview', { design: DESIGN, entity: 'lead', person_id: 'lead-1' });
  });

  it('says what is in the way of a preview, and leads there', () => {
    saved['design'] = JSON.stringify({ blocks: [{ type: 'image', src: 'https://a.example/a.png', alt: '' }] });
    const { press, one, root } = render();
    press('[data-testid="designer-preview"]');
    expect(api.post).not.toHaveBeenCalled();
    press('[data-testid="email-in-the-way"] button');
    expect(root.querySelector('[data-testid="email-in-the-way"]')).toBeNull();
    expect(one<HTMLInputElement>('[data-prop="alt"]').value).toBe('');
  });

  it('says so when there is nobody to show it for', () => {
    records.list.mockReturnValue(of({ data: [], meta: { total: 0 } }));
    const { press, root } = render();
    press('[data-testid="designer-preview"]');
    expect(root.textContent).toContain('emailDesigner.nobodyText');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('can only be looked at by somebody who may not change it', () => {
    allowed = ['read'];
    const { press, one, pick } = render();
    expect(one('[data-testid="email-read-only"]').textContent).toContain('emailDesigner.readOnly');
    pick('/root/children/3');
    press('[data-add="divider"]');
    expect(one<HTMLButtonElement>('[data-testid="designer-save"]').disabled).toBe(true);
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('keeps what somebody wrote when saving fails', () => {
    records.update.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'stale' }, null)));
    const { press, root, blocks, pick } = render();
    pick('/root/children/3');
    press('[data-add="divider"]');
    press('[data-testid="designer-save"]');
    expect(root.querySelector('.notice[data-tone="danger"]')?.textContent).toContain('canvas.conflict');
    expect(blocks()).toHaveLength(5);
  });

  it('says so when the email is not there, or what was saved cannot be read', () => {
    saved['design'] = 'not json';
    expect(render().root.querySelector('.notice[data-tone="danger"]')?.textContent).toContain('emailDesigner.unreadable');
    records.get.mockReturnValue(throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null)));
    expect(render('gone').root.textContent).toContain('emailDesigner.goneText');
  });
});
