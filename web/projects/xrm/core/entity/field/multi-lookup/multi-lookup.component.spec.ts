import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { MultiLookupComponent, linksChanged } from './multi-lookup.component';

describe('linked records (A2-T5)', () => {
  it('another set is a change, the same set in another order is not', () => {
    expect(linksChanged(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(linksChanged(['a'], ['a', 'b'])).toBe(true);
    expect(linksChanged(['a', 'b'], ['a', 'c'])).toBe(true);
  });

  function setUp() {
    const entities = {
      listRelated: vi.fn(() => of({ items: [{ id: 't1' }, { id: 't2' }], total: 2, page: 1, page_size: 200 })),
      replaceRelated: vi.fn(() => of(undefined)),
    };
    TestBed.configureTestingModule({
      providers: [...pageProviders({ get: vi.fn(() => of({ items: [] })), post: vi.fn() }), { provide: EntityService, useValue: entities }],
    });
    const fixture = TestBed.createComponent(MultiLookupComponent);
    fixture.componentRef.setInput('entity', 'deal');
    fixture.componentRef.setInput('recordId', 'd1');
    fixture.componentRef.setInput('relationship', 'deal_tags');
    fixture.componentRef.setInput('otherEntity', 'tag');
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, entities };
  }

  it('shows the linked records by name', () => {
    const { el, entities } = setUp();
    expect(entities.listRelated).toHaveBeenCalledWith('deal', 'd1', 'deal_tags', 1, 200);
    expect([...el.querySelectorAll('.chip')].map(chip => chip.textContent?.trim())).toEqual(['name of t1', 'name of t2']);
  });

  it('saves the whole set in one call', () => {
    const { page, fixture, el, entities } = setUp();
    const save = el.querySelector<HTMLButtonElement>('[data-testid="multi-lookup-save"]');
    expect(save?.disabled).toBe(true);
    page.ids.set(['t2', 't3']);
    fixture.detectChanges();
    save?.click();
    expect(entities.replaceRelated).toHaveBeenCalledWith('deal', 'd1', 'deal_tags', ['t2', 't3']);
    expect(page.dirty()).toBe(false);
  });
});
