import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { LabelWorkbenchComponent } from './label-workbench.component';
import { type WorkbenchRow, misplaced, placeOf, xliffOf } from './labels';

const ROWS: WorkbenchRow[] = [
  { key: 'entity:account', source: 'Account', target: 'حساب', status: 'reviewed', owner_layer: 'product' },
  { key: 'attribute:account.name', source: 'Name', target: 'الاسم', status: 'built_in', owner_layer: null },
  { key: 'attribute:account.greeting', source: 'Greeting for {name}', target: null, status: 'untranslated', owner_layer: null },
  { key: 'attribute:account.status', source: 'Status', target: 'الوضع', status: 'draft', owner_layer: null },
  { key: 'choice_option:account.status.on.hold', source: 'On hold', target: null, status: 'untranslated', owner_layer: null },
];

describe('LabelWorkbenchComponent (A20-T3)', () => {
  async function open(answer: object = { imported: 2, skipped: 0, errors: [] }) {
    const api = {
      get: vi.fn((path: string) => of(path.endsWith('/workbench') ? { items: ROWS } : '<xliff/>')),
      post: vi.fn(() => of(answer)),
    };
    const invalidateSchema = vi.fn();
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: EntityService, useValue: { invalidateSchema } }] });
    const fixture = TestBed.createComponent(LabelWorkbenchComponent);
    const page: HTMLElement = fixture.nativeElement;
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const field = (key: string): HTMLInputElement | null => page.querySelector(`[data-key="${key}"]`);
    const write = async (key: string, text: string, event = 'input'): Promise<void> => {
      const box = field(key)!;
      box.value = text;
      box.dispatchEvent(new Event(event));
      await settle();
    };
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    return { api, invalidateSchema, page, field, write, click, settle };
  }

  it('asks in the language the app speaks, and says what each name is', async () => {
    const { api, page } = await open();
    // regression: it asked for "ar-SA" while every shipped name is stored as "ar", and called them all untranslated.
    expect(api.get).toHaveBeenCalledWith('/api/v1/admin/entities/labels/workbench', { locale: 'ar' });
    const rows = [...page.querySelectorAll('tbody tr')].map(row => row.textContent);
    expect(rows).toHaveLength(5);
    expect(rows[4]).toContain('labelWorkbench.kind.choice_option Status');
    expect(rows[1]).toContain('labelWorkbench.status.built_in');
  });

  it('shows a name an app brought along, but does not offer to change it', async () => {
    const { page, field } = await open();
    expect(field('entity:account')).toBeNull();
    expect(page.querySelector('tbody tr')?.textContent).toContain('labelWorkbench.locked');
  });

  it('saves every change at once and has people read the new names', async () => {
    const { api, invalidateSchema, page, write, click } = await open();
    await write('choice_option:account.status.on.hold', ' موقوف ');
    await write('attribute:account.name', 'اسم الحساب');
    expect(page.querySelector('[data-testid="changes"] strong')?.textContent).toBe('labelWorkbench.changed 2 2');
    await click('[data-testid="save"]');
    const [path, file] = api.post.mock.calls[0] as unknown as [string, string];
    expect(path).toBe('/api/v1/admin/entities/labels/xliff');
    expect(file).toContain('trgLang="ar"');
    expect(file).toContain('<unit id="choice_option:account.status.on.hold"><segment><source>On hold</source><target>موقوف</target>');
    expect(file).toContain('<target>اسم الحساب</target>');
    expect(page.querySelector('.notice[data-tone="good"]')?.textContent).toContain('labelWorkbench.saved 2 2');
    expect(page.querySelector('[data-testid="changes"]')).toBeNull();
    expect(invalidateSchema).toHaveBeenCalledOnce();
  });

  it('does not save a text that lost one of its places', async () => {
    const { page, write } = await open();
    await write('attribute:account.greeting', 'تحية');
    expect(page.querySelector('.field-error')?.textContent).toBe('labelWorkbench.keep {name}');
    expect(page.querySelector<HTMLButtonElement>('[data-testid="save"]')?.disabled).toBe(true);
    await write('attribute:account.greeting', 'تحية إلى {name}');
    expect(page.querySelector('.field-error')).toBeNull();
  });

  it('shows a translation again when its field was only emptied', async () => {
    const { page, field, write } = await open();
    await write('attribute:account.name', '');
    expect(page.querySelector('[data-testid="changes"]')).toBeNull();
    await write('attribute:account.name', '', 'blur');
    expect(field('attribute:account.name')?.value).toBe('الاسم');
  });

  it('takes a draft as it is', async () => {
    const { api, click } = await open();
    await click('[data-accept="attribute:account.status"]');
    await click('[data-testid="save"]');
    expect((api.post.mock.calls[0] as unknown as string[])[1]).toContain('<target>الوضع</target>');
  });

  it('names what the server refused, and keeps what was typed', async () => {
    const { page, field, write, click } = await open({ imported: 0, skipped: 0, errors: ['attribute:account.name: no such label'] });
    await write('attribute:account.name', 'اسم الحساب');
    await click('[data-testid="save"]');
    expect(page.querySelector('.notice[data-tone="danger"]')?.textContent).toContain('labelWorkbench.refused Name');
    expect(field('attribute:account.name')?.value).toBe('اسم الحساب');
  });

  it('reads a translator\'s file as it is', async () => {
    const { api, page, click, settle } = await open();
    await click('[data-testid="upload"]');
    const field = page.querySelector<HTMLInputElement>('[data-testid="translated-file"]')!;
    Object.defineProperty(field, 'files', { configurable: true, value: [{ name: 'back.xlf', text: async () => '<xliff>…</xliff>' }] });
    field.dispatchEvent(new Event('change'));
    await settle();
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/entities/labels/xliff', '<xliff>…</xliff>');
  });
});

describe('labels', () => {
  it('knows what a key belongs to', () => {
    expect(placeOf('entity:account')).toEqual({ kind: 'entity', entity: 'account', field: '' });
    expect(placeOf('choice_option:account.revenue_band.1.5M')).toEqual({ kind: 'choice_option', entity: 'account', field: 'revenue_band' });
  });

  it('finds places left out and made up', () => {
    expect(misplaced('Hello {name}', 'أهلًا {nam}')).toEqual(['{name}', '{nam}']);
    expect(misplaced('Hello', 'أهلًا')).toEqual([]);
  });

  it('escapes the text it writes', () => {
    const file = xliffOf('ar', [{ key: 'k', source: 'A & B', target: '<x>' }]);
    expect(file).toContain('<source>A &amp; B</source><target>&lt;x&gt;</target>');
  });
});
