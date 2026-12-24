import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { ChangeFeedComponent } from './change-feed.component';

const change = (more: object) => ({ kind: 'metadata', occurred_at: '2026-09-22T10:00:00Z', action: 'upsert', name: 'account', reference: 'e1', ...more });
const PERSON_ID = '0198a000-0000-7000-8000-000000000001';

describe('ChangeFeedComponent', () => {
  let fixture: ComponentFixture<ChangeFeedComponent>;
  let get: ReturnType<typeof vi.fn>;
  const el = () => fixture.nativeElement as HTMLElement;
  /** What was asked of the change feed, newest question last. */
  const asked = () => get.mock.calls.filter(([path]) => path === '/api/v1/admin/changes').map(([, query]) => query as Record<string, string>);

  async function render(pages: Record<string, unknown>) {
    get = vi.fn((path: string, query?: Record<string, string>) => of(path === '/api/v1/admin/changes'
      ? pages[query?.['cursor'] ?? 'first'] : { items: [], fields: [], relationships: [] }));
    await TestBed.configureTestingModule({
      imports: [ChangeFeedComponent],
      providers: pageProviders({ get, getAllPages: vi.fn(() => of([])) }),
    }).compileComponents();
    fixture = TestBed.createComponent(ChangeFeedComponent);
    await settle();
  }

  async function settle() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  /** The cells of a row; a second line in one stands after a bar. */
  const cells = (row: number) => [...el().querySelectorAll(`tbody tr:nth-child(${row}) .cell-body`)]
    .map(cell => [...cell.children].map(part => part.textContent!.trim()).join(' | '));
  const pick = async (id: string, value: string) => {
    const field = el().querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
    field.value = value;
    field.dispatchEvent(new Event('change'));
    await settle();
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-22T12:00:00Z') });
  });

  it('says what was changed, what happened and who did it, and leads there', async () => {
    await render({ first: { total: 4, items: [
      change({ kind: 'dashboard', name: 'Sales', action: 'published', version: 3, actor_id: PERSON_ID, reference: 'd1' }),
      change({ kind: 'changeset', name: 'New fields', action: 'applied', changes: 12, reference: 'c1' }),
      change({ kind: 'metadata', action: 'delete' }),
      change({ kind: 'security', name: null, entity: 'user_account_mm_role', action: 'grant', actor_id: PERSON_ID, reference: PERSON_ID }),
    ] } });
    expect(cells(1).slice(1)).toEqual(['Sales | changeFeed.one.dashboard', 'Published | changeFeed.version 3', `name of ${PERSON_ID}`]);
    expect(el().querySelector('tbody tr:nth-child(1) a')?.getAttribute('href')).toBe('/xrm/dashboard/view?id=d1');
    expect(cells(2).slice(1)).toEqual(['New fields | changeFeed.one.changeset', 'Applied | changeFeed.changes 12 12', '—']);
    // What is gone leads nowhere.
    expect(cells(3)[2]).toBe('Deleted');
    expect(el().querySelector('tbody tr:nth-child(3) a')).toBeNull();
    expect(cells(4).slice(1, 3)).toEqual([`name of ${PERSON_ID} | changeFeed.one.security`, 'Access given']);
  });

  it('asks for the last 30 days, and at once again when the wishes change', async () => {
    await render({ first: { total: 1, items: [change({})] } });
    expect(asked().at(-1)).toEqual({ page_size: '50', from: '2026-08-23T00:00:00.000Z', to: '2026-09-23T00:00:00.000Z' });
    await pick('kind', 'security');
    await pick('from', '2026-09-01');
    expect(asked().at(-1)).toMatchObject({ kind: 'security', from: '2026-09-01T00:00:00.000Z' });
  });

  it('turns the pages over the same days, forth and back', async () => {
    const items = [change({})];
    await render({ first: { items, total: 120, next_cursor: 'two' }, two: { items, next_cursor: 'three' }, three: { items } });
    const turn = async (which: string) => { el().querySelector<HTMLButtonElement>(`[data-testid="pager-${which}"]`)!.click(); await settle(); };
    const days = asked().at(-1)!['to'];
    await turn('next');
    await turn('next');
    expect(asked().at(-1)).toMatchObject({ cursor: 'three', to: days });
    // The first page's total still stands.
    expect(el().querySelector('[data-testid="pager-range"]')?.textContent).toContain('120');
    await turn('previous');
    expect(asked().at(-1)).toMatchObject({ cursor: 'two' });
    await pick('kind', 'metadata');
    expect(asked().at(-1)!['cursor']).toBeUndefined();
  });

  it('says so when nothing was changed', async () => {
    await render({ first: { items: [], total: 0 } });
    expect(el().textContent).toContain('changeFeed.none');
  });
});
