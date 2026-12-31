import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { parseQuickOrder } from './quick-order';
import { StoreComponent } from './store.component';
import type { Cart, CatalogueItem } from './store.service';

const WIDGET: CatalogueItem = { product_id: 'p1', name: 'Widget', name_ar: 'قطعة', sku: 'WID-1', price: '100', currency: 'SAR' };
const EMPTY: Cart = { cart_id: null, currency: 'SAR', lines: [], total: '0', can_check_out: false };
const holding = (quantity: number): Cart => (quantity ? {
  cart_id: 'c1', currency: 'SAR', total: String(quantity * 100), can_check_out: true,
  lines: [{ product_id: 'p1', name: 'Widget', name_ar: 'قطعة', quantity: String(quantity), unit_price: '100', line_total: String(quantity * 100) }],
} : EMPTY);

/** A shop whose basket holds what is put into it. */
function shop(over: { cart?: () => unknown } = {}, held = 0) {
  let cart = holding(held);
  const get = vi.fn((path: string, query?: Record<string, string>): unknown => {
    const at = path.replace('/acme/api/v1/', '');
    if (at === 'shop/cart') return over.cart?.() ?? of(cart);
    if (at === 'shop/catalogue') return of(query?.['search'] === 'NOPE' ? [] : [WIDGET]);
    if (at === 'shop/orders') return of([{ id: 'o1', name: 'Portal order', order_number: 'SO-7', status: 'draft', currency: 'SAR', grand_total: '300.00', ordered_on: '2026-12-01' }]);
    if (at === 'fulfilment/orders/o1') return of({ order_id: 'o1', lines: [] });
    return throwError(() => apiErrorOf(404, { error: 'not_found' }, null));
  });
  const put = vi.fn((path: string, body: { quantity: string }): unknown => {
    cart = holding(Number(body.quantity));
    return path.endsWith('/p1') ? of(cart) : throwError(() => apiErrorOf(404, { error: 'not_found' }, null));
  });
  const post = vi.fn(() => of({ order_id: 'o1', total: '300.00', needs_approval: true }));
  return { get, put, post };
}

