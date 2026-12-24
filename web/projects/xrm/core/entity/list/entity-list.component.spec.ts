import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, testView } from '../../../testing/list';
import { EntityListComponent } from './entity-list.component';

describe('EntityListComponent, a list inside a record', () => {
  function create(list: TestList, inputs: Record<string, unknown> = {}) {
    const { asked, providers } = listProviders(list);
    TestBed.configureTestingModule({ imports: [EntityListComponent], providers });
    const fixture = TestBed.createComponent(EntityListComponent);
    for (const [name, value] of Object.entries({ entityName: 'deal', fixedFilters: [{ field: 'account_ref', op: 'eq', value: 'a1' }], ...inputs })) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    fixture.detectChanges();
    return { fixture, asked, el: fixture.nativeElement as HTMLElement };
  }

  // regression: it first read every record of the type, then those of the record it stands in.
  it('asks only for the records of the one it stands in', () => {
    const { asked } = create({ views: [testView({ id: 'all' }), testView({ id: 'in', name: 'Deals (Related)', is_default: false })], rows: [{ id: 'r1', name: 'A' }] });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0][0]).toMatchObject({ entity: 'deal', view: 'in', filters: [{ field: 'account_ref', op: 'eq', value: 'a1' }] });
  });

  it('has a search only when there is more than it shows', () => {
    expect(create({ rows: [{ id: 'r1', name: 'A' }] }).el.querySelector('[data-testid="list-search"]')).toBeNull();
    TestBed.resetTestingModule();
    expect(create({ rows: [{ id: 'r1', name: 'A' }], total: 80 }).el.querySelector('[data-testid="list-search"]')).not.toBeNull();
  });

  it('offers "Add" to those who may add', () => {
    const { fixture, el } = create({}, { allowCreate: true });
    const added = vi.fn();
    fixture.componentInstance.newClick.subscribe(added);
    el.querySelector<HTMLElement>('[data-testid="list-add"]')!.click();
    expect(added).toHaveBeenCalledTimes(1);
    TestBed.resetTestingModule();
    expect(create({ allowed: ['read'] }, { allowCreate: true }).el.querySelector('[data-testid="list-add"]')).toBeNull();
  });

  it('says why it could not be read', () => {
    expect(create({ views: [] }).el.textContent).toContain('recordList.noViews');
  });
});
