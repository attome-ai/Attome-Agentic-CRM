import { TestBed } from '@angular/core/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { LineRollup, trackingUrl } from '../order-lines/order-lines.component';
import { OrderFulfilmentPanelComponent } from './order-fulfilment-panel.component';

const line = (more: Partial<LineRollup> = {}): LineRollup => ({
  line_id: 'l1', fulfilment_order_id: 'f1', order_line_ref: '0190a8a0-0000-7000-8000-0000000000f2', product_ref: 'p1', product_name: 'Lamp', product_name_ar: 'مصباح',
  ordered: 10, shipped: 6, delivered: 4, backordered: 4, promised_date: '2026-11-02T00:00:00Z', status: 'partly_shipped',
  shipments: [{ shipment_id: 's1', carrier: 'aramex', tracking_number: 'AX123', status: 'in_transit', quantity: 6 }], ...more,
});

function panel(answer: () => unknown) {
  const get = vi.fn(answer);
  TestBed.configureTestingModule({ providers: pageProviders({ get }) });
  const fixture = TestBed.createComponent(OrderFulfilmentPanelComponent);
  fixture.componentRef.setInput('recordId', 'o1');
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, get, root: fixture.nativeElement as HTMLElement };
}

describe('OrderFulfilmentPanelComponent (F6-T17)', () => {
  // regression: an order's lines were named by their ids.
  it('says how far each product is, by its name, with the page that follows its shipment', () => {
    const { fixture, get, root } = panel(() => of({ order_id: 'o1', lines: [line()] }));
    expect(get).toHaveBeenCalledWith('/api/v1/fulfilment/orders', { order_id: 'o1' });
    const cells = [...root.querySelectorAll('[data-testid="order-line"] td')].map(cell => cell.textContent?.trim());
    expect(cells.slice(0, 6)).toEqual(['Lamp', '10', '6', '4', '4', '2 Nov 2026']);
    expect(cells[6]).toContain('fulfilment.carrier.aramex');
    expect(root.querySelector<HTMLAnchorElement>('[data-testid="order-line-tracking"]')?.href).toContain('AX123');
    expect(root.textContent).not.toContain('0190a8a0');

    const lang = TestBed.inject(LangService) as unknown as { isRtl: () => boolean; current: { set(value: string): void } };
    lang.isRtl = () => true;
    fixture.componentRef.setInput('recordId', 'o2');
    fixture.detectChanges();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="order-line"] td')?.textContent).toBe('مصباح');
  });

  it('leaves the column for what is out of stock away when everything can be sent', () => {
    const { root } = panel(() => of({ order_id: 'o1', lines: [line({ backordered: 0, shipments: [] })] }));
    expect(root.textContent).not.toContain('fulfilment.waiting');
    expect(root.textContent).toContain('fulfilment.notSent');
  });

  it('says that nothing was released yet, and offers another try when it does not load', () => {
    expect(panel(() => of({ order_id: 'o1', lines: [] })).root.querySelector('[data-testid="order-fulfilment-empty"]')).not.toBeNull();
    TestBed.resetTestingModule();
    let down = true;
    const { fixture, root } = panel(() => down ? throwError(() => apiErrorOf(503, { error: 'unavailable' }, null)) : of({ order_id: 'o1', lines: [line()] }));
    expect(root.textContent).toContain('words for the error');
    down = false;
    root.querySelector('button')!.click();
    fixture.detectChanges();
    fixture.detectChanges();
    expect(root.textContent).toContain('Lamp');
  });

  it('knows the pages of the carriers that have one', () => {
    expect(trackingUrl('smsa', '12 3')).toContain('tracknumbers=12%203');
    expect(trackingUrl('own_fleet', 'X')).toBeNull();
    expect(trackingUrl('dhl', null)).toBeNull();
  });
});
