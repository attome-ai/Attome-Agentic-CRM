# Opportunity lines

For builders and administrators of the sales module: the products on a deal, how they are priced,
how the deal's totals follow them, and what can be switched on. Everything here is in the
`attome-sales` engine; the API reference has every route's request and answer.

## Switching it on

Every part is behind a feature flag of the sales module, all **off** by default
(`/api/v1/admin/features`). While a flag is off, its routes answer `404 feature_hidden`, as if
absent.

| Flag | What it switches on |
|---|---|
| `sales.opportunity_lines` | Lines on a deal, the deal discount and the product picker |
| `sales.recurring_lines` | Recurring lines (a yearly value as well as a one-time one) |
| `sales.schedules` | Revenue and quantity schedules on a line |
| `sales.quote_sync` | Copying the primary quote's lines onto the deal |
| `sales.product_suggestions` | Drafted product suggestions for a deal |

## Lines

`GET` and `POST /api/v1/sales/opportunities/{id}/lines`, `PATCH` and `DELETE
.../lines/{line_id}`, and `POST .../deal-discount` change a deal's lines. Each call sends the
deal's row version in `If-Match`, and runs in one transaction under the deal's lock: every line is
repriced together, each line's total is stored, the deal's totals are written, and the deal's stored
split amounts are recalculated.

- A line's product must be on the deal's price list, in the deal's currency; otherwise the call is
  refused with `422 product_not_on_price_list`. The list price always comes from the price list,
  never from the caller.
- `GET /api/v1/sales/price-lists/{id}/products?q=&sku=&product=&on=` is the product picker: the products
  a line may use on a date, with their list price and quantity breaks, filtered by the caller's product
  record rules. `q` is a part of the name or the SKU, `sku` a whole SKU, and `product` asks for up to 200
  products by their ids, separated by commas.
- `PUT /api/v1/sales/opportunities/{id}/lines` writes all lines at once, in the order they are sent, with
  the deal's price list (`price_list_ref`; without it the deal keeps its own) and the discount on the whole
  deal (`deal_discount_percent`): a line without an `id` is new, one that is not sent is removed, and what
  a line leaves out is empty again. It is all written or, with one line that cannot be, nothing is, and the
  answer names that line (`lines[2].product_ref`). A line that keeps its product keeps the list price it was
  added with, also when the deal gets another price list.
- `opportunity_line` is written only through these routes. Its `line_total` and `list_price`, and the
  deal's `has_lines`, `one_time_total`, `recurring_annual` and `total_contract_value`, are managed by
  the engine: an ordinary record update cannot set them.

### The deal's amount

While a deal has lines, every line change sets its `amount` to the one-time total plus one year of
recurring value. A hand edit of the amount is kept only until the next line change, and removing the
last line leaves the amount as it was.

### The Lines tab

An opportunity's page has a Lines tab while `sales.opportunity_lines` is on. Whoever may change the
deal types into it as into the lines of a quote: products by name from the deal's price list, which is
chosen there too, quantity, price, discount, and the discount on the whole deal. The totals follow the
typing, and Save writes all lines together. With `sales.recurring_lines` on, a line says whether it is
paid once, monthly or yearly, and the yearly value and the value over the whole term stand below.
Amounts have the decimals of the deal's currency (three for KWD, BHD and OMR). With `sales.quote_sync`
on, a deal with a primary quote can take over the quote's lines, which replaces its own.

## Pricing order

Pricing is fixed, in this order, at full precision:

1. **List price**, from the deal's price list (with quantity breaks).
2. **Sales price**: an override of the list price for the line, when one is given.
3. **Line discount**: a percentage first, then an amount.
4. **Deal discount**: a percentage, applied to each line after the line's own discount.

Each line's total is then rounded **once**, to the currency's minor units, half away from zero.
Totals are the sums of the rounded line totals.

## Schedules

`POST /api/v1/sales/opportunity-lines/{line_id}/schedule` replaces a line's schedule: spread evenly
over a number of months, by a percentage pattern (which must add up to 100), or row by row (which
must add up to the line). Each row is rounded once, and the remainder goes to the last row, so a
schedule always adds up to its line exactly.

