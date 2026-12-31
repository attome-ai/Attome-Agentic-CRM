import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { PageContext } from '@attome/xrm/core/page-runtime';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { gridItems, variantGroup, variantName } from '../products';
import type { CatalogueItem } from '../store.service';
import { StoreBasket, lineTotal } from './store-basket';
import { StoreCartComponent, StoreOrderStatusComponent, StoreProductDetailComponent, StoreProductGridComponent } from './store-blocks';
import { StoreCheckoutComponent, checkoutMissing, validCode } from './store-checkout.component';

const LAMP: CatalogueItem = {
  product_id: 'p1', name: 'Lamp', name_ar: 'مصباح', sku: 'LAMP-1', price: '100', currency: 'SAR',
  vat: '15.00', price_with_vat: '115.00', stock: 'low',
};
const CHAIR: CatalogueItem = { ...LAMP, product_id: 'p2', name: 'Chair', name_ar: 'كرسي', stock: 'sold_out' };
const SHIRT: CatalogueItem = { ...LAMP, product_id: 's', name: 'Shirt', name_ar: null, stock: 'in_stock' };
const SMALL: CatalogueItem = { ...SHIRT, product_id: 's-s', variant_of: 's', variant_label: 'Small' };
const LARGE: CatalogueItem = { ...SHIRT, product_id: 's-l', variant_of: 's', variant_label: 'Large', stock: 'sold_out' };

const BY_ROAD = {
  rate_id: 'r1', zone: 'Riyadh', method: 'flat', amount: '25', cod_fee: '10',
  paid_online: { shipping: '25.00', vat: '33.75', total: '258.75' },
  paid_on_delivery: { shipping: '35.00', vat: '35.25', total: '270.25' },
};
const PLACED = {
  order_id: 'o1', order_number: 'SO-7', currency: 'SAR', subtotal: '200.00', discount_total: '0.00', shipping: '25.00', vat: '33.75', total: '258.75',
  payment_url: null as string | null,
};

const plain = (element: Element | null | undefined) => element?.textContent?.replace(/\u00a0/g, ' ').trim() ?? '';

