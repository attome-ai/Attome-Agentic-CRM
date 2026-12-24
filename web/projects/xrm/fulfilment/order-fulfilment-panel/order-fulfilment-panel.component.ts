import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { OrderFulfilment, OrderLinesComponent } from '../order-lines/order-lines.component';

/** F6-T17: how far a sales order is, on the order's own Fulfilment tab. */
@Component({
  selector: 'xrm-order-fulfilment-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OrderLinesComponent, TranslatePipe],
  host: { 'data-testid': 'order-fulfilment' },
  template: `
    @if (order.error(); as text) {
      <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
    } @else if (!recordId()) {
      <p class="muted">{{ 'fulfilment.saveFirst' | translate }}</p>
    } @else if (!order.value()) {
      <base-message kind="loading" [rows]="3" />
    } @else if (!lines().length) {
      <p class="muted" data-testid="order-fulfilment-empty">{{ 'fulfilment.empty' | translate }}</p>
    } @else {
      <xrm-order-lines [lines]="lines()" />
    }
  `,
})
export class OrderFulfilmentPanelComponent {
  private readonly sdk = inject(SdkService);

  /** The order's entity name (the record tab passes it; the panel reads orders only). */
  readonly entityName = input<string>('order');
  /** The sales order. */
  readonly recordId = input<string | null>(null);

  protected readonly turn = signal(0);
  protected readonly order = answerTo(
    () => (this.turn(), this.recordId()),
    order_id => this.sdk.get<OrderFulfilment>('/api/v1/fulfilment/orders', { query: { order_id } }),
  );
  protected readonly lines = computed(() => this.order.value()?.lines ?? []);
}
