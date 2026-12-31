import { Directive, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Announcer, LangService, LocalFormat } from '@attome/base';
import { PageContext, type PageNode } from '@attome/xrm/core/page-runtime';

import type { Added } from '../product-detail.component';
import { basketName } from '../products';
import { StoreService } from '../store.service';
import { StoreBasket } from './store-basket';

/** The portal a store block stands in, and the shopper's basket there. */
@Directive()
export abstract class StoreBlockDirective {
  protected readonly ctx = inject(PageContext);
  protected readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly store = inject(StoreService);
  protected readonly basket = inject(StoreBasket);
  private readonly announcer = inject(Announcer);

  readonly node = input.required<PageNode>();
  protected readonly keyword = computed(() => this.ctx.site());
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const keyword = this.keyword();
      if (keyword) untracked(() => this.basket.open(keyword));
    });
  }

  /** Puts a product into the basket, and says so to whoever cannot see it. */
  protected put({ item, quantity }: Added): void {
    const name = basketName(item, this.lang.isRtl());
    this.basket.add(item, name, quantity);
    this.announcer.announce(this.lang.translate('shop.added', { name }));
  }

  /** What the page's maker wrote for `key`. */
  protected written(key: string): string {
    const value = this.node().props?.[key];
    return typeof value === 'string' ? value : '';
  }
}