describe('store blocks (F8-T10)', () => {
  const answers = { confirm: () => of(PLACED) as unknown };
  const api = {
    get: vi.fn((path: string, _query?: Record<string, string>): unknown => {
      if (path.endsWith('/shop/guest/catalogue')) return of([LAMP, CHAIR, SHIRT, SMALL, LARGE]);
      if (path.endsWith('/shop/shipping')) return of([BY_ROAD]);
      return throwError(() => apiErrorOf(401, { error: 'unauthorized' }, null));
    }),
    post: vi.fn((path: string, _body?: unknown): unknown =>
      path.endsWith('/shop/guest/start') ? of({ checkout_id: 'k1', expires_at: '2026-11-03T10:10:00Z' }) : answers.confirm()),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    answers.confirm = () => of(PLACED);
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [...pageProviders(api), PageContext] });
    TestBed.inject(PageContext).site.set('shop');
  });

  async function render<T>(type: Type<T>, props: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(type);
    fixture.componentRef.setInput('node', { id: 'n1', type: 'custom', component: 'store.x', props });
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const root = fixture.nativeElement as HTMLElement;
    return {
      root, settle, cmp: fixture.componentInstance,
      press: async (selector: string) => {
        root.querySelector<HTMLElement>(selector)!.click();
        await settle();
      },
      write: async (selector: string, value: string, event = 'input') => {
        const field = root.querySelector<HTMLInputElement>(selector)!;
        field.value = value;
        field.dispatchEvent(new Event(event));
        await settle();
      },
    };
  }

  it('shows each product once with its price including VAT, and does not sell what is sold out', async () => {
    const { root, press } = await render(StoreProductGridComponent, { detail_page: 'store-product' });
    expect(api.get).toHaveBeenCalledWith('/shop/api/v1/shop/guest/catalogue');
    expect([...root.querySelectorAll('[data-product]')].map(card => card.getAttribute('data-product'))).toEqual(['p1', 'p2', 's']);
    const lamp = root.querySelector('[data-product="p1"]')!;
    expect(plain(lamp.querySelector('[data-price]'))).toBe('SAR 115');
    expect(plain(lamp.querySelector('[data-stock]'))).toBe('shop.stock.low');
    expect(lamp.querySelector('a')?.getAttribute('href')).toBe('/p/shop/store-product?product=p1');
    expect(root.querySelector<HTMLButtonElement>('[data-product="p2"] [data-add]')?.disabled).toBe(true);
    await press('[data-product="p1"] [data-add]');
    expect(TestBed.inject(StoreBasket).lines()).toEqual([{ product_id: 'p1', name: 'Lamp', quantity: 1, unit: '115.00', net: '100', currency: 'SAR' }]);
    expect(plain(lamp.querySelector('[data-held]'))).toBe('shop.held 1');
  });

  it('asks which one of a product with options goes into the basket', async () => {
    const { root, press } = await render(StoreProductGridComponent);
    await press('[data-product="s"] [data-choose]');
    const options = [...root.querySelectorAll<HTMLInputElement>('[data-variants] input')];
    expect(options.map(option => option.disabled)).toEqual([false, false, true]);
    options[1].click();
    options[1].dispatchEvent(new Event('change'));
    await press('xrm-product-detail [data-add]');
    expect(TestBed.inject(StoreBasket).lines().map(line => line.name)).toEqual(['Shirt (Small)']);
    expect(root.querySelector('xrm-product-detail')).toBeNull();
  });

  it('names products in Arabic for an Arabic reader', async () => {
    (TestBed.inject(LangService) as unknown as { isRtl: () => boolean }).isRtl = () => true;
    const { root } = await render(StoreProductGridComponent);
    expect(plain(root.querySelector('[data-product="p1"] h3'))).toBe('مصباح');
  });

  it('shows the product the page names, with the VAT in its price, and says when it is not on sale', async () => {
    const { root } = await render(StoreProductDetailComponent, { product_id: 'p1' });
    expect(plain(root.querySelector('[data-price]'))).toBe('SAR 115');
    expect(plain(root.querySelector('[data-vat]'))).toBe('shop.priceParts SAR 100 SAR 15');
    const gone = await render(StoreProductDetailComponent, { product_id: 'gone' });
    expect(gone.root.textContent).toContain('shop.noProduct');
  });

  it('adds the basket up with VAT, and keeps it for the browser tab', async () => {
    const basket = TestBed.inject(StoreBasket);
    basket.open('shop');
    basket.add(LAMP, 'Lamp', 2);
    const { root, press, write } = await render(StoreCartComponent);
    expect(plain(root.querySelector('[data-total]'))).toBe('shop.totalWithVatSAR 230.00');
    expect(JSON.parse(sessionStorage.getItem('attome-store:shop:basket')!)).toHaveLength(1);
    await write('[data-line="p1"] input', '3', 'change');
    expect(basket.held('p1')).toBe(3);
    // An emptied field is no wish to have it taken out.
    await write('[data-line="p1"] input', '', 'change');
    expect(basket.held('p1')).toBe(3);
    expect(root.querySelector<HTMLInputElement>('[data-line="p1"] input')?.value).toBe('3');
    await press('[data-line="p1"] [data-remove]');
    expect(root.textContent).toContain('shop.emptyBasket');
  });

  async function atTheCode() {
    const basket = TestBed.inject(StoreBasket);
    basket.open('shop');
    basket.add(LAMP, 'Lamp', 2);
    const page = await render(StoreCheckoutComponent);
    await page.write('#sb-phone', '٠٥٠ ١٢٣ ٤٥٦٧');
    await page.press('[data-send-code]');
    return { ...page, basket };
  }

  it('sends a code to the phone, and places no order without it', async () => {
    const { root, press, write, basket } = await atTheCode();
    expect(api.post).toHaveBeenCalledWith('/shop/api/v1/shop/guest/start', { phone: '050 123 4567', lines: [{ product_id: 'p1', quantity: '2' }], locale: 'en-GB' });
    expect(api.get).toHaveBeenCalledWith('/shop/api/v1/shop/shipping', { country: 'SA', city: undefined, total: '200' });
    await press('[data-place]');
    expect([...root.querySelectorAll('[data-missing]')].map(fault => fault.getAttribute('data-missing'))).toEqual(['code', 'name', 'address']);
    expect(api.post).toHaveBeenCalledOnce();
    await write('#sb-code', '123 456');
    await write('#sb-name', ' Sara Ali ');
    await write('#sb-address', 'King Fahd Rd');
    expect(root.querySelector('[data-missing]')).toBeNull();
    await press('[data-place]');
    expect(api.post).toHaveBeenLastCalledWith('/shop/api/v1/shop/guest/confirm', expect.objectContaining({
      checkout_id: 'k1', code: '123456', name: 'Sara Ali', shipping_rate_id: 'r1', country: 'SA', cash_on_delivery: false, coupon: null,
    }));
    expect(basket.lines()).toEqual([]);
    expect(plain(root.querySelector('[data-order-number]'))).toBe('SO-7');
    expect(plain(root.querySelector('[data-paying]'))).toContain('shop.payLater');
  });

  it('shows what the order comes to before it is placed, also when it is paid on delivery', async () => {
    const { root, press, write } = await atTheCode();
    expect(plain(root.querySelector('[data-total]'))).toBe('SAR 258.75');
    const cash = root.querySelector<HTMLInputElement>('[data-cash]')!;
    cash.click();
    cash.dispatchEvent(new Event('change'));
    await write('#sb-code', '123456');
    expect(plain(root.querySelector('[data-total]'))).toBe('SAR 270.25');
    expect(root.textContent?.replace(/\u00a0/g, ' ')).toContain('shop.checkout.cashFee SAR 10');
    await write('#sb-name', 'Sara');
    await write('#sb-address', 'King Fahd Rd');
    await press('[data-place]');
    expect(plain(root.querySelector('[data-paying]'))).toBe('shop.payOnDelivery SAR 258.75');
  });

  // regression: a basket changed after the code was sent ordered what was in it before.
  it('asks for a new code when the basket changed since', async () => {
    const { root, basket, settle } = await atTheCode();
    basket.set('p1', 5);
    await settle();
    expect(root.querySelector('#sb-code')).toBeNull();
    expect(root.textContent).toContain('shop.checkout.changed');
  });

  it('says when the code is wrong, and lets the guest try again', async () => {
    answers.confirm = () => throwError(() => apiErrorOf(401, { error: 'unauthorized' }, null));
    const { root, press, write } = await atTheCode();
    await write('#sb-code', '999999');
    await write('#sb-name', 'Sara');
    await write('#sb-address', 'King Fahd Rd');
    await press('[data-place]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('shop.checkout.wrongCode');
    expect(root.querySelector<HTMLButtonElement>('[data-place]')?.disabled).toBe(false);
  });

  it('shows a guest the order of this tab, and says when there is none', async () => {
    const none = await render(StoreOrderStatusComponent);
    expect(none.root.textContent).toContain('shop.noOrderHere');
    TestBed.inject(StoreBasket).placed({ ...PLACED, payment_url: 'https://pay.test/1' }, false);
    await none.settle();
    expect(none.root.textContent).not.toContain('shop.noOrderHere');
    expect(none.root.querySelector('[data-pay]')?.getAttribute('href')).toBe('https://pay.test/1');
  });
});

