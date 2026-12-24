import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService, DayPipe, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { Subject, catchError, debounceTime, distinctUntilChanged, of, startWith, switchMap } from 'rxjs';

import {
  CartLine, CatalogOffering, OrderItemView, OrderView, ServiceAdminService, itemCancellable,
} from '../services/service-admin.service';

/** The groups services come sorted into; "other" says nothing, so it is left out. */
const GROUPS: readonly string[] = ['it', 'hr', 'procurement', 'access'];

/** The most of one service an order may ask for. */
const MOST = 1000;

/**
 * G3-T3: the service catalog. Services are found in Arabic or English (the
 * server folds letter forms and keeps to active ones), go into a cart and are
 * ordered for oneself or a colleague; one's own orders follow item by item,
 * and an item that is not finished can be cancelled.
 */
@Component({
  selector: 'attome-service-catalog',
  standalone: true,
  imports: [DayPipe, MessageComponent, PageHeaderComponent, RecordPickerComponent, RouterLink, ShippedNamePipe, StatusComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './catalog.component.css',
  templateUrl: './catalog.component.html',
})
export class CatalogComponent {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ServiceAdminService);
  private readonly auth = inject(AuthService);
  private readonly dialog = inject(DialogService);
  private readonly typed = new Subject<string>();

  /** `null` until the first answer. */
  readonly offerings = signal<CatalogOffering[] | null>(null);
  readonly error = signal('');
  readonly refused = signal('');
  readonly looking = signal('');
  readonly cart = signal<CartLine[]>([]);
  /** Who the order is for; nobody means the person ordering. */
  readonly recipient = signal<string | null>(null);
  readonly placing = signal(false);
  readonly placed = signal<{ id: string; reference: string } | null>(null);
  readonly orders = signal<OrderView[]>([]);

  protected readonly cartCount = computed(() => this.cart().reduce((n, l) => n + l.quantity, 0));
  protected readonly canCancel = itemCancellable;
  protected readonly most = MOST;
  protected readonly request = entityFormRoute('service_work_request');

  constructor() {
    this.typed.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      startWith(''),
      switchMap(text => {
        this.looking.set(text);
        this.error.set('');
        return this.svc.searchCatalog(text).pipe(catchError((e: ApiError) => {
          this.error.set(this.lang.errorText(e));
          return of<CatalogOffering[]>([]);
        }));
      }),
      takeUntilDestroyed(),
    ).subscribe(found => this.offerings.set(found));
    this.loadOrders();
  }

  search(text: string): void {
    this.typed.next(text.trim());
  }

  retry(): void {
    this.error.set('');
    this.offerings.set(null);
    this.svc.searchCatalog(this.looking()).subscribe({
      next: found => this.offerings.set(found),
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.offerings.set([]); },
    });
  }

  /** The group's own name, or the word for the one it shipped with. */
  group(offering: CatalogOffering): string {
    if (offering.category_name) return offering.category_name;
    const code = offering.category ?? '';
    return GROUPS.includes(code) ? this.lang.translate(`serviceCatalog.group.${code}`) : '';
  }

  add(offering: CatalogOffering): void {
    this.placed.set(null);
    this.cart.update(lines => lines.some(l => l.offering.id === offering.id)
      ? lines.map(l => (l.offering.id === offering.id ? { ...l, quantity: Math.min(MOST, l.quantity + 1) } : l))
      : [...lines, { offering, quantity: 1 }]);
  }

  setQuantity(line: CartLine, value: string): void {
    const quantity = Math.max(1, Math.min(MOST, Math.floor(Number(value) || 1)));
    this.cart.update(lines => lines.map(l => (l === line ? { ...l, quantity } : l)));
  }

  remove(line: CartLine): void {
    this.cart.update(lines => lines.filter(l => l !== line));
  }

  placeOrder(): void {
    const requester = this.recipient() || this.auth.userId();
    if (!requester || !this.cart().length || this.placing()) return;
    this.placing.set(true);
    this.refused.set('');
    this.svc.placeOrder(requester, this.cart()).subscribe({
      next: placed => {
        this.placing.set(false);
        this.cart.set([]);
        this.recipient.set(null);
        this.placed.set({ id: placed.work_request_id, reference: placed.reference ?? '' });
        this.loadOrders();
      },
      error: (e: ApiError) => {
        this.placing.set(false);
        this.refused.set(this.lang.errorText(e));
      },
    });
  }

  async cancel(item: OrderItemView): Promise<void> {
    const sure = await this.dialog.confirm({
      title: this.lang.translate('serviceCatalog.cancelAsk', { name: item.offering_name ?? '' }),
      message: this.lang.translate('serviceCatalog.cancelText'),
      confirmText: this.lang.translate('serviceCatalog.cancel'),
      cancelText: this.lang.translate('serviceCatalog.keep'),
      variant: 'danger',
    });
    if (!sure) return;
    this.refused.set('');
    this.svc.cancelOrderItem(item.id).subscribe({
      next: () => this.loadOrders(),
      error: (e: ApiError) => {
        this.refused.set(this.lang.errorText(e));
        this.loadOrders();
      },
    });
  }

  private loadOrders(): void {
    this.svc.myOrders().subscribe({ next: orders => this.orders.set(orders), error: () => this.orders.set([]) });
  }
}
