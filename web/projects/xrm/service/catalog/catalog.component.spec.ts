import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { CatalogOffering, ServiceAdminService, itemCancellable } from '../services/service-admin.service';
import { CatalogComponent } from './catalog.component';

const LAPTOP: CatalogOffering = {
  id: 'o1', name: 'Laptop', description: 'A work laptop', category: 'it', category_ref: null,
  category_name: 'Hardware', default_priority: 'medium', requires_approval: true,
};
const BADGE: CatalogOffering = {
  id: 'o2', name: 'Badge', description: null, category: 'other', category_ref: null,
  category_name: null, default_priority: 'low', requires_approval: false,
};

describe('itemCancellable', () => {
  it('lets an item be cancelled only before it finishes', () => {
    expect(itemCancellable('awaiting_approval')).toBe(true);
    expect(itemCancellable('fulfilling')).toBe(true);
    expect(itemCancellable('fulfilled')).toBe(false);
    expect(itemCancellable('cancelled')).toBe(false);
  });
});

describe('CatalogComponent', () => {
  const svc = { searchCatalog: vi.fn(), placeOrder: vi.fn(), myOrders: vi.fn(), cancelOrderItem: vi.fn() };
  const confirm = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    svc.searchCatalog.mockReturnValue(of([LAPTOP, BADGE]));
    svc.placeOrder.mockReturnValue(of({ work_request_id: 'w1', reference: 'REQ-2026-00001', items: [] }));
    svc.myOrders.mockReturnValue(of([{
      work_request_id: 'w0', title: 'Laptop, Badge', reference: 'REQ-2026-00000', created_at: null,
      items: [
        { id: 'i1', offering_id: 'o1', offering_name: 'Laptop', quantity: 1, status: 'awaiting_approval' },
        { id: 'i2', offering_id: 'o2', offering_name: 'Badge', quantity: 1, status: 'fulfilled' },
      ],
    }]));
    svc.cancelOrderItem.mockReturnValue(of({}));
    TestBed.configureTestingModule({
      imports: [CatalogComponent],
      providers: [
        ...pageProviders({}, 'u1'),
        { provide: ServiceAdminService, useValue: svc },
        { provide: DialogService, useValue: { confirm } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  function render() {
    const fixture = TestBed.createComponent(CatalogComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, page: fixture.componentInstance, el, all: (id: string) => [...el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)] };
  }

  it('lists the catalog and searches as you type', () => {
    const { el, all } = render();
    expect(all('catalog-offering').length).toBe(2);
    const box = el.querySelector('[data-testid="catalog-search"]') as HTMLInputElement;
    box.value = 'إجازة';
    box.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    expect(svc.searchCatalog).toHaveBeenLastCalledWith('إجازة');
  });

  // regression: a service without a real category read "other".
  it('names a service\'s group and leaves out one that says nothing', () => {
    const [laptop, badge] = render().all('catalog-offering');
    expect(laptop.textContent).toContain('Hardware');
    expect(badge.textContent).not.toContain('other');
  });

  it('adds to the cart, merging a repeat, and places the order for the chosen person', () => {
    const { fixture, page, all } = render();
    const [laptop, badge] = all('catalog-add');
    laptop.click();
    laptop.click();
    badge.click();
    fixture.detectChanges();
    expect(all('cart-line').length).toBe(2);
    page.recipient.set('u2');
    all('place-order')[0].click();
    fixture.detectChanges();
    expect(svc.placeOrder).toHaveBeenCalledWith('u2', [{ offering: LAPTOP, quantity: 2 }, { offering: BADGE, quantity: 1 }]);
    expect(all('order-placed')[0].textContent).toContain('REQ-2026-00001');
    expect(all('cart-line').length).toBe(0);
  });

  it('orders for the person themselves when nobody was chosen', () => {
    const { fixture, page, all } = render();
    page.add(BADGE);
    fixture.detectChanges();
    all('place-order')[0].click();
    expect(svc.placeOrder).toHaveBeenCalledWith('u1', [{ offering: BADGE, quantity: 1 }]);
  });

  it('cancels only an unfinished item, and only when asked twice', async () => {
    const { all } = render();
    expect(all('cancel-item').length).toBe(1);
    confirm.mockResolvedValueOnce(false);
    all('cancel-item')[0].click();
    await Promise.resolve();
    expect(svc.cancelOrderItem).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(true);
    all('cancel-item')[0].click();
    await Promise.resolve();
    await Promise.resolve();
    expect(svc.cancelOrderItem).toHaveBeenCalledWith('i1');
  });
});
