import type { CatalogueItem } from './store.service';

/** A product's name in the shopper's language. Pure. */
export function productName(item: Pick<CatalogueItem, 'name' | 'name_ar' | 'sku'>, arabic: boolean): string {
  return (arabic && item.name_ar) || item.name || item.sku || '';
}

/** The variants `item` belongs with (its parent and the parent's variants, on sale), or none. Pure. */
export function variantGroup(items: readonly CatalogueItem[], item: CatalogueItem): CatalogueItem[] {
  const root = item.variant_of ?? item.product_id;
  const group = items.filter(i => i.product_id === root || i.variant_of === root);
  return group.length > 1 ? group : [];
}

/** The products a list shows: a variant whose parent is listed shows under the parent. Pure. */
export function gridItems(items: readonly CatalogueItem[]): CatalogueItem[] {
  const listed = new Set(items.map(i => i.product_id));
  return items.filter(i => !i.variant_of || !listed.has(i.variant_of));
}

/** What sets a variant apart, else its product name. Pure. */
export function variantName(item: CatalogueItem, arabic: boolean): string {
  return item.variant_label?.trim() || productName(item, arabic);
}

/** A product as a basket names it, with what sets it apart. Pure. */
export function basketName(item: CatalogueItem, arabic: boolean): string {
  const label = item.variant_label?.trim();
  return label ? `${productName(item, arabic)} (${label})` : productName(item, arabic);
}
