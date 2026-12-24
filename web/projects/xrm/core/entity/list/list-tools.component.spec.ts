import { TestBed } from '@angular/core/testing';
import { MenuService } from '@attome/xrm/core/admin/data';
import { describe, expect, it } from 'vitest';
import { TestList, listProviders, openedList, testAnswer } from '../../../testing/list';
import { ListToolsComponent } from './list-tools.component';

describe('ListToolsComponent', () => {
  /** `offered`: the addresses this person's menu offers. */
  function create(list: TestList = {}, embedded = false, offered: string[] = ['/xrm/admin/migration']) {
    TestBed.configureTestingModule({ imports: [ListToolsComponent], providers: [
      ...listProviders(list).providers, { provide: MenuService, useValue: { offers: (address: string) => offered.includes(address) } },
    ] });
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

  it('leads to the import of a file into this record type, for those who may add records and have that page', () => {
    const link = (list?: TestList, embedded?: boolean, offered?: string[]) => {
      TestBed.resetTestingModule();
      return create(list, embedded, offered).el.querySelector('[data-import-link]')?.getAttribute('href');
    };
    expect(link()).toBe('/xrm/admin/migration?type=deal');
    expect([link({ allowed: ['read', 'update'] }), link({}, true), link({}, false, [])]).toEqual([undefined, undefined, undefined]);
  });

  it('leads from a list inside a record to the same records on their own page', () => {
    const { el, files } = create({}, true);
    const link = new URL(el.querySelector('[data-testid="list-whole"]')!.getAttribute('href')!, 'http://localhost');
    expect(link.pathname).toBe('/xrm/entity/deal/list');
    expect(JSON.parse(link.searchParams.get('filters')!)).toEqual([{ field: 'account_ref', op: 'eq', value: 'a1' }]);
    expect(files).toEqual(['xlsx']);
  });
});
