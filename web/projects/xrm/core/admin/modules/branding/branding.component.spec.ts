import { TestBed } from '@angular/core/testing';
import { BrandService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { BrandingComponent, type ThemeRow } from './branding.component';

const inUse: ThemeRow = {
  id: 't-2', scope_kind: 'deployment', scope_ref: '', version: 2, status: 'published', tokens: { primary: '#123456', density: 'compact' },
  created_at: '2026-10-14T00:00:00Z', published_at: '2026-10-14T00:00:00Z', row_version: 2,
};
const earlier: ThemeRow = { ...inUse, id: 't-1', version: 1, status: 'retired', tokens: { app_name: 'Najd Desk' }, published_at: '2026-09-01T00:00:00Z' };
const draft: ThemeRow = { ...inUse, id: 't-3', version: 3, status: 'draft', tokens: { primary: '#0b4f6c' }, published_at: null, row_version: 5 };

describe('BrandingComponent (B13-T9)', () => {
  // The colours are checked a moment after the last change.
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: new Date('2026-12-24T09:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  async function open(versions: ThemeRow[], checked: object = { passed: true, failures: [] }) {
    const saved = { ...draft, row_version: 6 };
    const api = {
      getAllPages: vi.fn(() => of(versions)),
      get: vi.fn(() => of({ items: versions.length ? [{ kind: 'logo', sha256: 'abcdef0123456789' }] : [] })),
      post: vi.fn((path: string) => of(path.endsWith('/preview-check') ? checked : saved)),
      patch: vi.fn(() => of(saved)),
    };
    const loadMine = vi.fn();
    const confirm = vi.fn(async () => true);
    TestBed.configureTestingModule({
      providers: [...pageProviders(api), { provide: BrandService, useValue: { loadMine } }, { provide: DialogService, useValue: { confirm } }],
    });
    const fixture = TestBed.createComponent(BrandingComponent);
    const page: HTMLElement = fixture.nativeElement;
    const settle = async (): Promise<void> => { await fixture.whenStable(); vi.advanceTimersByTime(300); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const one = <T extends HTMLElement = HTMLElement>(selector: string): T => page.querySelector<T>(selector)!;
    const click = async (selector: string): Promise<void> => { one(selector).click(); await settle(); };
    const write = async (selector: string, value: string, event = 'input'): Promise<void> => {
      const field = one<HTMLInputElement>(selector);
      field.value = value;
      field.dispatchEvent(new Event(event, { bubbles: true }));
      await settle();
    };
    return { api, loadMine, confirm, page, one, click, write, settle };
  }

  it('starts from the look in use, and saves a new draft that keeps what the page does not show', async () => {
    const { api, one, click, write, page } = await open([inUse, earlier]);
    expect(one<HTMLInputElement>('#shade-primary').value).toBe('#123456');
    expect(one<HTMLImageElement>('[data-kind="logo"] img').src).toContain('/api/v1/admin/themes/t-2/assets/logo?v=abcdef012345');
    expect([one<HTMLButtonElement>('[data-testid="save-draft"]').disabled, one<HTMLButtonElement>('[data-testid="publish"]').disabled]).toEqual([true, true]);
    await write('[data-testid="brand-name"]', ' Najd Desk ');
    await click('[data-testid="save-draft"]');
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/themes', {
      scope_kind: 'deployment', scope_ref: '', tokens: { app_name: 'Najd Desk', density: 'compact', primary: '#123456' },
    });
    expect(page.querySelector('.notice[data-tone="good"]')?.textContent).toContain('brandingPage.draftSaved');
  });

  it('shows the change in the preview before anybody else sees it', async () => {
    const { one, write } = await open([inUse]);
    const preview = one('[data-testid="brand-preview"]');
    expect(preview.style.getPropertyValue('--color-accent')).toBe('#123456');
    await write('#shade-primary', '#0b4f6c');
    expect(preview.style.getPropertyValue('--color-accent')).toBe('#0b4f6c');
    await write('[data-token="primary"] .mono-input', 'no colour', 'change');
    expect(preview.style.getPropertyValue('--color-accent')).toBe('#0b4f6c');
    await write('[data-token="primary"] .mono-input', 'A11D33', 'change');
    expect(preview.style.getPropertyValue('--color-accent')).toBe('#a11d33');
  });

  it('publishes the draft that is on screen, saved first', async () => {
    const { api, loadMine, click, write } = await open([draft, inUse]);
    await write('#shade-primary', '#a11d33');
    await click('[data-testid="publish"]');
    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/themes/t-3', { tokens: { primary: '#a11d33' } }, 5);
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/themes/t-3/publish', {}, { ifMatch: 6 });
    expect(loadMine).toHaveBeenCalledOnce();
  });

  it('says in words what cannot be read, offers a shade that can and does not publish until then', async () => {
    const { page, one, click } = await open([draft], {
      passed: false,
      failures: [
        { pair: 'primary/surface', mode: 'light', ratio: 2, required: 3 },
        { pair: 'accent/surface', mode: 'light', ratio: 2, required: 4.5 },
        { pair: 'success/info', mode: 'distinct', ratio: 12, required: 20 },
      ],
    });
    // Links take the company colour: one fault, not two.
    expect([...page.querySelectorAll('[data-fault]')].map(fault => fault.querySelector('p')?.textContent)).toEqual([
      'brandingPage.faint brandingPage.token.primary', 'brandingPage.alike brandingPage.token.success brandingPage.token.info',
    ]);
    expect(one<HTMLButtonElement>('[data-testid="publish"]').disabled).toBe(true);
    await click('[data-token="primary"] + p ~ [data-fault="accent/surface"] button');
    expect(one<HTMLInputElement>('#shade-primary').value).toBe('#0b4f6c');
  });

  it('puts a file into the draft, which it makes first where there is none', async () => {
    const { api, one, settle } = await open([inUse]);
    const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });
    const field = one<HTMLInputElement>('#brand-logo_dark');
    Object.defineProperty(field, 'files', { configurable: true, value: [file] });
    field.dispatchEvent(new Event('change'));
    await settle();
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/themes', expect.objectContaining({ tokens: inUse.tokens }));
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/themes/t-3/assets?kind=logo_dark', file);
  });

  it('names a font after its file, and sends the file as a font', async () => {
    const { api, one, settle } = await open([draft]);
    const field = one<HTMLInputElement>('#brand-font_arabic');
    Object.defineProperty(field, 'files', { configurable: true, value: [new File(['x'], 'Naskh_Bold.v2.woff2', { type: '' })] });
    field.dispatchEvent(new Event('change'));
    await settle();
    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/themes/t-3', { tokens: { font_arabic: 'Naskh Bold v2', primary: '#0b4f6c' } }, 5);
    const sent = api.post.mock.calls.find(([path]) => path.endsWith('kind=font_arabic')) as unknown as [string, Blob];
    expect(sent[1].type).toBe('font/woff2');
  });

  it('lists the versions with what is different, and uses an earlier one again after a question', async () => {
    const { api, confirm, one, click } = await open([draft, inUse, earlier]);
    await click('[data-testid="versions"]');
    expect(one('[data-version="1"]').textContent).toContain('brandingPage.differs brandingPage.part.app_name and brandingPage.token.primary');
    expect(one('[data-version="2"] button')).toBeNull();
    await click('[data-version="1"] button');
    expect(confirm).toHaveBeenCalledOnce();
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/themes/rollback', { scope_kind: 'deployment', scope_ref: '', version: 1 });
  });

  it('goes back from a draft to the look in use', async () => {
    const { api, one, click } = await open([draft, inUse]);
    await click('[data-testid="back-to-use"]');
    expect(one<HTMLInputElement>('#shade-primary').value).toBe('#123456');
    await click('[data-testid="save-draft"]');
    expect(api.patch).toHaveBeenCalledWith('/api/v1/admin/themes/t-3', { tokens: { density: 'compact', primary: '#123456' } }, 5);
  });

  it('says why nothing could be read, and asks again', async () => {
    const api = { getAllPages: vi.fn(() => throwError(() => ({ status: 503 }))), get: vi.fn(() => of({ items: [] })), post: vi.fn(() => of({ passed: true, failures: [] })) };
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: BrandService, useValue: {} }] });
    const fixture = TestBed.createComponent(BrandingComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('base-message')?.textContent).toContain('words for the error');
  });
});
