import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DayPipe, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { StatusComponent } from '@attome/base/ui';

/** One shipment carrying a line (`LineShipment`). */
export interface LineShipment {
  shipment_id: string;
  carrier: string | null;
  tracking_number: string | null;
  status: string | null;
  quantity: number | null;
}

/** How far one line of an order is (`LineRollup`). */
export interface LineRollup {
  line_id: string;
  fulfilment_order_id: string;
  order_line_ref: string | null;
  product_ref: string | null;
  product_name?: string | null;
  product_name_ar?: string | null;
  ordered: number;
  shipped: number;
  delivered: number;
  backordered: number;
  promised_date: string | null;
  status: string | null;
  shipments: LineShipment[];
}

/** How far a sales order is, line by line (`OrderFulfilment`). */
export interface OrderFulfilment {
  order_id: string;
  lines: LineRollup[];
}

/** Where a carrier's tracking number can be followed, when the carrier has a page. Pure. */
export function trackingUrl(carrier: string | null, tracking: string | null): string | null {
  if (!tracking) return null;
  const n = encodeURIComponent(tracking);
  switch (carrier) {
    case 'aramex': return `https://www.aramex.com/track/results?ShipmentNumber=${n}`;
    case 'smsa': return `https://www.smsaexpress.com/trackingdetails?tracknumbers=${n}`;
    case 'dhl': return `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${n}`;
    default: return null;
  }
}

/** The carriers known by name; any other only shows its tracking number. */
const CARRIERS: ReadonlySet<string> = new Set(['own_fleet', 'aramex', 'smsa', 'dhl']);

/**
 * What was ordered and how far it is: how many of each product are sent and
 * delivered, when the rest is expected, and each shipment with the page that
 * follows it. The staff see it on the order, a customer in their portal.
 */
@Component({
  selector: 'xrm-order-lines',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPipe, StatusComponent, TranslatePipe],
  template: `
    <div class="table-wrap">
      <table class="cards-on-phone">
        <thead>
          <tr>
            <th scope="col">{{ 'fulfilment.product' | translate }}</th>
            <th scope="col" class="num">{{ 'fulfilment.ordered' | translate }}</th>
            <th scope="col" class="num">{{ 'fulfilment.shipped' | translate }}</th>
            <th scope="col" class="num">{{ 'fulfilment.delivered' | translate }}</th>
            @if (waiting()) { <th scope="col" class="num">{{ 'fulfilment.waiting' | translate }}</th> }
            <th scope="col">{{ 'fulfilment.expected' | translate }}</th>
            <th scope="col">{{ 'fulfilment.shipments' | translate }}</th>
          </tr>
        </thead>
        <tbody>
          @for (line of lines(); track line.line_id) {
            <tr data-testid="order-line">
              <td dir="auto">{{ nameOf(line) }}</td>
              <td class="num" [attr.data-label]="'fulfilment.ordered' | translate">{{ format.number(line.ordered) }}</td>
              <td class="num" [attr.data-label]="'fulfilment.shipped' | translate">{{ format.number(line.shipped) }}</td>
              <td class="num" [attr.data-label]="'fulfilment.delivered' | translate">{{ format.number(line.delivered) }}</td>
              @if (waiting()) { <td class="num" [attr.data-label]="'fulfilment.waiting' | translate">{{ format.number(line.backordered) }}</td> }
              <td [attr.data-label]="'fulfilment.expected' | translate">{{ (line.promised_date | day) || '—' }}</td>
              <td [attr.data-label]="'fulfilment.shipments' | translate">
                @for (shipment of line.shipments; track shipment.shipment_id) {
                  <div class="shipment">
                    <base-status [state]="shipment.status" />
                    @if (carrier(shipment); as key) { <span>{{ key | translate }}</span> }
                    @if (track(shipment); as url) {
                      <a class="btn-link" [href]="url" target="_blank" rel="noopener noreferrer" data-testid="order-line-tracking"><bdi>{{ shipment.tracking_number }}</bdi></a>
                    } @else if (shipment.tracking_number) { <bdi>{{ shipment.tracking_number }}</bdi> }
                  </div>
                } @empty { <span class="muted">{{ 'fulfilment.notSent' | translate }}</span> }
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: `.shipment { display: flex; flex-wrap: wrap; align-items: center; gap: .125rem .5rem; } .shipment + .shipment { margin-block-start: .375rem; }`,
})
export class OrderLinesComponent {
  protected readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);

  readonly lines = input.required<readonly LineRollup[]>();
  /** Something is out of stock, so how much of it is worth a column. */
  protected readonly waiting = computed(() => this.lines().some(line => line.backordered > 0));

  protected nameOf(line: LineRollup): string {
    return (this.lang.isRtl() && line.product_name_ar) || line.product_name || '—';
  }

  protected carrier({ carrier }: LineShipment): string | null {
    return carrier && CARRIERS.has(carrier) ? `fulfilment.carrier.${carrier}` : null;
  }

  protected track({ carrier, tracking_number }: LineShipment): string | null {
    return trackingUrl(carrier, tracking_number);
  }
}
