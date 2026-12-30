import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { CommandRegistry } from '@attome/base';
import { FavouritesService, type Kept } from '@attome/xrm/core/entity/data';
import { DEBOUNCE_MS, SearchService } from '@attome/xrm/search/omni';
import { Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { menuProviders, openPage } from '../../testing/menu';
import { CommandPaletteComponent } from './command-palette.component';

const hit = (entity: string, record_id: string, title: string) => ({ entity_logicalname: entity, record_id, title, score: 1, matched_legs: ['fts'] });

describe('CommandPaletteComponent', () => {
  beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());

  async function create(answer: () => Observable<unknown> = () => of({ items: [], degraded: [] })) {
    const search = vi.fn((_text: string, _options?: unknown) => answer());
    const openKept = vi.fn();
    const kept = signal<string[]>([]);
    const toggle = vi.fn(async ({ ref }: Kept, _label: string | null) => { kept.update(all => (all.includes(ref) ? [] : [ref])); return kept().length > 0; });
    TestBed.configureTestingModule({
      imports: [CommandPaletteComponent],
      providers: [
        ...menuProviders(),
        { provide: SearchService, useValue: { search } },
        { provide: FavouritesService, useValue: {
          pinned: signal([{ id: 'p1', kind: 'page', entity: null, ref: '/xrm/feed', label: 'Feed' }]), open: openKept,
          recent: signal([{ entity: 'account', record_id: 'a1', label: 'Acme', deleted: false }]),
          holding: ({ ref }: Kept) => (kept().includes(ref) ? {} : null), toggle,
        } },
      ],
    });
    const registry = TestBed.inject(CommandRegistry);
    const fixture = TestBed.createComponent(CommandPaletteComponent);
    TestBed.tick();
    registry.openPalette();
    TestBed.tick();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settle = () => { vi.advanceTimersByTime(DEBOUNCE_MS); TestBed.tick(); fixture.detectChanges(); };
    return {
      fixture, el, palette: fixture.componentInstance, registry, search, openKept, toggle, settle,
      type: (text: string) => {
        const field = el.querySelector<HTMLInputElement>('input')!;
        field.value = text;
        field.dispatchEvent(new Event('input'));
        settle();
      },
      press: (key: string) => { el.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true })); fixture.detectChanges(); },
      lines: () => [...el.querySelectorAll('.line-name')].map(line => line.textContent),
      groups: () => fixture.componentInstance.groups().map(group => group.name),
      go: vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true),
    };
  }

  it('starts with what is pinned and what was opened last', async () => {
    const { lines, press, openKept, registry } = await create();
    expect(lines()).toEqual(['Feed', 'Acme']);
    press('Enter');
    expect(openKept).toHaveBeenCalledWith(expect.objectContaining({ ref: '/xrm/feed' }));
    expect(registry.palette()).toBeNull();
  });

  it('keeps the open page as a favourite and takes it out again, and says so', async () => {
    const { lines, press, toggle, registry, el, fixture } = await create();
    expect(lines()).toEqual(['Feed', 'Acme']);
    await openPage('/xrm/entity/account/list?view=v1');
    fixture.detectChanges();
    expect(lines().at(-1)).toBe('shell.keepPage');
    press('ArrowUp');
    press('Enter');
    await Promise.resolve();
    fixture.detectChanges();
    expect(toggle).toHaveBeenCalledWith({ kind: 'page', entity: null, ref: '/xrm/entity/account/list?view=v1' }, expect.any(String));
    expect(registry.palette()).not.toBeNull();
    expect(lines().at(-1)).toBe('shell.dropPage');
    expect(el.querySelector('.foot')?.textContent).toContain('shell.favouriteAdded');
  });

  it('finds pages and records in one list, and opens the marked one with Enter', async () => {
    const { type, lines, groups, press, go, el, search } = await create(() => of({ items: [hit('account', 'a7', 'Accra Trading')], degraded: [] }));
    type('acc');
    expect(search.mock.lastCall?.[0]).toBe('acc');
    expect(groups()).toEqual(['shell.palettePages', 'Accounts', '']);
    expect(lines()).toEqual(['Accounts', 'Accra Trading', 'shell.paletteAll acc']);
    press('ArrowDown');
    expect(el.querySelector('input')?.getAttribute('aria-activedescendant')).toBe('pal-1');
    press('Enter');
    expect(go).toHaveBeenCalledWith(['/xrm', 'entity', 'account', 'form'], { queryParams: { id: 'a7' } });
  });

  it('leads to the page with every result, when something was found', async () => {
    let items = [hit('account', 'a7', 'Najd Trading')];
    const { type, press, go, lines } = await create(() => of({ items, degraded: [] }));
    type('najd');
    press('ArrowUp');
    press('Enter');
    expect(go).toHaveBeenCalledWith(['/xrm/search'], { queryParams: { q: 'najd' } });
    items = [];
    TestBed.inject(CommandRegistry).openPalette();
    TestBed.tick();
    type('nobody');
    expect(lines()).toEqual([]);
  });

  it('says when no record has every word, and stops saying it', async () => {
    let relaxed = true;
    const { type, el } = await create(() => of({ items: [hit('account', 'a7', 'Zenith')], degraded: [], relaxed }));
    type('zenth pumps');
    expect(el.textContent).toContain('omniSearch.relaxed');
    relaxed = false;
    type('zenith');
    expect(el.textContent).not.toContain('omniSearch.relaxed');
  });

  it('shows the text a record was found by under its name', async () => {
    const passages = [{ text: 'The roof leaked.', marks: [{ start: 4, length: 4 }], source_entity: 'note' }];
    const { type, el } = await create(() => of({ items: [{ ...hit('account', 'a7', 'Gulf Falcon'), passages }, hit('account', 'a8', 'Roof Repairs')], degraded: [], relaxed: false }));
    type('roof');
    const lines = [...el.querySelectorAll('[role="option"]')];
    expect(lines[0].querySelector('mark')?.textContent).toBe('roof');
    // Its name has the word already.
    expect(lines[1].querySelector('xrm-search-passage')).toBeNull();
  });

  it('goes round at either end of the list', async () => {
    const { press, palette } = await create();
    press('ArrowUp');
    expect(palette.marked()).toBe(1);
    press('ArrowDown');
    expect(palette.marked()).toBe(0);
  });

  it('puts the open page\'s own commands first, and lists only commands after ">"', async () => {
    const { registry, type, lines, search } = await create();
    const run = vi.fn();
    registry.register({ id: 'other', labelKey: 'Save everything', run: vi.fn() }, { id: 'save', labelKey: 'Save contact', context: true, run });
    type('save');
    expect(lines()).toEqual(['Save contact', 'Save everything']);
    search.mockClear();
    type('>');
    expect(lines()).toEqual(['Save contact', 'Save everything']);
    expect(search).not.toHaveBeenCalled();
  });

  it('looks for one type only behind its short name', async () => {
    const { type, lines } = await create(() => of({ items: [hit('contact', 'c1', 'Najd person'), hit('account', 'a1', 'Najd Cooling')], degraded: [] }));
    type('acc: najd');
    expect(lines()).toEqual(['Najd Cooling']);
  });

  it('offers a question to the copilot (B10-T3)', async () => {
    const { type, press, palette } = await create();
    const asked = vi.fn();
    palette.asked.subscribe(asked);
    type('who owes us the most?');
    press('Enter');
    expect(asked).toHaveBeenCalledWith('who owes us the most?');
  });

  it('puts what this person picks most in front', async () => {
    const { registry, type, lines, press } = await create();
    registry.register({ id: 'one', labelKey: 'Clear filter', run: vi.fn() }, { id: 'two', labelKey: 'Clear cache', run: vi.fn() });
    type('>clear');
    expect(lines()).toEqual(['Clear filter', 'Clear cache']);
    press('ArrowDown');
    press('Enter');
    registry.openPalette();
    TestBed.tick();
    type('>clear');
    expect(lines()).toEqual(['Clear cache', 'Clear filter']);
  });

  it('says that the search failed, and tries again', async () => {
    let answer = () => throwError(() => ({ kind: 'internal' })) as Observable<unknown>;
    const { type, el, settle, lines } = await create(() => answer());
    type('zzz');
    expect(el.textContent).toContain('shell.paletteFailed');
    answer = () => of({ items: [hit('account', 'a1', 'Zzz Ltd')], degraded: [] });
    el.querySelector<HTMLElement>('[data-testid="try-again"]')!.click();
    settle();
    expect(lines()).toEqual(['Zzz Ltd', 'shell.paletteAll zzz']);
  });
});
