import { ChangeDetectionStrategy, Component, DestroyRef, booleanAttribute, computed, inject, input, output, signal } from '@angular/core';
import { Announcer, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { ProductCardComponent } from './product-card.component';
import { type Added, ProductDetailComponent } from './product-detail.component';
import { basketName, gridItems, productName, variantGroup } from './products';
import { type CatalogueItem, StoreService } from './store.service';

/** From this many products on, a search field stands above them. */
const SEARCH_FROM = 9;
/** Milliseconds after the last letter before the server is asked. */
const SETTLED = 300;

/** The products of a shop as cards, with a search, and a dialog where a product's options are chosen. */
@Component({
  selector: 'xrm-product-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, ProductCardComponent, ProductDetailComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (searchable()) {
      <input type="search" class="search" data-search dir="auto" [placeholder]="'shop.search' | translate" [attr.aria-label]="'shop.search' | translate"
             [value]="typed()" (input)="type($any($event.target).value)" />
    }
    @if (products.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /></div>
    } @else if (!products.value()) {
      <div class="card"><base-message kind="loading" [rows]="4" /></div>
    } @else if (shown().length) {
      <ul class="card-grid" [attr.aria-busy]="products.slow()">
        @for (item of shown(); track item.product_id) {
          <li [attr.data-product]="item.product_id">
            <xrm-product-card [item]="item" [members]="members()" [opens]="pageOf(item)" [options]="optionsOf(item).length" [held]="heldOf(item)"
                              (add)="put({ item, quantity: 1 })" (choose)="choosing.set(item)" />
          </li>
        }
      </ul>
    } @else if (settled()) {
      <div class="card"><base-message kind="empty" icon="las la-search" [heading]="'shop.nothingFound' | translate: { search: settled() }" /></div>
    } @else {
      <div class="card"><base-message kind="empty" icon="las la-box" [heading]="'shop.noProducts' | translate" [text]="'shop.noProductsText' | translate" /></div>
    }
    <base-modal testId="shop-product" [open]="!!choosing()" [heading]="choosing() ? nameOf(choosing()!) : ''" (closed)="choosing.set(null)">
      @if (choosing(); as item) {
        <xrm-product-detail [item]="item" [all]="products.value() ?? []" [members]="members()" (add)="put($event); choosing.set(null)" />
      }
    </base-modal>
  `,
  styles: `.search { flex: none; } li { display: grid; }`,
})
export class ProductListComponent {
  private readonly store = inject(StoreService);
  private readonly lang = inject(LangService);
  private readonly announcer = inject(Announcer);

  /** The portal; nothing is asked before it is known. */
  readonly keyword = input.required<string | null>();
  /** The products of a signed-in member's account at its prices, else those a guest may buy. */
  readonly members = input(false, { transform: booleanAttribute });
  /** Only the products a page's maker chose by these words. */
  readonly only = input('');
  /** The portal page that shows one product. */
  readonly page = input<string | null>(null);
  /** How many of a product are in the basket. */
  readonly held = input<(product: string) => number>(() => 0);
  readonly add = output<Added>();

  protected readonly turn = signal(0);
  protected readonly typed = signal('');
  protected readonly settled = signal('');
  protected readonly choosing = signal<CatalogueItem | null>(null);

  protected readonly products = answerTo(
    () => {
      this.turn();
      const keyword = this.keyword();
      return keyword ? { keyword, members: this.members(), search: this.only() || this.settled() } : null;
    },
    ({ keyword, members, search }) => members ? this.store.catalogue(keyword, search) : this.store.guestCatalogue(keyword, search),
  );
  protected readonly shown = computed(() => gridItems(this.products.value() ?? []));
  protected readonly searchable = computed(() => !this.only() && (!!this.typed() || !!this.settled() || this.shown().length >= SEARCH_FROM));

  private waiting?: ReturnType<typeof setTimeout>;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.waiting));
  }

  protected type(text: string): void {
    this.typed.set(text);
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => this.settled.set(text.trim()), SETTLED);
  }

  protected optionsOf(item: CatalogueItem): CatalogueItem[] {
    return variantGroup(this.products.value() ?? [], item);
  }

  protected heldOf(item: CatalogueItem): number {
    const options = this.optionsOf(item);
    return (options.length ? options : [item]).reduce((sum, one) => sum + this.held()(one.product_id), 0);
  }

  protected nameOf(item: CatalogueItem): string {
    return productName(item, this.lang.isRtl());
  }

  protected pageOf({ product_id }: CatalogueItem): string | null {
    const page = this.page();
    return page ? `/p/${encodeURIComponent(this.keyword()!)}/${page}?product=${encodeURIComponent(product_id)}` : null;
  }

  protected put(added: Added): void {
    this.add.emit(added);
    this.announcer.announce(this.lang.translate('shop.added', { name: basketName(added.item, this.lang.isRtl()) }));
  }
}
