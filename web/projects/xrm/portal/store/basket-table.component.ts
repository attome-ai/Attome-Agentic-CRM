import { ChangeDetectionStrategy, Component, inject, input, linkedSignal, output } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';

/** One line of a basket, its amounts as decimals in text. */
export interface BasketRow {
  id: string;
  /** Nothing once the shop no longer sells it. */
  name: string | null;
  price: string | null;
  quantity: number;
  total: string | null;
}

/** What is in a basket: how many of each, and what it comes to. */
@Component({
  selector: 'xrm-basket-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div class="card-table">
      <table class="cards-on-phone">
        <thead>
          <tr>
            <th scope="col">{{ 'shop.product' | translate }}</th>
            <th scope="col" class="num">{{ 'shop.price' | translate }}</th>
            <th scope="col" class="num">{{ 'shop.quantity' | translate }}</th>
            <th scope="col" class="num">{{ 'shop.amount' | translate }}</th>
            <th scope="col"><span class="visually-hidden">{{ 'shop.remove' | translate }}</span></th>
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.id) {
            <tr [attr.data-line]="row.id">
              <td dir="auto">
                {{ row.name ?? ('shop.gone' | translate) }}
                @if (row.price === null) { <span class="badge" data-tone="warning">{{ 'shop.offSale' | translate }}</span> }
              </td>
              <td class="num" [attr.data-label]="'shop.price' | translate">{{ row.price === null ? '—' : format.price(row.price, currency(), true) }}</td>
              <td class="num" [attr.data-label]="'shop.quantity' | translate">
                <input type="number" min="0" step="1" inputmode="numeric" [value]="typed()[row.id] ?? row.quantity" [disabled]="disabled()"
                       [attr.aria-label]="'shop.quantityOf' | translate: { name: row.name ?? ('shop.gone' | translate) }"
                       (change)="want(row, $any($event.target))" />
              </td>
              <td class="num" [attr.data-label]="'shop.amount' | translate">{{ row.total === null ? '—' : format.money(row.total, currency(), true) }}</td>
              <td class="actions">
                <button type="button" class="icon-btn" data-remove [disabled]="disabled()" [attr.aria-label]="'shop.removeOf' | translate: { name: row.name ?? ('shop.gone' | translate) }"
                        (click)="chosen.emit({ id: row.id, quantity: 0 })"><i class="las la-trash" aria-hidden="true"></i></button>
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>
    <p class="total" data-total><span>{{ label() }}</span><strong>{{ format.money(total(), currency(), true) }}</strong></p>
  `,
  styles: `
    input { inline-size: 5rem; text-align: end; }
    .total { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: baseline; gap: .25rem 1rem; margin: 1rem 0 0; }
    .total strong { font-size: var(--text-figure); }
  `,
})
export class BasketTableComponent {
  protected readonly format = inject(LocalFormat);

  readonly rows = input.required<readonly BasketRow[]>();
  readonly currency = input<string | null>(null);
  /** The total with the words that say whether VAT is in it. */
  readonly total = input.required<string>();
  readonly label = input.required<string>();
  /** Nothing in it can change now: it is being ordered. */
  readonly disabled = input(false);
  /** How many of a line somebody wants; none takes it out. */
  readonly chosen = output<{ id: string; quantity: number }>();

  /** What somebody typed, until the basket says how many there are now. */
  protected readonly typed = linkedSignal<readonly BasketRow[], Readonly<Partial<Record<string, number>>>>({ source: this.rows, computation: () => ({}) });

  protected want({ id, quantity }: BasketRow, field: HTMLInputElement): void {
    const wanted = Math.floor(Number(field.value));
    // An empty field, or one with something else in it, is no wish to take the product out.
    if (!field.value.trim() || !(wanted >= 0) || wanted === quantity) {
      field.value = String(quantity);
      return;
    }
    this.typed.update(all => ({ ...all, [id]: wanted }));
    this.chosen.emit({ id, quantity: wanted });
  }
}
