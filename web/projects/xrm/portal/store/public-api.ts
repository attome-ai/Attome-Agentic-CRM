// F7-T2 — a portal's shop for its signed-in members (`/p/:keyword/shop`):
// products on sale to their company, quick order by product code, the basket
// and checkout, and the company's orders with their tracking, over the
// portal's own shop routes (F7-T1). Its own entry point so only a page that
// shows it loads it.
export { StoreComponent } from './store.component';
export { parseQuickOrder } from './quick-order';
export type { QuickLine } from './quick-order';
export { StoreService } from './store.service';
export type {
  Cart, CartLine, CatalogueItem, CheckedOut, GuestConfirm, GuestOrder, GuestStarted, ShippedTotal, ShippingOption, ShopOrder, StockBadge,
} from './store.service';
export { ProductCardComponent, StockBadgeComponent } from './product-card.component';
export { ProductDetailComponent } from './product-detail.component';
export type { Added } from './product-detail.component';
export { ProductListComponent } from './product-list.component';
export { basketName, gridItems, productName, variantGroup, variantName } from './products';
export { BasketTableComponent } from './basket-table.component';
export type { BasketRow } from './basket-table.component';
export { ShopOrdersComponent } from './shop-orders.component';
export { PlacedOrderComponent } from './placed-order.component';
export { OrderSumComponent } from './order-sum.component';
export type { OrderSum } from './order-sum.component';
// F8-T10 — the store's page blocks (product grid, product detail, cart,
// checkout, order status), registered with the page runtime by the portal
// shell and loaded with this entry point only when a page shows one.
export { StoreCartComponent, StoreOrderStatusComponent, StoreProductDetailComponent, StoreProductGridComponent } from './blocks/store-blocks';
export { StoreCheckoutComponent, checkoutMissing, validCode } from './blocks/store-checkout.component';
export type { CheckoutEntries } from './blocks/store-checkout.component';
export { StoreBlockDirective } from './blocks/store-block.directive';
export { StoreBasket, basketTotal, lineTotal, shownPrice } from './blocks/store-basket';
export type { BasketLine, PlacedOrder } from './blocks/store-basket';