async function open(api = shop(), url = '/shop', arabic = false) {
  TestBed.configureTestingModule({
    providers: [...pageProviders(api), provideRouter([{ path: 'shop', component: StoreComponent, data: { keyword: 'acme' } }], withComponentInputBinding())],
  });
  if (arabic) (TestBed.inject(LangService) as unknown as { isRtl: () => boolean }).isRtl = () => true;
  const harness = await RouterTestingHarness.create();
  const page = await harness.navigateByUrl(url, StoreComponent);
  const root = harness.fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  await settle();
  return {
    ...api, page, root, settle, address: () => TestBed.inject(Router).url,
    see: (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    press: async (selector: string) => {
      root.querySelector<HTMLElement>(selector)!.click();
      await settle();
      await settle();
    },
  };
}

describe('StoreComponent (F7-T2)', () => {
  it('shows the products of the member’s account with their price and code, and puts one into the basket', async () => {
    const { root, get, put, press, see } = await open();
    expect(get).toHaveBeenCalledWith('/acme/api/v1/shop/catalogue');
    const card = root.querySelector('[data-product="p1"]')!;
    expect(card.textContent).toContain('Widget');
    expect(card.textContent).toContain('WID-1');
    expect(card.querySelector('[data-price]')?.textContent?.replace(/\u00a0/g, ' ')).toBe('SAR 100');
    await press('[data-product="p1"] [data-add]');
    await press('[data-product="p1"] [data-add]');
    // regression: every product added again ordered one of it, whatever was in the basket.
    expect(put.mock.calls.map(([path, body]) => [path, body])).toEqual([
      ['/acme/api/v1/shop/cart/lines/p1', { quantity: '1' }], ['/acme/api/v1/shop/cart/lines/p1', { quantity: '2' }],
    ]);
    expect(card.querySelector('[data-held]')?.textContent).toBe('shop.held 2');
    expect(see('ps-tab-cart')?.querySelector('.count')?.textContent).toBe('2');
  });

  it('names the products in Arabic for an Arabic reader', async () => {
    const { root } = await open(shop(), '/shop', true);
    expect(root.querySelector('[data-product="p1"] h3')?.textContent?.trim()).toBe('قطعة');
  });

  it('places the order of the basket, and says when it waits for an approval', async () => {
    const { address, post, press, root, see } = await open(shop({}, 3), '/shop?tab=cart');
    expect(see('ps-cart')?.textContent).toContain('Widget');
    expect(see('ps-cart')?.querySelector('[data-total]')?.textContent?.replace(/\u00a0/g, ' ')).toContain('SAR 300.00');
    await press('[data-testid="ps-checkout"]');
    expect(post).toHaveBeenCalledWith('/acme/api/v1/shop/cart/checkout', {});
    expect(address()).toBe('/shop?tab=orders');
    expect(see('ps-notice')?.textContent).toContain('shop.waits');
    expect(see('shop-orders')?.textContent).toContain('SO-7');
    expect(see('shop-orders')?.textContent).toContain('shop.states.draft');
    await press('[data-follow]');
    expect(root.querySelector('base-modal')?.textContent).toContain('shop.notSent');
  });

  it('takes a line out of the basket, or changes how many', async () => {
    const { put, press, root, settle } = await open(shop({}, 3), '/shop?tab=cart');
    const many = root.querySelector<HTMLInputElement>('[data-line="p1"] input')!;
    many.value = '5';
    many.dispatchEvent(new Event('change'));
    await settle();
    expect(put).toHaveBeenLastCalledWith('/acme/api/v1/shop/cart/lines/p1', { quantity: '5' });
    await press('[data-line="p1"] [data-remove]');
    expect(put).toHaveBeenLastCalledWith('/acme/api/v1/shop/cart/lines/p1', { quantity: '0' });
    expect(root.textContent).toContain('shop.emptyBasket');
  });

  /** Types how many of the first product there should be, and leaves the field. */
  const type = (root: HTMLElement, text: string) => {
    const many = root.querySelector<HTMLInputElement>('[data-line="p1"] input')!;
    many.value = text;
    many.dispatchEvent(new Event('change'));
    return many;
  };

  // regression: "Place order" right after a new quantity ordered the old one.
  it('orders only once a quantity that was just typed is in the basket', async () => {
    const api = shop({}, 3);
    const onItsWay = new Subject<Cart>();
    api.put.mockReturnValueOnce(onItsWay);
    const { post, root, press, settle } = await open(api, '/shop?tab=cart');
    type(root, '50');
    await press('[data-testid="ps-checkout"]');
    expect(post).not.toHaveBeenCalled();
    onItsWay.next(holding(50));
    onItsWay.complete();
    await settle();
    expect(post).toHaveBeenCalledOnce();
  });

  // negative: when the new quantity is refused, nothing is ordered, and the field shows what the basket holds.
  it('orders nothing when the quantity before it was refused', async () => {
    const api = shop({}, 3);
    const onItsWay = new Subject<Cart>();
    api.put.mockReturnValueOnce(onItsWay);
    const { post, root, press, see, settle } = await open(api, '/shop?tab=cart');
    const many = type(root, '50');
    await press('[data-testid="ps-checkout"]');
    onItsWay.error(apiErrorOf(422, { error: 'validation_error', message: 'Too many' }, null));
    await settle();
    expect(post).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
    expect(many.value).toBe('3');
    await press('[data-testid="ps-checkout"]');
    expect(post).toHaveBeenCalledOnce();
    expect(see('ps-notice')).not.toBeNull();
  });

  // regression: a product added before the basket was read replaced what it held.
  it('adds to what the basket holds, also before it was read', async () => {
    const reading = new Subject<Cart>();
    const { put, press, settle } = await open(shop({ cart: () => reading }));
    await press('[data-product="p1"] [data-add]');
    expect(put).not.toHaveBeenCalled();
    reading.next(holding(5));
    reading.complete();
    await settle();
    expect(put).toHaveBeenCalledExactlyOnceWith('/acme/api/v1/shop/cart/lines/p1', { quantity: '6' });
  });

  // regression: a basket that could not be read kept on loading for ever.
  it('offers to read the basket again when that went wrong', async () => {
    let down = true;
    const broken = shop({ cart: () => (down ? throwError(() => apiErrorOf(500, { error: 'internal_error' }, null)) : undefined) }, 2);
    const { press, root, see } = await open(broken, '/shop?tab=cart');
    expect(see('message-error')?.textContent).toContain('words for the error');
    down = false;
    await press('[data-testid="try-again"]');
    expect(root.querySelector<HTMLInputElement>('[data-line="p1"] input')?.value).toBe('2');
  });

  // regression: a quick order said that everything was in the basket, whatever the server had refused.
  it('keeps the lines of a quick order that the server refused, and says why', async () => {
    const { put, press, root, see, settle } = await open(shop(), '/shop?tab=quick');
    put.mockReturnValueOnce(throwError(() => apiErrorOf(422, { error: 'validation_error', message: 'The basket is full' }, null)));
    const field = root.querySelector<HTMLTextAreaElement>('#ps-quick')!;
    field.value = 'WID-1 3';
    field.dispatchEvent(new Event('input'));
    await settle();
    await press('form button[type="submit"]');
    expect(field.value).toBe('WID-1 3');
    expect(see('ps-quick-fault')?.textContent).toBe('words for the error');
    expect(see('ps-notice')).toBeNull();
  });

  // regression: a quick order replaced what the basket held, and its codes were gone when one was wrong.
  it('adds a quick order to the basket and keeps the codes that are not on sale', async () => {
    const { put, press, root, see, settle } = await open(shop({}, 2), '/shop?tab=quick');
    const field = root.querySelector<HTMLTextAreaElement>('#ps-quick')!;
    const write = async (text: string) => {
      field.value = text;
      field.dispatchEvent(new Event('input'));
      await settle();
    };
    await write('WID-1 three');
    await press('form button[type="submit"]');
    expect(see('ps-quick-fault')?.textContent).toBe('shop.quick.badLine WID-1 three');
    expect(put).not.toHaveBeenCalled();
    await write('wid-1 3\nNOPE 2');
    await press('form button[type="submit"]');
    expect(put).toHaveBeenCalledWith('/acme/api/v1/shop/cart/lines/p1', { quantity: '5' });
    expect(see('ps-quick-fault')?.textContent).toBe('shop.quick.notFound NOPE');
    expect(field.value).toBe('NOPE 2');
    expect(see('ps-notice')?.textContent).toContain('shop.quick.added');
  });

  it('says when the shop is not open to somebody, and asks whoever is signed out to sign in', async () => {
    const closed = await open(shop({ cart: () => throwError(() => apiErrorOf(404, { error: 'not_found' }, null)) }));
    expect(closed.see('ps-closed')?.textContent).toContain('shop.closed');
    expect(closed.root.querySelector('[role="tablist"]')).toBeNull();
    TestBed.resetTestingModule();
    let ended = false;
    const out = await open(shop({ cart: () => (ended ? throwError(() => apiErrorOf(401, { error: 'unauthorized' }, null)) : undefined) }));
    const left = vi.fn();
    out.page.signedOut.subscribe(left);
    ended = true;
    out.put.mockReturnValueOnce(throwError(() => apiErrorOf(401, { error: 'unauthorized' }, null)));
    await out.press('[data-product="p1"] [data-add]');
    expect(left).toHaveBeenCalledOnce();
  });
});

describe('parseQuickOrder (F7-T2)', () => {
  it('reads a code and a quantity from each line, 1 by default, in either digits', () => {
    expect(parseQuickOrder('A-1 2\n\nB-2\nC-3,4\nD-4 ١٢\na-1 1')).toEqual({
      lines: [{ sku: 'A-1', quantity: 3 }, { sku: 'B-2', quantity: 1 }, { sku: 'C-3', quantity: 4 }, { sku: 'D-4', quantity: 12 }],
      bad: null,
    });
  });

  it('names the first line that is neither', () => {
    expect(parseQuickOrder('A-1 two').bad).toBe('A-1 two');
    expect(parseQuickOrder('A-1 -1').bad).toBe('A-1 -1');
    expect(parseQuickOrder('A-1 1 2').bad).toBe('A-1 1 2');
  });
});
