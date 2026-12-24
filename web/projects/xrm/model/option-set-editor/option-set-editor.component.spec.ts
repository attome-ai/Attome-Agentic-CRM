import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { UnsavedWork } from '@attome/base';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import { OptionSetEditorComponent } from './option-set-editor.component';

const KIND = '/api/v1/admin/model/option_set';
const list = (id: string, name: string, part: object = {}) => ({ id, name, app: 'customer', owner_layer: 'customer', version_no: 1, state: 'published', published: true, content_hash: 'h1', ...part });
const values = [
  { code: 'high', label_en: 'High', label_ar: 'عالية', colour: '#dc2626', order: 1 },
  { code: 'low', label_en: 'Low', order: 2 },
];

function open(lists = [list('s1', 'deal_priority')], id?: string, answers: Record<string, () => Observable<unknown>> = {}) {
  const get = vi.fn((path: string): Observable<unknown> => {
    if (answers[path]) return answers[path]();
    if (path.endsWith('/impact')) return of({ fields: [{ entity: 'deal', field: 'priority' }] });
    const one = lists.find(each => path === `${KIND}/${each.id}`);
    return one ? of({ ...one, kind: 'option_set', kind_schema_version: 1, created_at: '', doc: { values } }) : NEVER;
  });
  const post = vi.fn((path: string, _body: unknown): Observable<unknown> => answers[path]?.() ?? of({ id: 's1', version_no: 2, content_hash: 'h2', issues: [] }));
  TestBed.configureTestingModule({
    imports: [OptionSetEditorComponent],
    providers: pageProviders({ get, post, getAllPages: (path: string) => (path === KIND ? of(lists) : of([])) }),
  });
  const go = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(OptionSetEditorComponent);
  if (id) fixture.componentRef.setInput('id', id);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const write = (selector: string, value: string, at = 0) => {
    const field = host.querySelectorAll<HTMLInputElement>(selector)[at];
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return {
    fixture, host, page: fixture.componentInstance, get, post, go, write,
    mark: (name: string) => host.querySelector<HTMLElement>(`[data-testid="${name}"]`),
    click: (selector: string, at = 0) => { host.querySelectorAll<HTMLElement>(selector)[at].click(); fixture.detectChanges(); },
    save: () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); fixture.detectChanges(); },
  };
}

const sent = (post: ReturnType<typeof vi.fn>) => post.mock.calls.find(([path]) => (path as string).endsWith('/commands'))?.[1] as { base_hash: string; name: string | null; commands: unknown[] };

describe('OptionSetEditorComponent', () => {
  it('opens the first list, and says which fields use it', () => {
    const { host, mark } = open([list('s1', 'deal_priority'), list('s2', 'country')]);

    expect(host.querySelector('form h2')?.textContent).toBe('Deal priority');
    expect([...host.querySelectorAll<HTMLInputElement>('[data-cell="english"]')].map(field => field.value)).toEqual(['High', 'Low']);
    expect(mark('list-uses')?.querySelector('a')?.getAttribute('href')).toBe('/xrm/admin/data-model?type=deal');
    expect(mark('list-uses')?.querySelector('code')?.textContent).toBe('{"option_set":"deal_priority"}');
  });

  it('opens another one at an address of its own', () => {
    const { host, go } = open([list('s1', 'deal_priority'), list('s2', 'country')]);
    host.querySelector<HTMLElement>('[data-object="s2"]')!.click();

    expect(go).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 's2' } }));
  });

  it('puts a new list in use as soon as it is saved', () => {
    const { page, host, post, go, write, save, mark } = open([], 'new');
    write('[data-testid="list-name"]', 'Deal stage');
    mark('list-name')!.dispatchEvent(new Event('change'));
    write('[data-cell="english"]', 'Very hot');
    expect(host.querySelector<HTMLInputElement>('[data-cell="code"]')?.value).toBe('very_hot');
    save();

    expect(sent(post)).toEqual({ base_hash: '', name: 'deal_stage', commands: [{ op: 'set', path: '/values', value: [{ code: 'very_hot', label_en: 'Very hot', order: 1 }] }] });
    const [kept, used] = post.mock.calls.map(([path]) => path);
    expect(used).toBe(kept.replace('/commands', '/publish'));
    expect(page.done()).toBe(true);
    expect(go).toHaveBeenLastCalledWith([], expect.objectContaining({ replaceUrl: true }));
  });

  // regression: a code that records hold could be changed, and they kept one nobody offered.
  it('leaves the code of a choice alone once the list is in use', () => {
    const { host, click, write, post, save } = open();
    expect(host.querySelector('[data-cell="code"]')).toBeNull();
    expect(host.querySelector('[data-remove]')).toBeNull();

    write('[data-cell="english"]', 'Urgent');
    click('[data-cell="offered"]', 1);
    click('[data-down]');
    save();
    expect(sent(post)).toEqual({ base_hash: 'h1', name: null, commands: [{ op: 'set', path: '/values', value: [
      { code: 'low', label_en: 'Low', order: 1, retired: true },
      { code: 'high', label_en: 'Urgent', label_ar: 'عالية', colour: '#dc2626', order: 2 },
    ] }] });
  });

  it('lets a new choice go again, and gives it a colour when asked', () => {
    const { page, host, click, mark } = open();
    mark('value-add')!.click();
    page.rename(page.rows()[2], 'Low');
    page.paint(page.rows()[2]);
    expect(page.rows()[2]).toEqual(expect.objectContaining({ code: 'low_2', colour: '#2563eb' }));
    TestBed.tick();
    expect(host.querySelectorAll('[data-remove]')).toHaveLength(1);

    click('[data-remove]');
    expect(page.rows().map(row => row.code)).toEqual(['high', 'low']);
  });

  it('has nothing to save until something changed, and asks before that is lost', () => {
    const { mark, write } = open();
    const work = TestBed.inject(UnsavedWork);
    expect((mark('list-save') as HTMLButtonElement).disabled).toBe(true);
    expect(work.any()).toBe(false);

    write('[data-cell="arabic"]', 'عاجلة');
    expect((mark('list-save') as HTMLButtonElement).disabled).toBe(false);
    expect(work.any()).toBe(true);
  });

  // negative: a list that is not complete never reaches the server.
  it('says what is missing, and what the server refused', () => {
    const { host, post, write, save } = open();
    write('[data-cell="english"]', ' ');
    save();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('optionSets.needName');
    expect(post).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    const taken = open([], 'new', { });
    taken.post.mockReturnValue(throwError(() => ({ kind: 'conflict', code: 'conflict' })));
    taken.write('[data-testid="list-name"]', 'country');
    taken.write('[data-cell="english"]', 'Oman');
    taken.save();
    expect(taken.host.querySelector('[role="alert"]')?.textContent).toContain('canvas.nameTaken');
  });

  it('starts with an invitation when there is no list', () => {
    const { mark, go } = open([]);
    mark('list-add')!.click();

    expect(go).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'new' } }));
  });
});
