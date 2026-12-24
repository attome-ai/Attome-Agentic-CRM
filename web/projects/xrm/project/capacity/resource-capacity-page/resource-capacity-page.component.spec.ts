import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { ResourceCapacityPageComponent, loadTone } from './resource-capacity-page.component';

const person = (id: string, name: string, booked: number, hours = 40) => ({
  resource_id: id, resource_name: name, capacity_hours: hours, allocated_hours: booked, actual_hours: 0,
  utilization_pct: hours ? (booked / hours) * 100 : 0, over_allocated: booked > hours,
});

describe('loadTone', () => {
  it('is a status, not a scale', () => {
    const at = (booked: number) => loadTone(person('u', 'U', booked));
    expect([at(50), at(40), at(34), at(33), at(20), at(19)]).toEqual(['danger', 'warning', 'warning', 'good', 'good', null]);
  });
});

describe('ResourceCapacityPageComponent (M72)', () => {
  let api: { get: ReturnType<typeof vi.fn> };
  let groups: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    api = { get: vi.fn((_: string, query: Record<string, string>) => of({
      items: [person('u-huda', 'Huda', query['from'] === '2026-10-25' ? 44 : 20), person('u-omar', 'Omar', 0, 0)], total: 2, page: 1, page_size: 50,
    })) };
    groups = vi.fn(() => of([{ keys: { skill: 'Welding' }, values: { people: 2 } }, { keys: { skill: 'Arabic' }, values: { people: 5 } }]));
    TestBed.configureTestingModule({
      imports: [ResourceCapacityPageComponent],
      providers: [...pageProviders(api), { provide: QueryService, useValue: { groups } }, { provide: EntityService, useValue: {} }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(ResourceCapacityPageComponent);
    fixture.componentRef.setInput('start', '2026-10-28');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return { fixture, root, page: fixture.componentInstance, cells: (id: string) => [...root.querySelectorAll<HTMLElement>(`[data-person="${id}"] td`)] };
  }

  it('asks for six weeks from the Sunday, and shows each week with its hours', () => {
    const { cells } = render();
    expect(api.get.mock.calls.map(c => [c[1].from, c[1].to])).toEqual([
      ['2026-10-25', '2026-10-31'], ['2026-11-01', '2026-11-07'], ['2026-11-08', '2026-11-14'],
      ['2026-11-15', '2026-11-21'], ['2026-11-22', '2026-11-28'], ['2026-11-29', '2026-12-05'],
    ]);
    const [first, second] = cells('u-huda');
    expect(first.textContent).toContain('110%');
    expect(first.textContent).toContain('resourceCapacity.hours 44 40');
    expect([first.dataset['tone'], second.dataset['tone']]).toEqual(['danger', 'good']);
  });

  // regression: a week nobody works said "No data" in every cell.
  it('leaves a week without working hours empty', () => {
    const { cells } = render();
    expect(cells('u-omar').map(c => c.textContent?.trim())).toEqual(['', '', '', '', '', '']);
  });

  it('offers the skills people have, and starts from the first page again', () => {
    const { fixture, root, page } = render();
    const skill = root.querySelector<HTMLSelectElement>('[data-testid="rc-skill"]')!;
    expect([...skill.options].map(o => o.value)).toEqual(['', 'Arabic', 'Welding']);
    page.page.set(2);
    page.narrow({ skill: 'Arabic' });
    fixture.detectChanges();
    expect(api.get.mock.calls.at(-1)![1]).toMatchObject({ skill: 'Arabic', page: '1' });
  });

  it('works without the right to read skills, and says so when it cannot load', () => {
    groups.mockReturnValue(throwError(() => ({ status: 403 })));
    api.get.mockReturnValue(throwError(() => ({ status: 500 })));
    const { root } = render();
    expect(root.querySelector('[data-testid="rc-skill"]')).toBeNull();
    expect(root.textContent).toContain('words for the error');
  });
});
