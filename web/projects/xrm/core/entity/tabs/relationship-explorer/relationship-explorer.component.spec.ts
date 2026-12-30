import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { GraphEdge, RelationshipExplorerComponent, connectedTo, pathSteps, ringLayout } from './relationship-explorer.component';

const edge = (from: [string, string], to: [string, string], type: string): GraphEdge => ({
  from_entity: from[0], from_id: from[1], to_entity: to[0], to_id: to[1], edge_type: type,
});
const ME = { entity: 'contact', id: 'c1' };
const EDGES = [
  edge(['contact', 'c1'], ['account', 'a1'], 'lookup:account_ref'),
  edge(['case', 'k1'], ['contact', 'c1'], 'lookup:contact_ref'),
  edge(['case', 'k1'], ['contact', 'c1'], 'lookup:reported_by'),
  edge(['contact', 'c1'], ['event', 'e1'], 'relationship:attends'),
];

describe('relationship explorer (A7-T5)', () => {
  it('lays the ring out evenly from the top', () => {
    const points = ringLayout(4, 100, 180, 180);
    expect(points[0]).toEqual({ x: 180, y: 80 });
    expect(points[2]).toEqual({ x: 180, y: 280 });
  });

  it('reads a path record by record, with the field that leads on', () => {
    const steps = pathSteps([
      edge(['contact', 'c1'], ['account', 'a1'], 'lookup:account_ref'),
      edge(['opportunity', 'o1'], ['account', 'a1'], 'lookup:customer_ref'),
    ], ME);
    expect(steps).toEqual([
      { entity: 'contact', id: 'c1', via: { entity: 'contact', field: 'account_ref' } },
      { entity: 'account', id: 'a1', via: { entity: 'opportunity', field: 'customer_ref' } },
      { entity: 'opportunity', id: 'o1', via: null },
    ]);
  });

  it('groups what is connected by type and names every field between them once per record', () => {
    expect(connectedTo(EDGES, ME)).toEqual([
      { entity: 'account', records: [{ id: 'a1', through: [{ entity: 'contact', field: 'account_ref' }] }] },
      { entity: 'case', records: [{ id: 'k1', through: [{ entity: 'case', field: 'contact_ref' }, { entity: 'case', field: 'reported_by' }] }] },
      { entity: 'event', records: [{ id: 'e1', through: [{ entity: 'contact', field: 'attends' }] }] },
    ]);
    // A relationship that is changed in its own list is not listed twice.
    expect(connectedTo(EDGES, ME, new Set(['attends'])).map(group => group.entity)).toEqual(['account', 'case']);
  });

  function setUp(post = vi.fn((url: string, _body?: unknown) => url.endsWith('/traverse')
    ? of({ nodes: { items: [], total: 3, page: 1, page_size: 100 }, edges: EDGES, truncated: false })
    : of({ paths: [[EDGES[0]]], truncated: false }))) {
    TestBed.configureTestingModule({
      imports: [RelationshipExplorerComponent],
      providers: [
        ...pageProviders({ post }),
        {
          provide: EntityService,
          useValue: {
            getSchema: () => of({ id: 'x', name: 'Contact', plural_name: 'Contacts', fields: [], relationships: [{ name: 'attends', label: 'Events', other_entity: 'event', cascade: 'orphan' }] }),
            listRelated: () => of({ items: [{ id: 'e1' }], total: 1, page: 1, page_size: 200 }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(RelationshipExplorerComponent);
    fixture.componentRef.setInput('entityName', 'contact');
    fixture.componentRef.setInput('recordId', 'c1');
    fixture.detectChanges();
    return { fixture, cmp: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, post };
  }

  it('does not say that nothing is connected when it could not read what may be', () => {
    const post = vi.fn(() => of({ nodes: { items: [], total: 0, page: 1, page_size: 100 }, edges: [], truncated: false }));
    TestBed.configureTestingModule({ providers: [...pageProviders({ post }), { provide: EntityService, useValue: { getSchema: () => throwError(() => ({ kind: 'internal', message: 'down' })) } }] });
    const fixture = TestBed.createComponent(RelationshipExplorerComponent);
    fixture.componentRef.setInput('entityName', 'contact');
    fixture.componentRef.setInput('recordId', 'c1');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="message-error"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="message-empty"]')).toBeNull();
  });

  // regression: connected records were codes ("lookup", "account_ref") and ids, and a many-to-many link showed nowhere on a record.
  it('lists names by type, the changeable links first', () => {
    const { el } = setUp();
    expect([...el.querySelectorAll('section h2')].map(h => h.textContent?.trim())[0]).toBe('Events');
    expect(el.querySelector('[data-relationship="attends"]')?.textContent).toContain('name of e1');
    expect([...el.querySelectorAll('[data-group]')].map(g => g.getAttribute('data-group'))).toEqual(['account', 'case']);
    expect(el.querySelector('[data-group="account"] a')?.getAttribute('href')).toBe('/xrm/entity/account/form?id=a1');
  });

  it('draws the record and what it is directly connected to', () => {
    const { cmp, fixture, el } = setUp();
    (el.querySelector('[data-testid="rx-drawing"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(cmp.ring().map(n => n.entity)).toEqual(['account', 'case', 'event']);
    expect(el.querySelectorAll('[data-testid="rx-diagram"] a').length).toBe(3);
  });

  it('finds how the record is connected to another one', () => {
    const { cmp, fixture, el, post } = setUp();
    cmp.findPaths({ entity: 'account', id: 'a1' });
    fixture.detectChanges();
    expect(post).toHaveBeenLastCalledWith('/api/v1/graph/paths', { from: ME, to: { entity: 'account', id: 'a1' } });
    expect(el.querySelectorAll('[data-testid="rx-path"]').length).toBe(1);
    expect(el.querySelector('[data-testid="rx-path"]')?.textContent).toContain('name of a1');
  });

  it('says why nothing can be shown', () => {
    const { el } = setUp(vi.fn(() => throwError(() => ({ status: 500 }))) as never);
    expect(el.textContent).toContain('words for the error');
  });
});
