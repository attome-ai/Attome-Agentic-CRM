import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { PortalPageData, portalFilters, schemaOf } from './portal-page-data';
import { type PortalEntityView, type PortalField, PortalSiteService } from './portal-site.service';

const field = (name: string, field_type = 'text', more: Partial<PortalField> = {}): PortalField =>
  ({ name, label: null, field_type, required: false, readable: true, writable: false, filterable: false, lookup_entity: null, options: null, ...more });

const DEAL: PortalEntityView = {
  entity: 'deal_registration', label: 'Deal', primary_name: 'customer_name', can_create: true,
  fields: [
    field('customer_name', 'text', { label: 'Customer', filterable: true }),
    field('amount', 'currency'), field('amount_currency'),
    field('product_ref', 'lookup', { lookup_entity: 'product' }),
    field('internal_ref', 'lookup'),
    field('proof', 'file'),
    field('secret_note', 'text', { readable: false, writable: true }),
  ],
};
const PRODUCT: PortalEntityView = { entity: 'product', label: 'Product', primary_name: 'name', can_create: false, fields: [field('name')] };
const record = (id: string, data: Record<string, unknown>) => ({ id, row_version: 1, created_at: '2026-12-01T10:00:00Z', data });

describe('portalFilters', () => {
  it('turns a binding into portal filters, equality only', () => {
    expect(portalFilters({ entity: 'case_message', related_by: 'case_ref' }, 'c1')).toEqual({ case_ref: 'c1' });
    expect(portalFilters({ entity: 'service_ticket', where: [{ field: 'status', op: 'eq', value: 'open' }] }, null)).toEqual({ status: 'open' });
    expect(portalFilters({ entity: 'x', where: [{ field: 's', op: 'in', value: ['a'] }] }, null)).toBeNull();
    expect(portalFilters({ entity: 'x', related_by: 'r' }, null)).toBeNull();
  });
});

describe('schemaOf', () => {
  it('names the type and its fields, and leaves out what says nothing to a person', () => {
    const schema = schemaOf(DEAL);
    expect(schema.plural_name).toBe('Deal');
    // Without the currency beside an amount, a link nobody can name, a file, and what may only be written.
    expect(schema.fields.map(each => [each.name, each.display_name])).toEqual([['customer_name', 'Customer'], ['amount', 'Amount'], ['product_ref', 'Product']]);
  });
});

describe('PortalPageData', () => {
  const get = vi.fn((path: string, query?: Record<string, string>): unknown => {
    const at = path.replace('/acme/api/v1/', '');
    if (at === 'metadata/deal_registration') return of(DEAL);
    if (at === 'metadata/product') return of(PRODUCT);
    if (at === 'records/product') return of({ items: [record('p1', { name: 'Lamp' })], total: 1, page: 1, page_size: 100 });
    if (at === 'records/product/p9') return of(record('p9', { name: 'Old lamp' }));
    if (at === 'records/deal_registration') {
      return of({ items: [record('d1', { customer_name: 'Najd', amount: '900.0000', amount_currency: 'KWD', product_ref: 'p1' }), record('d2', { product_ref: 'p9' }), record('d3', { product_ref: 'gone' })], total: 40, page: Number(query?.['page']), page_size: 25 });
    }
    return throwError(() => apiErrorOf(404, { error: 'not_found', message: 'not found' }, null));
  });
  let data: PortalPageData;

  beforeEach(() => {
    get.mockClear();
    TestBed.configureTestingModule({ providers: [...pageProviders({ get }), PortalPageData] });
    TestBed.inject(PortalSiteService).keyword.set('acme');
    data = TestBed.inject(PortalPageData);
  });

  it('gives a list its rows with the names of what they link to, asking for each type once', async () => {
    const rows = await firstValueFrom(data.rows({ entity: 'deal_registration', where: [{ field: 'customer_name', op: 'eq', value: 'Najd' }] }, null, { page: 2, size: 50 }));
    expect(get).toHaveBeenCalledWith('/acme/api/v1/records/deal_registration', { page: '2', page_size: '50', customer_name: 'Najd' });
    expect(rows).toMatchObject({ total: 40, size: 25, entity: 'deal_registration' });
    expect(rows.columns.map(column => [column.name, column.is_visible, column.is_sortable])).toEqual([
      ['customer_name', true, true], ['amount', true, false], ['product_ref', true, false], ['created_at', false, false]]);
    // The amount keeps its currency beside it; the third product is not this person's to read.
    expect(rows.records[0]).toMatchObject({ amount_currency: 'KWD', __lookups: { product_ref: { name: 'Lamp' } } });
    expect(rows.records.map(row => (row['__lookups'] as Record<string, { name: string }>)['product_ref']?.name)).toEqual(['Lamp', 'Old lamp', undefined]);

    await firstValueFrom(data.rows({ entity: 'deal_registration' }, null));
    expect(get.mock.calls.filter(([path]) => path.endsWith('/metadata/deal_registration'))).toHaveLength(1);
    expect(get.mock.calls.filter(([path]) => path.endsWith('/records/product'))).toHaveLength(1);
  });

  it('asks for the latest first only by a field the portal can order by', async () => {
    await firstValueFrom(data.rows({ entity: 'deal_registration' }, null, { latest: 'amount' }));
    await firstValueFrom(data.rows({ entity: 'deal_registration' }, null, { latest: 'customer_name' }));
    const asked = get.mock.calls.filter(([path]) => path.endsWith('/records/deal_registration')).map(([, query]) => query?.['order_by']);
    expect(asked).toEqual([undefined, 'customer_name']);
  });

  it('shows nothing for what a portal has no way to ask', async () => {
    expect((await firstValueFrom(data.rows({ query: 'q-1' }, null))).records).toEqual([]);
    expect((await firstValueFrom(data.rows({ entity: 'deal_registration', where: [{ field: 'amount', op: 'gt', value: 5 }] }, null))).records).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps a page inside its portal, and starts no flow for a customer', async () => {
    expect(data.route('/p/-/portal-case/{id}')).toBe('/p/acme/portal-case/{id}');
    expect(data.inApp).toBe(false);
    await expect(firstValueFrom(data.startFlow())).rejects.toMatchObject({ status: 403 });
  });

  it('offers the records a link may name, by name', async () => {
    expect(await firstValueFrom(data.choices('product'))).toEqual([{ id: 'p1', name: 'Lamp' }]);
  });
});
