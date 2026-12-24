import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TestList, listProviders, openedList, testAnswer } from '../../../testing/list';
import { ListToolsComponent } from './list-tools.component';

describe('ListToolsComponent', () => {
  function create(list: TestList = {}, embedded = false) {
    TestBed.configureTestingModule({ imports: [ListToolsComponent], providers: listProviders(list).providers });
    const query = openedList();
    query.take(testAnswer(list));
    query.fixed.set(embedded ? [{ field: 'account_ref', op: 'eq', value: 'a1' }] : []);
    const fixture = TestBed.createComponent(ListToolsComponent);
    fixture.componentRef.setInput('query', query);
    fixture.componentRef.setInput('embedded', embedded);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, files: [...el.querySelectorAll('[data-export]')].map(item => item.getAttribute('data-export')) };
  }

  it('starts changing the rows in the table', () => {
    const { fixture, el } = create();
    el.querySelector<HTMLElement>('[data-testid="grid-edit-toggle"]')!.click();
    expect(fixture.componentInstance.editing()).toBe(true);
    expect(el.querySelector('[data-bin-link]')?.getAttribute('href')).toBe('/xrm/bin/deal');
  });

  // negative: what somebody may not do is not offered.
  it('offers no change and no file to those who may do neither', () => {
    const { el, files } = create({ allowed: ['read'] });
    expect(el.querySelector('[data-testid="grid-edit-toggle"]')).toBeNull();
    expect(files).toEqual([]);
  });

  it('leads from a list inside a record to the same records on their own page', () => {
    const { el, files } = create({}, true);
    const link = new URL(el.querySelector('[data-testid="list-whole"]')!.getAttribute('href')!, 'http://localhost');
    expect(link.pathname).toBe('/xrm/entity/deal/list');
    expect(JSON.parse(link.searchParams.get('filters')!)).toEqual([{ field: 'account_ref', op: 'eq', value: 'a1' }]);
    expect(files).toEqual(['xlsx']);
  });
});
