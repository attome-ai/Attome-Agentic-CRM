import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, RowActionsDirective, type Tone, stateText } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { OrderLinesComponent } from '@attome/xrm/fulfilment';

import { type ShopOrder, StoreService } from './store.service';

/** The states a customer reads in words of the shop, with their colours. */
const STATES: Readonly<Record<string, Tone>> = { draft: 'info', confirmed: 'info', fulfilled: 'good', cancelled: 'neutral' };

/**
 * The orders of the signed-in member's company, each with how far it is and
 * the pages that follow its shipments. Its content stands in their place for
 * somebody who has none to see: a guest, or a member without a company.
 */
@Component({
  selector: 'xrm-shop-orders',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, ModalComponent, OrderLinesComponent, RowActionsDirective, TranslatePipe],
  template: `
    @if (none()) {
      <ng-content />
    } @else {
      <base-data-table testId="shop-orders" rowKey="id" [label]="'shop.orders' | translate" [columns]="columns()" [rows]="orders.value()" [error]="orders.error()"
                       [emptyHeading]="'shop.noOrders' | translate" [emptyText]="'shop.noOrdersText' | translate" (retry)="turn.set(turn() + 1)">
        <ng-template [baseRowActions]="orders.value()" let-order>
          <button type="button" class="btn btn-sm" data-follow (click)="open.set(order)">{{ 'shop.follow' | translate }}</button>
        </ng-template>
      </base-data-table>
    }
    <base-modal wide testId="shop-order" [open]="!!open()" [heading]="open() ? nameOf(open()!) : ''" (closed)="open.set(null)">
      @if (tracking.problem()?.status === 404) {
        <base-message kind="empty" icon="las la-truck" [heading]="'shop.noTracking' | translate" [text]="'shop.noTrackingText' | translate" />
      } @else if (tracking.error(); as text) {
        <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
      } @else if (tracking.loading() || !tracking.value()) {
        <base-message kind="loading" [rows]="3" />
      } @else if (tracking.value()!.lines.length) {
        <xrm-order-lines [lines]="tracking.value()!.lines" />
      } @else {
        <base-message kind="empty" icon="las la-truck" [heading]="'shop.notSent' | translate" [text]="'shop.notSentText' | translate" />
      }
      <button modalActions type="button" class="btn" (click)="open.set(null)">{{ 'ui.close' | translate }}</button>
    </base-modal>
  `,
})
export class ShopOrdersComponent {
  private readonly store = inject(StoreService);
  private readonly lang = inject(LangService);

  /** The portal; nothing is asked before it is known. */
  readonly keyword = input.required<string | null>();

  protected readonly turn = signal(0);
  protected readonly open = signal<ShopOrder | null>(null);
  protected readonly orders = answerTo(() => (this.turn(), this.keyword()), keyword => this.store.orders(keyword));
  protected readonly none = computed(() => [401, 403, 404].includes(this.orders.problem()?.status ?? 0));
  protected readonly tracking = answerTo(
    () => {
      this.turn();
      const [keyword, order] = [this.keyword(), this.open()];
      return keyword && order ? { keyword, order: order.id } : null;
    },
    ({ keyword, order }) => this.store.tracking(keyword, order),
  );

  protected readonly columns = computed((): DataColumn<ShopOrder>[] => [
    { key: 'order_number', label: this.lang.translate('shop.order'), value: order => this.nameOf(order) },
    { key: 'ordered_on', label: this.lang.translate('shop.orderedOn'), kind: 'day' },
    {
      key: 'status', label: this.lang.translate('shop.state'), kind: 'status', tone: ({ status }) => STATES[status ?? 'draft'] ?? 'neutral',
      written: ({ status }) => !status || status in STATES ? this.lang.translate(`shop.states.${status || 'draft'}`) : stateText(this.lang, status),
    },
    {
      key: 'grand_total', label: this.lang.translate('shop.amount'), kind: 'money', currency: order => order.currency,
      value: ({ grand_total }) => grand_total ? Number(grand_total) : null,
    },
  ]);

  protected nameOf(order: ShopOrder): string {
    return order.order_number || order.name || this.lang.translate('shop.order');
  }
}
