import { Injectable, computed, signal } from '@angular/core';

/** The name where the deployment has not set its own. */
const PRODUCT_NAME = 'Attome';

/**
 * What the product is called in every text. A company that leaves our name out
 * (`hide_vendor_name` of its theme) reads its own name there instead.
 */
@Injectable({ providedIn: 'root' })
export class ProductName {
  /** The company's name for the product, when it hides ours. */
  readonly instead = signal<string | null>(null);
  readonly name = computed(() => this.instead() ?? PRODUCT_NAME);

  /** `text` as this company reads it. */
  in(text: string): string {
    const name = this.instead();
    return name ? text.replaceAll(PRODUCT_NAME, name) : text;
  }
}
