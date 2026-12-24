import { Directive, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import { PageContext, type PageNode } from '@attome/xrm/core/page-runtime';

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

  readonly node = input.required<PageNode>();
  protected readonly keyword = computed(() => this.ctx.site());
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const keyword = this.keyword();
      if (keyword) untracked(() => this.basket.open(keyword));
    });
  }

  /** What the page's maker wrote for `key`. */
  protected written(key: string): string {
    const value = this.node().props?.[key];
    return typeof value === 'string' ? value : '';
  }
}
