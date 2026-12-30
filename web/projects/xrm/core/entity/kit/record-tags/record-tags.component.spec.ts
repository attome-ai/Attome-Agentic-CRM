import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { RecordTag, RecordTagsComponent } from './record-tags.component';

const VIP: RecordTag = { id: 't1', name: 'VIP', colour: '#aa3300', group_id: null, personal: false };
const GOLD = { id: 't9', name: 'Gold', colour: null, personal: false, uses: 3 };

describe('RecordTagsComponent (B4-T4)', () => {
  let api: Record<'get' | 'post' | 'delete', ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    vi.useFakeTimers();
    api = {
      get: vi.fn((path: string) => of({ items: path.endsWith('/suggest') ? [VIP, GOLD] : [VIP] })),
      post: vi.fn(() => of({ items: [VIP, { ...VIP, id: 't2', name: 'متابعة', personal: true }] })),
      delete: vi.fn(() => of(undefined)),
    };
    TestBed.configureTestingModule({ imports: [RecordTagsComponent], providers: pageProviders(api) });
    return () => vi.useRealTimers();
  });

  function render() {
    const fixture = TestBed.createComponent(RecordTagsComponent);
    fixture.componentRef.setInput('entity', 'account');
    fixture.componentRef.setInput('recordId', 'r1');
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('shows the record\'s tags, each a link to the records that carry it', () => {
    const { el } = render();
    const chips = el.querySelectorAll('[data-testid="record-tag"]');
    expect(chips.length).toBe(1);
    expect(chips[0].querySelector('a')?.getAttribute('href')).toBe('/xrm/tags/t1?name=VIP');
  });

  it('shows nothing when the tags could not be read', () => {
    api['get'].mockReturnValue(throwError(() => ({ kind: 'internal' })));
    expect(render().el.querySelector('[data-testid="record-tags"]')).toBeNull();
  });

  it('finds existing tags while typing, without those already on the record', () => {
    const { page } = render();
    page.type('g');
    vi.advanceTimersByTime(200);
    expect(api.get).toHaveBeenCalledWith('/api/v1/tags/suggest', { q: 'g' });
    expect(page.suggestions().map(tag => tag.id)).toEqual(['t9']);
  });

  it('adds the tag that has this name, and makes a new one otherwise', () => {
    const { page } = render();
    page.type('gold');
    vi.advanceTimersByTime(200);
    page.addTyped();
    expect(api.post).toHaveBeenCalledWith('/api/v1/account/r1/tags', { tag_id: 't9' });
    page.type(' متابعة ');
    vi.advanceTimersByTime(200);
    page.personal.set(true);
    page.addTyped();
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/account/r1/tags', { name: 'متابعة', personal: true });
    expect(page.tags().length).toBe(2);
    expect(page.typed()).toBe('');
  });

  it('adds nothing when nothing is typed', () => {
    render().page.addTyped();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('removes a tag, and says why when it may not', () => {
    const { fixture, page, el } = render();
    api.delete.mockReturnValueOnce(throwError(() => ({ kind: 'forbidden', message: 'x' })));
    page.remove(VIP);
    fixture.detectChanges();
    expect(page.tags()).toEqual([VIP]);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    page.remove(VIP);
    expect(api.delete).toHaveBeenLastCalledWith('/api/v1/account/r1/tags/t1');
    expect(page.tags()).toEqual([]);
  });
});