describe('what the shop works out itself (F8-T10)', () => {
  it('knows a code, and names what a checkout still lacks', () => {
    expect(['123456', '12 34 56', '١٢٣٤٥٦', '12345', '12a456'].map(validCode)).toEqual([true, true, true, false, false]);
    expect(Object.keys(checkoutMissing({ code: '', name: '', address: ' ', country: null, rate: null }))).toEqual(['code', 'name', 'address', 'country', 'rate']);
    expect(checkoutMissing({ code: '123456', name: 'Sara', address: 'Rd', country: 'SA', rate: 'r1' })).toEqual({});
  });

  it('adds amounts up exactly, each line to the decimals of its currency', () => {
    expect(lineTotal('0.1', 3, 2)).toBe('0.3');
    // A price may be finer than the currency: 100,000 at 0.045, and three at 0.3335 dinar.
    expect([lineTotal('0.045', 100_000, 2), lineTotal('0.3335', 3, 3)]).toEqual(['4500.00', '1.001']);
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    const basket = TestBed.inject(StoreBasket);
    const line = { product_id: 'a', name: 'A', quantity: 3, unit: '0.3335', net: '0.1', currency: 'BHD' };
    basket.lines.set([line, { ...line, product_id: 'b' }]);
    expect([basket.total(), basket.net()]).toEqual(['2.002', '0.6']);
  });

  it('shows the variants of a product together', () => {
    const items = [SHIRT, SMALL, LARGE, LAMP];
    expect(gridItems(items).map(item => item.product_id)).toEqual(['s', 'p1']);
    expect(variantGroup(items, SMALL).map(item => item.product_id)).toEqual(['s', 's-s', 's-l']);
    expect(variantGroup(items, LAMP)).toEqual([]);
    expect(variantName(LARGE, false)).toBe('Large');
    // A variant whose parent is not on sale shows on its own.
    expect(gridItems([SMALL]).map(item => item.product_id)).toEqual(['s-s']);
  });
});