`POST /api/v1/sales/opportunities/{id}/schedules/shift` moves every row of a deal by whole months.
It is called only after the user agrees to move the schedule with a new close date, never on its
own. A deal with more than 500 rows is shifted by a background job. Periods are Gregorian dates;
Hijri is a display choice.

## Quote sync

`POST /api/v1/sales/opportunities/{id}/sync` copies one way per call:

- `from_quote` replaces the deal's lines with copies of the primary quote's lines and reprices the
  deal. The quote's unit price becomes the list price and its discount the line discount.
- `to_quote` is refused: quotes are priced by CPQ and changed through it.

The deal remembers a hash of its lines at the last sync. When both the deal and the quote changed
since then, a sync without `force` answers `409 sync_both_changed` with both sets of lines, so the
user chooses which side wins.

## Undo

A deal discount or a quote sync answers with a snapshot id. The person who made the change can undo
it with `POST /api/v1/sales/undo/{snapshot_id}`:

- within **30 minutes**, once;
- only while nothing has touched the lines since (each line still has the version the change left).

Undo puts the earlier lines back and reprices the deal. Snapshots older than a day are removed
nightly.

## Lines of quotes and orders

The lines of a quote (`quote_line`) and an order (`order_line`) are ordinary records of the record API,
and each works out what it costs as it is saved:

- **Price.** Without a `unit_price`, a line gets the customer's own price for the product, else the active
  price list's in the document's currency, with its quantity breaks. Without either the save asks for one
  (`422`, `no_price` on `unit_price`). Another product on a line brings its own price.
- **VAT.** The line's `vat_category`, else its product's, else `standard`. The rate is the regions pack's for
  today, else `commerce.vat_rate`.
- **Amounts.** `line_total` is the quantity times the price less `discount_amount`, before VAT, and
  `tax_amount` the VAT on it, both rounded to the currency's minor units. What a caller sends for them is
  replaced.

The document's totals follow a moment later, also after a line is deleted or restored. A quote's own
`discount_percent` falls on every line, so VAT is due on what is left; an order's `shipping_total` bears VAT at
the standard rate. `GET /api/v1/sales/products/{id}/price?account=&currency=&quantity=` answers what a product
would cost now, for a form that shows it while a line is typed.

Only a draft changes: once a quote is sent or an order confirmed, no line is added, changed or deleted, and the
quote keeps its terms and amounts. Start a new version of the quote to change them. A quote without lines is not
sent. The lines of an order that came with a `source` (an outside shop's, a guest's) and what an import loads keep
the amounts they had there.

## Orders

An accepted quote or a won deal becomes a sales order (sales pack `0026`):

- `POST /api/v1/sales/quotes/{id}/order` (`order.create`) makes a draft order from an accepted
  quote: its account, currency, payment terms and totals, and one order line per quote line, with its share
  of the quote's own discount.
- `POST /api/v1/sales/opportunities/{id}/order` (`order.create`) orders a `closed_won` deal's
  accepted primary quote; without one it copies the deal's own lines (the sales price as the unit
  price) and the order names the opportunity.

Either way a source is ordered once: asking again returns the order already made.

`POST /api/v1/sales/orders/{id}/confirm` (`order.update`) confirms a draft order with lines:

1. The order is added up once more, and the account's credit check for its grand total (on hold, over
   its credit limit, or overdue with `billing.credit.block_overdue`) refuses with the reason.
2. The lines are locked (`is_locked`), so their product, quantity and prices no longer change.
3. Billing gets an invoice request keyed on the order (`source_kind` `order`): each line with its price,
   discount and VAT category, and one for the shipping. Its request sweep turns it into a draft invoice that
   comes to the same total.
4. The order moves to `confirmed`, after which its customer, currency, terms and amounts are
   locked, and the `sales.order.confirmed` event is written.

Each step is safe to repeat, so a confirm that failed half way can simply be retried.
