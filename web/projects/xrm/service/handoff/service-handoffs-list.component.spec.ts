import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ServiceHandoffsListComponent } from './service-handoffs-list.component';
import type { ServiceHandoff } from './service-handoff.service';

const H1: ServiceHandoff = {
  id: 'h1', ticket_id: 't1', from_kind: 'agent', from_ref: 'a1', to_kind: 'queue', to_ref: 'q1',
  summary: 'Billing dispute', reasoning: 'Needs finance', agent_session_ref: 's1', status: 'pending',
  created_at: '2027-03-01T08:00:00Z', accepted_at: null, returned_at: null, row_version: 1,
};
const H2: ServiceHandoff = {
  ...H1, id: 'h2', ticket_id: 't2', from_kind: 'user', from_ref: 'u9', to_kind: 'user', to_ref: 'u1',
  summary: 'Follow-up call', reasoning: 'The account manager is away', agent_session_ref: null, created_at: '2027-03-01T09:00:00Z', row_version: 4,
};

describe('ServiceHandoffsListComponent (AI7-T6)', () => {
  function create(items: ServiceHandoff[], post = vi.fn((_: string, __: unknown, ___?: unknown) => of(items[0]))) {
    const get = vi.fn((_: string) => of({ items, total: items.length, page: 1, page_size: 100 }));
    TestBed.configureTestingModule({ imports: [ServiceHandoffsListComponent], providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(ServiceHandoffsListComponent);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, get, post };
  }

  it('lists what waits, the longest first, with who handed it over and the way to the ticket', () => {
    const { el, get } = create([H2, H1]);
    expect(get).toHaveBeenCalledWith('/api/v1/service/handoffs?page=1&page_size=100');
    const rows = [...el.querySelectorAll('tbody tr')];
    expect(rows.map(row => row.querySelector('a')?.textContent?.trim())).toEqual(['Billing dispute', 'Follow-up call']);
    expect(rows[0].textContent).toContain('name of a1');
    expect(rows[0].querySelector('a')?.getAttribute('href')).toContain('id=t1');
  });

  it('takes one on the version that was read, and says so', () => {
    const { fixture, el, get, post } = create([H2]);
    el.querySelector<HTMLButtonElement>('tbody button')!.click();
    fixture.detectChanges();
    expect(post).toHaveBeenCalledWith('/api/v1/service/handoffs/h2/accept', {}, { ifMatch: 4 });
    expect(get).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Follow-up call');
  });

  it('keeps the list when it could not be taken, and says when nothing waits', () => {
    const { fixture, el } = create([H2], vi.fn(() => throwError(() => ({ kind: 'conflict', status: 409, message: 'taken' }))));
    el.querySelector<HTMLButtonElement>('tbody button')!.click();
    fixture.detectChanges();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    expect(el.querySelectorAll('tbody tr').length).toBe(1);
    TestBed.resetTestingModule();
    expect(create([]).el.textContent).toContain('serviceHandoff.none');
  });
});
