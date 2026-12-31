//! The server works out what the lines of a quote, an order and an invoice
//! cost. A line prices itself as it is saved, its document's totals follow a
//! moment later, only a draft changes, and one deal comes to the same amount
//! as a quote, as an order and as an invoice. What an outside shop or an
//! import brings along keeps the amounts it had there.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::future::Future;
use std::str::FromStr;
use std::sync::Arc;

use attome_billing::invoice_lines::Invoice;
use attome_core::EngineState;
use attome_core::record_check::loading_history;
use attome_core::record_hooks::{RecordHook, drain_outbox, in_bulk};
use attome_records::document_totals::TotalsFollowLines;
use attome_records::entity_crud::{
    create_record_for, create_with_lines, delete_record_for, restore_record_for, update_record_for,
};
use attome_records::entity_mutation::{DeleteKind, DeleteOrigin};
use attome_sales::line_totals::{Order, Quote};
use attome_server::security::SecurityContext;
use attome_testapp::TestApp;
use attome_types::AppError;
use axum::http::{Method, StatusCode};
use rust_decimal::Decimal;
use serde_json::{Value, json};
use uuid::Uuid;

const PACKS: [&str; 7] = [
    "crm",
    "sales",
    "finance",
    "regions",
    "vendor-supplier",
    "contract-management",
    "billing",
];

const QUOTE_TOTALS: [&str; 4] = ["subtotal", "discount_total", "vat_estimate", "grand_total"];
const ORDER_TOTALS: [&str; 4] = ["subtotal", "discount_total", "tax_total", "grand_total"];
const INVOICE_TOTALS: [&str; 4] = ["net_total", "discount_total", "vat_total", "grand_total"];

/// The app with the packs a sale needs, and a state that runs the hooks a
/// server registers (`attome::boot`).
struct World {
    app: TestApp,
    state: EngineState,
    ctx: SecurityContext,
    account: Uuid,
}

impl World {
    async fn start() -> Option<Self> {
        let app = TestApp::start().await?;
        app.install_packs(&PACKS).await;
        let mut state = app.state.clone();
        state.record_hooks = Arc::new(vec![
            Arc::new(TotalsFollowLines(Quote)) as Arc<dyn RecordHook>,
            Arc::new(TotalsFollowLines(Order)),
            Arc::new(TotalsFollowLines(Invoice)),
        ]);
        let ctx = attome_security::resolve_uncached(app.db(), app.admin.id)
            .await
            .expect("the administrator's rights");
        let account =
            sqlx::query_scalar("INSERT INTO account (name) VALUES ('Buyer') RETURNING id")
                .fetch_one(app.db())
                .await
                .expect("an account");
        Some(Self {
            app,
            state,
            ctx,
            account,
        })
    }

    /// A product sold under `category`, on the active price list at `price`
    /// riyals when it has one.
    async fn product(&self, price: Option<&str>, category: Option<&str>) -> Uuid {
        let tag = Uuid::now_v7().simple().to_string();
        let product: Uuid = sqlx::query_scalar(
            "INSERT INTO product (name, sku, vat_category) VALUES ($1, $1, $2) RETURNING id",
        )
        .bind(format!("Product {tag}"))
        .bind(category)
        .fetch_one(self.app.db())
        .await
        .expect("a product");
        if let Some(price) = price {
            let list: Uuid = sqlx::query_scalar(
                "INSERT INTO price_list (name, currency, is_active_list) \
                 VALUES ($1, 'SAR', true) RETURNING id",
            )
            .bind(format!("List {tag}"))
            .fetch_one(self.app.db())
            .await
            .expect("a price list");
            sqlx::query(
                "INSERT INTO price_list_item (price_list_ref, product_ref, price) \
                 VALUES ($1, $2, $3::numeric)",
            )
            .bind(list)
            .bind(product)
            .bind(price)
            .execute(self.app.db())
            .await
            .expect("its price");
        }
        product
    }

    /// Runs `work`, and then the hooks its writes queued, as a server's worker
    /// does a moment later.
    async fn settled<T>(
        &self,
        work: impl Future<Output = Result<T, AppError>>,
    ) -> Result<T, AppError> {
        let done = in_bulk(work).await;
        drain_outbox(&self.state)
            .await
            .expect("run the queued hooks");
        done
    }

    async fn create(&self, entity: &str, body: Value) -> Result<Uuid, AppError> {
        let user = self.app.admin.id;
        self.settled(async {
            create_record_for(&self.state, &self.ctx, user, entity, body)
                .await
                .map(|(id, _)| id)
        })
        .await
    }

    async fn change(&self, entity: &str, id: Uuid, body: Value) -> Result<(), AppError> {
        let user = self.app.admin.id;
        let version = self.version(entity, id).await;
        self.settled(async {
            update_record_for(&self.state, &self.ctx, user, entity, id, version, body)
                .await
                .map(drop)
        })
        .await
    }

    async fn delete(&self, entity: &str, id: Uuid) -> Result<(), AppError> {
        let user = self.app.admin.id;
        let origin = DeleteOrigin::new(DeleteKind::Request);
        self.settled(delete_record_for(
            &self.state,
            &self.ctx,
            user,
            entity,
            id,
            None,
            &origin,
        ))
        .await
    }

    async fn restore(&self, entity: &str, id: Uuid) -> Result<(), AppError> {
        let user = self.app.admin.id;
        self.settled(async {
            restore_record_for(&self.state, &self.ctx, user, entity, id, None)
                .await
                .map(drop)
        })
        .await
    }

    async fn version(&self, entity: &str, id: Uuid) -> i64 {
        sqlx::query_scalar(&format!(
            "SELECT row_version FROM \"{entity}\" WHERE id = $1"
        ))
        .bind(id)
        .fetch_one(self.app.db())
        .await
        .expect("the record's version")
    }

    /// How many changes of a record were announced.
    async fn announced(&self, entity: &str, id: Uuid) -> i64 {
        sqlx::query_scalar(
            "SELECT count(*) FROM entity_change_event \
              WHERE entity_logicalname = $1 AND record_id = $2",
        )
        .bind(entity)
        .bind(id)
        .fetch_one(self.app.db())
        .await
        .expect("the record's changes")
    }

    /// A record's amounts, each as short as it can be written; `-` for none.
    async fn amounts(&self, entity: &str, id: Uuid, fields: &[&str]) -> Vec<String> {
        self.texts(entity, id, fields)
            .await
            .into_iter()
            .map(|stored| {
                stored.map_or_else(
                    || "-".to_owned(),
                    |text| Decimal::from_str(&text).unwrap().normalize().to_string(),
                )
            })
            .collect()
    }

    async fn texts(&self, entity: &str, id: Uuid, fields: &[&str]) -> Vec<Option<String>> {
        let columns: Vec<String> = fields.iter().map(|f| format!("\"{f}\"::text")).collect();
        sqlx::query_scalar(&format!(
            "SELECT ARRAY[{}] FROM \"{entity}\" WHERE id = $1",
            columns.join(", ")
        ))
        .bind(id)
        .fetch_one(self.app.db())
        .await
        .expect("the record's fields")
    }

    async fn quote(&self, more: Value) -> Uuid {
        let mut body = json!({
            "name": "Offer", "currency": "SAR", "account_ref": self.account, "status": "draft",
        });
        body.as_object_mut()
            .unwrap()
            .extend(more.as_object().cloned().unwrap_or_default());
        self.create("quote", body).await.expect("a quote")
    }

    async fn submit(&self, quote: Uuid) -> Result<String, AppError> {
        let version = self.version("quote", quote).await;
        attome_sales::quote_submit::submit(&self.state, &self.ctx, quote, version, None)
            .await
            .map(|done| done.status)
    }

    /// A request as the administrator that must be answered with success.
    async fn asked(&self, method: Method, path: &str) -> Value {
        let (status, body) = self.app.request(method, path, None).await;
        assert!(status.is_success(), "{path}: {status} {body}");
        body
    }
}

fn id_in(body: &Value, key: &str) -> Uuid {
    body[key]
        .as_str()
        .unwrap_or_else(|| panic!("{key} in {body}"))
        .parse()
        .expect("a UUID")
}

/// A refusal in words, in both languages.
fn is_refused<T: std::fmt::Debug>(result: &Result<T, AppError>) -> bool {
    matches!(result, Err(AppError::Translated { translations, .. }) if translations.contains_key("ar"))
}

// feature: D8
// regression: a quote's totals stood still until somebody priced it again, and
// a deleted line stayed in them.
#[test]
fn a_quotes_line_prices_itself_and_the_quote_follows() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let product = w.product(Some("100"), None).await;
        let quote = w.quote(json!({ "discount_percent": 10 })).await;
        let line = w
            .create(
                "quote_line",
                json!({
                    "quote_ref": quote, "product_ref": product, "quantity": 2,
                    // What the server works out replaces what is sent for it.
                    "line_total": 1, "tax_amount": 1,
                }),
            )
            .await
            .expect("a line without a price");
        let of_line = ["unit_price", "line_total", "vat_rate", "tax_amount"];
        assert_eq!(
            w.amounts("quote_line", line, &of_line).await,
            ["100", "200", "15", "30"]
        );
        // A tenth off 200, and the VAT on what is left.
        assert_eq!(
            w.amounts("quote", quote, &QUOTE_TOTALS).await,
            ["200", "20", "27", "207"]
        );

        // 300 less 50 is 250; a tenth off leaves 225.
        w.change(
            "quote_line",
            line,
            json!({ "quantity": 3, "discount_amount": 50 }),
        )
        .await
        .expect("another quantity");
        assert_eq!(
            w.amounts("quote", quote, &QUOTE_TOTALS).await,
            ["300", "75", "33.75", "258.75"]
        );
        w.change("quote", quote, json!({ "discount_percent": 0 }))
            .await
            .expect("no discount of its own");
        let whole = ["300", "50", "37.5", "287.5"];
        assert_eq!(w.amounts("quote", quote, &QUOTE_TOTALS).await, whole);

        w.delete("quote_line", line)
            .await
            .expect("a draft's line goes");
        assert_eq!(
            w.amounts("quote", quote, &QUOTE_TOTALS).await,
            ["0", "0", "0", "0"]
        );
        w.restore("quote_line", line).await.expect("and comes back");
        assert_eq!(w.amounts("quote", quote, &QUOTE_TOTALS).await, whole);

        // Nothing changed, so the quote's version stands.
        let version = w.version("quote", quote).await;
        w.change("quote", quote, json!({ "name": "Offer again" }))
            .await
            .expect("another name");
        assert_eq!(w.version("quote", quote).await, version + 1);

        // Another currency takes the amounts of the quote and of its line
        // along. The line changes once, though two of its amounts move.
        let version = w.version("quote_line", line).await;
        let announced = w.announced("quote_line", line).await;
        w.change("quote", quote, json!({ "currency": "KWD" }))
            .await
            .expect("another currency");
        assert_eq!(
            w.texts("quote", quote, &["grand_total_currency"]).await,
            [Some("KWD".to_owned())]
        );
        let of_line = ["discount_amount_currency", "tax_amount_currency"];
        assert_eq!(
            w.texts("quote_line", line, &of_line).await,
            [Some("KWD".to_owned()), Some("KWD".to_owned())]
        );
        assert_eq!(w.version("quote_line", line).await, version + 1);
        assert_eq!(w.announced("quote_line", line).await, announced + 1);
    });
}

// feature: D8
// regression: each amount of a line was rounded by itself, so three at 33 came
// to 100 on the line and to 99 in the quote.
#[test]
fn a_line_adds_up_in_a_currency_without_decimals() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let product = w.product(Some("33.35"), None).await;
        let quote = w.quote(json!({})).await;
        let line = w
            .create(
                "quote_line",
                json!({ "quote_ref": quote, "product_ref": product, "quantity": 3 }),
            )
            .await
            .expect("a line");
        let of_line = ["unit_price", "line_total", "tax_amount"];
        assert_eq!(
            w.amounts("quote_line", line, &of_line).await,
            ["33.35", "100.05", "15.01"]
        );
        w.change("quote", quote, json!({ "currency": "JPY" }))
            .await
            .expect("another currency");
        // The price of one stays as it was agreed; what is paid is rounded.
        assert_eq!(
            w.amounts("quote_line", line, &of_line).await,
            ["33.35", "100", "15"]
        );
        assert_eq!(
            w.amounts("quote", quote, &QUOTE_TOTALS).await,
            ["100", "0", "15", "115"]
        );
    });
}

// feature: D8
// negative: a product without a price is asked for one.
#[test]
fn a_line_without_a_price_asks_for_one() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let unpriced = w.product(None, Some("zero_rated")).await;
        let quote = w.quote(json!({})).await;
        let line = |price: Option<i64>| {
            let mut body = json!({ "quote_ref": quote, "product_ref": unpriced, "quantity": 1 });
            if let Some(price) = price {
                body["unit_price"] = json!(price);
            }
            body
        };
        let refused = w.create("quote_line", line(None)).await;
        assert!(
            matches!(&refused, Err(AppError::FieldValidation(errors))
                if errors[0].field == "unit_price" && errors[0].code == "no_price"),
            "{refused:?}"
        );
        // Typed in, it is taken; the VAT is the product's own.
        let line = w
            .create("quote_line", line(Some(40)))
            .await
            .expect("a typed price");
        assert_eq!(
            w.amounts(
                "quote_line",
                line,
                &["line_total", "vat_rate", "tax_amount"]
            )
            .await,
            ["40", "0", "0"]
        );
        assert_eq!(
            w.texts("quote_line", line, &["vat_category"]).await,
            [Some("zero_rated".to_owned())]
        );

        // Another product brings its own price and VAT.
        let other = w.product(Some("70"), None).await;
        w.change("quote_line", line, json!({ "product_ref": other }))
            .await
            .expect("another product");
        assert_eq!(
            w.amounts(
                "quote_line",
                line,
                &["unit_price", "vat_rate", "tax_amount"]
            )
            .await,
            ["70", "15", "10.5"]
        );
    });
}

// feature: D8
// negative: the lines of a quote the customer has.
#[test]
fn a_sent_quote_keeps_its_lines() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let product = w.product(Some("100"), None).await;
        let quote = w.quote(json!({})).await;
        let empty = w.submit(quote).await;
        assert!(is_refused(&empty), "a quote without lines: {empty:?}");

        let new_line = json!({ "quote_ref": quote, "product_ref": product, "quantity": 1 });
        let line = w
            .create("quote_line", new_line.clone())
            .await
            .expect("a line");
        assert_eq!(w.submit(quote).await.expect("sent"), "sent");

        let added = w.create("quote_line", new_line.clone()).await;
        assert!(is_refused(&added), "added: {added:?}");
        let changed = w.change("quote_line", line, json!({ "quantity": 5 })).await;
        assert!(is_refused(&changed), "changed: {changed:?}");
        let deleted = w.delete("quote_line", line).await;
        assert!(is_refused(&deleted), "deleted: {deleted:?}");
        // Neither do its own terms.
        let cheaper = w
            .change("quote", quote, json!({ "discount_percent": 50 }))
            .await;
        assert!(cheaper.is_err(), "a sent quote was made cheaper");
        assert_eq!(
            w.amounts("quote", quote, &QUOTE_TOTALS).await,
            ["100", "0", "15", "115"]
        );

        // An import loads what was sent elsewhere, as it was.
        let loaded = json!({
            "quote_ref": quote, "product_ref": product, "quantity": 1,
            "unit_price": 7, "line_total": 6,
        });
        let loaded = loading_history(w.create("quote_line", loaded))
            .await
            .expect("history is loaded as it was");
        assert_eq!(
            w.amounts("quote_line", loaded, &["unit_price", "line_total"])
                .await,
            ["7", "6"]
        );

        // A new version is a draft again, with the lines.
        let next = attome_sales::quote::new_version(&w.state, &w.ctx, quote)
            .await
            .expect("a new version");
        assert_eq!((next.version, next.lines), (2, 2));
        w.create(
            "quote_line",
            json!({ "quote_ref": next.quote_id, "product_ref": product, "quantity": 1 }),
        )
        .await
        .expect("a line on the new version");
    });
}

// feature: D8
// regression: billing got the price before the quote's own discount, no VAT
// group and no shipping, so the invoice came to another amount than the order.
#[test]
fn a_deal_comes_to_the_same_as_quote_order_and_invoice() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let taxed = w.product(Some("33.33"), None).await;
        let zero_rated = w.product(Some("150"), Some("zero_rated")).await;
        let quote = w.quote(json!({ "discount_percent": 10 })).await;
        for line in [
            json!({ "product_ref": taxed, "quantity": 3, "discount_amount": 5 }),
            json!({ "product_ref": zero_rated, "quantity": 2 }),
        ] {
            let mut line = line;
            line["quote_ref"] = json!(quote);
            w.create("quote_line", line).await.expect("a quote line");
        }
        // 94.99 and 300; the tenth falls on both (9.50 and 30), and VAT is due
        // on the 85.49 that is left of the first.
        let agreed = ["399.99", "44.5", "12.82", "368.31"];
        assert_eq!(w.amounts("quote", quote, &QUOTE_TOTALS).await, agreed);
        assert_eq!(w.submit(quote).await.expect("sent"), "sent");
        w.change("quote", quote, json!({ "status": "accepted" }))
            .await
            .expect("accepted");

        let made = w
            .asked(Method::POST, &format!("/api/v1/sales/quotes/{quote}/order"))
            .await;
        assert_eq!(
            (&made["created"], &made["lines"]),
            (&json!(true), &json!(2))
        );
        let order = id_in(&made, "order_id");
        assert_eq!(w.amounts("order", order, &ORDER_TOTALS).await, agreed);

        // Shipping bears VAT as the goods do.
        w.change("order", order, json!({ "shipping_total": 20 }))
            .await
            .expect("shipping");
        assert_eq!(
            w.amounts("order", order, &ORDER_TOTALS).await,
            ["399.99", "44.5", "15.82", "391.31"]
        );

        let confirmed = w
            .asked(
                Method::POST,
                &format!("/api/v1/sales/orders/{order}/confirm"),
            )
            .await;
        assert_eq!(confirmed["status"], "confirmed");
        let line = json!({ "order_ref": order, "product_ref": taxed, "quantity": 1 });
        let late = w.create("order_line", line).await;
        assert!(is_refused(&late), "a confirmed order took a line: {late:?}");

        attome_billing::requests::process_pending(&w.app.state)
            .await
            .expect("the billing sweep");
        let (status, invoice, error): (String, Option<Uuid>, Option<String>) = sqlx::query_as(
            "SELECT status, invoice_ref, error FROM billing_invoice_request WHERE id = $1",
        )
        .bind(id_in(&confirmed, "invoice_request_id"))
        .fetch_one(w.app.db())
        .await
        .expect("the order's request");
        assert_eq!(status, "invoiced", "{error:?}");
        assert_eq!(
            w.amounts("invoice", invoice.expect("its invoice"), &INVOICE_TOTALS)
                .await,
            ["375.49", "44.5", "15.82", "391.31"]
        );
    });
}

// feature: D8
// regression: 100,000 messages at 0.045 riyals were 4,500 on the quote and
// 5,000 on the order and the invoice, which kept the price to two decimals.
#[test]
fn a_price_finer_than_the_currency_stays_what_it_is() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let message = w.product(Some("0.045"), None).await;
        let quote = w.quote(json!({})).await;
        let line = json!({ "quote_ref": quote, "product_ref": message, "quantity": 100_000 });
        w.create("quote_line", line).await.expect("a quote line");
        let agreed = ["4500", "0", "675", "5175"];
        assert_eq!(w.amounts("quote", quote, &QUOTE_TOTALS).await, agreed);
        assert_eq!(w.submit(quote).await.expect("sent"), "sent");
        w.change("quote", quote, json!({ "status": "accepted" }))
            .await
            .expect("accepted");

        let made = w
            .asked(Method::POST, &format!("/api/v1/sales/quotes/{quote}/order"))
            .await;
        let order = id_in(&made, "order_id");
        assert_eq!(w.amounts("order", order, &ORDER_TOTALS).await, agreed);
        let confirmed = w
            .asked(
                Method::POST,
                &format!("/api/v1/sales/orders/{order}/confirm"),
            )
            .await;
        attome_billing::requests::process_pending(&w.app.state)
            .await
            .expect("the billing sweep");
        let invoice: Option<Uuid> =
            sqlx::query_scalar("SELECT invoice_ref FROM billing_invoice_request WHERE id = $1")
                .bind(id_in(&confirmed, "invoice_request_id"))
                .fetch_one(w.app.db())
                .await
                .expect("the order's request");
        let invoice = invoice.expect("its invoice");
        assert_eq!(w.amounts("invoice", invoice, &INVOICE_TOTALS).await, agreed);
        for (line, link, document) in [
            ("order_line", "order_ref", order),
            ("invoice_line", "invoice_ref", invoice),
        ] {
            let prices: Vec<String> = sqlx::query_scalar(&format!(
                "SELECT trim_scale(unit_price)::text FROM \"{line}\" WHERE \"{link}\" = $1"
            ))
            .bind(document)
            .fetch_all(w.app.db())
            .await
            .expect("its prices");
            assert_eq!(prices, ["0.045"], "{line}");
        }
    });
}

// feature: F4
// regression: another currency or another day set the amount of an invoice
// without lines to nothing, and worked out one that another system had made.
#[test]
fn an_invoice_keeps_the_amount_nobody_worked_out_here() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let changes = [
            json!({ "currency": "USD" }),
            json!({ "issued_date": "2026-12-01" }),
        ];
        let typed = json!({
            "kind": "invoice", "status": "draft", "currency": "SAR",
            "account_ref": w.account, "amount": 500,
        });
        let typed = w.create("invoice", typed).await.expect("an invoice");
        let mirrored = json!({
            "kind": "invoice", "status": "draft", "currency": "SAR", "source": "external_mirror",
            "account_ref": w.account, "amount": 114,
        });
        let mirrored = w.create("invoice", mirrored).await.expect("a mirrored one");
        let line = json!({
            "invoice_ref": mirrored, "description": "As billed there", "quantity": 1,
            "unit_price": 100, "vat_rate": 15, "vat_amount": 14, "line_total": 114,
        });
        let line = w.create("invoice_line", line).await.expect("its line");
        for change in changes {
            for (invoice, amount) in [(typed, "500"), (mirrored, "114")] {
                w.change("invoice", invoice, change.clone())
                    .await
                    .expect("a change");
                assert_eq!(
                    w.amounts("invoice", invoice, &["amount"]).await,
                    [amount],
                    "{change}"
                );
            }
            assert_eq!(
                w.amounts("invoice_line", line, &["vat_amount", "line_total"])
                    .await,
                ["14", "114"],
                "{change}"
            );
        }
    });
}

// feature: F4
// regression: on a day without a VAT rate the lines went with the invoice's
// new currency, and its totals stayed in the old one.
#[test]
fn a_draft_invoice_comes_to_what_its_lines_say_on_any_day() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let draft = json!({
            "kind": "invoice", "status": "draft", "currency": "SAR", "account_ref": w.account,
        });
        let invoice = w.create("invoice", draft).await.expect("a draft");
        let line = json!({
            "invoice_ref": invoice, "description": "Work", "quantity": 3, "unit_price": 33.35,
        });
        let line = w.create("invoice_line", line).await.expect("a line");
        assert_eq!(
            w.amounts("invoice", invoice, &["grand_total"]).await,
            ["115.06"]
        );
        let elsewhere = json!({ "currency": "JPY", "issued_date": "2015-01-01" });
        w.change("invoice", invoice, elsewhere)
            .await
            .expect("another currency on a day before VAT");
        assert_eq!(
            w.amounts("invoice_line", line, &["line_total"]).await,
            ["115"]
        );
        assert_eq!(
            w.amounts("invoice", invoice, &["grand_total"]).await,
            ["115"]
        );
    });
}

// feature: F4
// regression: issuing an invoice while somebody saved one of its lines could
// end in a deadlock, because each began with what the other needed next.
#[test]
fn issuing_waits_for_a_line_that_is_being_saved() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let draft = json!({
            "kind": "invoice", "status": "draft", "currency": "SAR", "account_ref": w.account,
            "payment_terms_days": 30, "series_key": "LK",
        });
        let invoice = w.create("invoice", draft).await.expect("a draft");
        let line = json!({
            "invoice_ref": invoice, "description": "Work", "quantity": 1, "unit_price": 100,
        });
        let line = w.create("invoice_line", line).await.expect("a line");

        // A save looks at the invoice first, so that nobody issues it now.
        let mut saving = attome_db::tx::begin(w.app.db()).await.expect("a save");
        sqlx::query("SELECT id FROM invoice WHERE id = $1 FOR SHARE")
            .bind(invoice)
            .execute(&mut *saving)
            .await
            .expect("the invoice is looked at");
        let issuing = attome_billing::issue::do_issue(&w.state, &w.ctx, invoice);
        let finishing = async {
            // Until the other one waits; five seconds at most.
            for _ in 0..100 {
                let waits: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity \
                      WHERE datname = current_database() AND wait_event_type = 'Lock')",
                )
                .fetch_one(w.app.db())
                .await
                .expect("who waits");
                if waits {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            sqlx::query("SET LOCAL lock_timeout = '2s'")
                .execute(&mut *saving)
                .await
                .expect("a limit");
            sqlx::query("UPDATE invoice_line SET description = 'Work done' WHERE id = $1")
                .bind(line)
                .execute(&mut *saving)
                .await
                .expect("the line is free");
            saving.commit().await.expect("saved");
        };
        let (issued, ()) = tokio::join!(issuing, finishing);
        issued.expect("issued after the save");
        assert_eq!(
            w.texts("invoice_line", line, &["description"]).await,
            [Some("Work done".to_owned())]
        );
    });
}

// feature: A15-T2
// regression: merging a quote into one the customer already had put lines on
// it, and the totals of the one that stayed did not follow.
#[test]
fn merging_two_quotes_moves_lines_between_drafts_only() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let product = w.product(Some("100"), None).await;
        let with_line = async |more: Value, quantity: i32| {
            let quote = w.quote(more).await;
            let line = json!({
                "quote_ref": quote, "product_ref": product, "quantity": quantity,
                "unit_price": 100,
            });
            w.create("quote_line", line).await.expect("a line");
            quote
        };
        let merge = async |kept: Uuid, other: Uuid| {
            let user = w.app.admin.id;
            w.settled(attome_records::entity_crud::do_merge_core(
                &w.state, &w.ctx, "quote", kept, other, user, None,
            ))
            .await
        };
        let lines_of = async |quote: Uuid| -> i64 {
            sqlx::query_scalar("SELECT count(*) FROM quote_line WHERE quote_ref = $1")
                .bind(quote)
                .fetch_one(w.app.db())
                .await
                .expect("its lines")
        };

        let kept = with_line(json!({}), 1).await;
        let other = with_line(json!({}), 2).await;
        let merged = merge(kept, other).await.expect("two drafts");
        assert_eq!(lines_of(kept).await, 2);
        assert_eq!(
            w.amounts("quote", kept, &QUOTE_TOTALS).await,
            ["300", "0", "45", "345"]
        );
        // Undone at the version the merge left it at.
        let version = w.version("quote", kept).await;
        w.settled(attome_records::entity_crud::undo_merge(
            &w.state,
            &w.ctx,
            w.app.admin.id,
            merged.merge_log_id,
            Some(version),
        ))
        .await
        .expect("undone");
        for (quote, totals) in [
            (kept, ["100", "0", "15", "115"]),
            (other, ["200", "0", "30", "230"]),
        ] {
            assert_eq!(lines_of(quote).await, 1);
            assert_eq!(w.amounts("quote", quote, &QUOTE_TOTALS).await, totals);
        }

        // negative: dollars do not add up with riyals.
        let dollars = with_line(json!({ "currency": "USD" }), 1).await;
        let refused = merge(kept, dollars).await.map(drop);
        assert!(is_refused(&refused), "two currencies: {refused:?}");
        // negative: nor does a quote grow that a customer already has, or one
        // give its lines away.
        assert_eq!(w.submit(kept).await.expect("sent"), "sent");
        for (stays, goes) in [(kept, other), (other, kept)] {
            let refused = merge(stays, goes).await.map(drop);
            assert!(is_refused(&refused), "a sent quote: {refused:?}");
        }
        assert_eq!((lines_of(kept).await, lines_of(other).await), (1, 1));
        assert_eq!(
            w.amounts("quote", kept, &QUOTE_TOTALS).await,
            ["100", "0", "15", "115"]
        );
        // Without lines there is nothing to add up.
        let empty = w.quote(json!({ "currency": "USD" })).await;
        merge(other, empty)
            .await
            .expect("an empty quote in dollars");
    });
}

// feature: F4
// regression: a draft invoice showed no amounts until it was issued.
// negative: an issued invoice and its lines.
#[test]
fn a_draft_invoice_shows_what_issuing_it_charges() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let exempt = w.product(None, Some("exempt")).await;
        let draft = json!({
            "kind": "invoice", "status": "draft", "currency": "SAR", "account_ref": w.account,
            "payment_terms_days": 30, "series_key": "DL",
        });
        let invoice = w.create("invoice", draft).await.expect("a draft");
        let typed = json!({
            "invoice_ref": invoice, "description": "Work", "quantity": 3, "unit_price": 33.35,
            // Not the caller's to say.
            "vat_rate": 0, "vat_amount": 0, "line_total": 1,
        });
        let line = w.create("invoice_line", typed).await.expect("a line");
        let of_line = ["vat_rate", "vat_amount", "line_total"];
        assert_eq!(
            w.amounts("invoice_line", line, &of_line).await,
            ["15", "15.01", "115.06"]
        );
        let free = json!({
            "invoice_ref": invoice, "product_ref": exempt, "description": "Training",
            "quantity": 1, "unit_price": 50, "discount": 10,
        });
        let free = w.create("invoice_line", free).await.expect("a second line");
        assert_eq!(
            w.texts("invoice_line", free, &["vat_category"]).await,
            [Some("exempt".to_owned())]
        );
        assert_eq!(
            w.amounts("invoice", invoice, &INVOICE_TOTALS).await,
            ["140.05", "10", "15.01", "155.06"]
        );
        assert_eq!(
            w.amounts("invoice", invoice, &["open_total", "amount"])
                .await,
            ["155.06", "155.06"]
        );

        // The lines go with the invoice's currency, to that one's decimals.
        w.change("invoice", invoice, json!({ "currency": "KWD" }))
            .await
            .expect("another currency");
        assert_eq!(
            w.amounts("invoice_line", line, &["vat_amount", "line_total"])
                .await,
            ["15.008", "115.058"]
        );
        // The line has no discount, so no currency is named for one.
        let of_line = ["line_total_currency", "discount_currency"];
        assert_eq!(
            w.texts("invoice_line", line, &of_line).await,
            [Some("KWD".to_owned()), None]
        );
        assert_eq!(
            w.amounts("invoice", invoice, &["grand_total"]).await,
            ["155.058"]
        );
        w.change("invoice", invoice, json!({ "currency": "SAR" }))
            .await
            .expect("and back");
        w.delete("invoice_line", free)
            .await
            .expect("a draft's line goes");
        let left = ["100.05", "0", "15.01", "115.06"];
        assert_eq!(w.amounts("invoice", invoice, &INVOICE_TOTALS).await, left);

        w.asked(
            Method::POST,
            &format!("/api/v1/billing/invoices/{invoice}/issue"),
        )
        .await;
        assert_eq!(w.amounts("invoice", invoice, &INVOICE_TOTALS).await, left);
        let more = json!({
            "invoice_ref": invoice, "description": "Late", "quantity": 1, "unit_price": 1,
        });
        let added = w.create("invoice_line", more).await;
        assert!(is_refused(&added), "added: {added:?}");
        let deleted = w.delete("invoice_line", line).await;
        assert!(is_refused(&deleted), "deleted: {deleted:?}");
        let back = w.restore("invoice_line", free).await;
        assert!(is_refused(&back), "brought back: {back:?}");
        let gone = w.delete("invoice", invoice).await;
        assert!(is_refused(&gone), "an issued invoice was deleted: {gone:?}");
        assert_eq!(w.amounts("invoice", invoice, &INVOICE_TOTALS).await, left);
    });
}

// feature: F8
#[test]
fn an_outside_shops_order_keeps_its_amounts() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let product = w.product(Some("100"), None).await;
        let order = json!({
            "name": "From the shop", "currency": "SAR", "account_ref": w.account,
            "status": "draft", "source": "shopify", "subtotal": 40, "grand_total": 41,
        });
        let order = w.create("order", order).await.expect("the shop's order");
        let line = json!({
            "order_ref": order, "product_ref": product, "quantity": 1,
            "unit_price": 40, "tax_amount": 1, "line_total": 40,
        });
        let line = w.create("order_line", line).await.expect("its line");
        assert_eq!(
            w.amounts(
                "order_line",
                line,
                &["unit_price", "tax_amount", "line_total"]
            )
            .await,
            ["40", "1", "40"]
        );
        assert_eq!(
            w.amounts("order", order, &["subtotal", "grand_total"])
                .await,
            ["40", "41"]
        );
    });
}

// feature: S1
#[test]
fn a_document_and_its_lines_are_written_together_or_not_at_all() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let priced = w.product(Some("10"), None).await;
        let unpriced = w.product(None, None).await;
        let name = format!("Together {}", Uuid::now_v7().simple());
        let write = async |products: [Uuid; 2]| {
            let head = json!({
                "name": name, "currency": "SAR", "account_ref": w.account, "status": "draft",
            });
            let lines = products
                .map(|product| json!({ "product_ref": product, "quantity": 1 }))
                .to_vec();
            create_with_lines(
                &w.state,
                &w.ctx,
                "quote",
                head,
                "quote_line",
                "quote_ref",
                lines,
            )
            .await
        };
        let refused = write([priced, unpriced]).await;
        assert!(
            matches!(refused, Err(AppError::FieldValidation(_))),
            "{refused:?}"
        );
        let left: i64 = sqlx::query_scalar("SELECT count(*) FROM quote WHERE name = $1")
            .bind(&name)
            .fetch_one(w.app.db())
            .await
            .expect("count");
        assert_eq!(left, 0, "a quote without its lines stayed behind");

        let quote = write([priced, priced]).await.expect("both lines");
        let lines: i64 = sqlx::query_scalar("SELECT count(*) FROM quote_line WHERE quote_ref = $1")
            .bind(quote)
            .fetch_one(w.app.db())
            .await
            .expect("count");
        assert_eq!(lines, 2);

        // The way a page saves the lines of a draft: in one request.
        let line: Uuid = sqlx::query_scalar(
            "SELECT id FROM quote_line WHERE quote_ref = $1 ORDER BY id LIMIT 1",
        )
        .bind(quote)
        .fetch_one(w.app.db())
        .await
        .expect("the first line");
        let version = w.version("quote_line", line).await;
        let save = async |product: Uuid| {
            let request = json!({ "all_or_none": true, "operations": [
                { "ref": "l1", "method": "update", "entity": "quote_line", "id": line,
                  "if_match": version, "body": { "quantity": 4 } },
                { "ref": "l2", "method": "create", "entity": "quote_line",
                  "body": { "quote_ref": quote, "product_ref": product, "quantity": 1 } },
            ]});
            let (status, body) = w
                .app
                .request(Method::POST, "/api/v1/composite", Some(request))
                .await;
            assert_eq!(status, StatusCode::OK, "{body}");
            body
        };
        let failed = save(unpriced).await;
        assert_eq!(failed["results"][1]["status"], 422, "{failed}");
        assert_eq!(failed["results"][0]["rolled_back"], true, "{failed}");
        assert_eq!(w.amounts("quote_line", line, &["line_total"]).await, ["10"]);
        let saved = save(priced).await;
        assert_eq!(saved["results"][0]["status"], 200, "{saved}");
        assert_eq!(saved["results"][1]["status"], 201, "{saved}");
        assert_eq!(w.amounts("quote_line", line, &["line_total"]).await, ["40"]);
    });
}

// feature: D8
// negative: GET /api/v1/sales/products/{id}/price
#[test]
fn a_page_can_ask_for_a_price_and_the_vat_rates() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        let product = w.product(Some("99.999"), Some("zero_rated")).await;
        let path = format!("/api/v1/sales/products/{product}/price");
        let listed = w
            .asked(Method::GET, &format!("{path}?currency=sar&quantity=2"))
            .await;
        assert_eq!(
            listed,
            json!({
                "product_id": product, "currency": "SAR", "quantity": "2",
                "unit_price": "99.999", "source": "price_list",
                "vat_category": "zero_rated", "vat_rate": "0",
            })
        );
        // The customer's own price comes first.
        sqlx::query(
            "INSERT INTO account_price (account_ref, product_ref, currency, price) \
             VALUES ($1, $2, 'SAR', 80)",
        )
        .bind(w.account)
        .bind(product)
        .execute(w.app.db())
        .await
        .expect("the customer's price");
        let own = w
            .asked(
                Method::GET,
                &format!("{path}?currency=SAR&account={}", w.account),
            )
            .await;
        assert_eq!(
            (&own["unit_price"], &own["source"]),
            (&json!("80"), &json!("account"))
        );
        let elsewhere = w.asked(Method::GET, &format!("{path}?currency=USD")).await;
        assert_eq!(elsewhere["unit_price"], Value::Null, "{elsewhere}");

        for (query, expected) in [
            (
                format!("{path}?currency=riyal"),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
            (
                format!("{path}?currency=SAR&account={}", Uuid::now_v7()),
                StatusCode::NOT_FOUND,
            ),
            (
                format!(
                    "/api/v1/sales/products/{}/price?currency=SAR",
                    Uuid::now_v7()
                ),
                StatusCode::NOT_FOUND,
            ),
        ] {
            let (status, body) = w.app.request(Method::GET, &query, None).await;
            assert_eq!(status, expected, "{query}: {body}");
        }
        // regression: whoever could read products and accounts could ask what
        // a customer pays.
        // negative: GET /api/v1/sales/products/{id}/price
        let reader = attome_testapp::seed_user(w.app.db(), "price-reader").await;
        for right in ["product.read", "account.read"] {
            sqlx::query(
                "INSERT INTO user_account_mm_privilege (user_ref, privilege_ref) \
                 SELECT $1, id FROM privilege WHERE key = $2",
            )
            .bind(reader.id)
            .bind(right)
            .execute(w.app.db())
            .await
            .expect("a right");
        }
        for query in [
            format!("{path}?currency=SAR"),
            format!("{path}?currency=SAR&account={}", w.account),
        ] {
            let (status, body) = w
                .app
                .request_as(&reader.cookie, Method::GET, &query, None)
                .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{query}: {body}");
        }

        let rates = async |day: &str| {
            let body = w
                .asked(Method::GET, &format!("/api/v1/billing/vat-rates{day}"))
                .await;
            assert_eq!(body["country"], "SA");
            let rates = body["rates"].as_array().expect("the rates").clone();
            rates
                .iter()
                .find(|rate| rate["category"] == "standard")
                .map(|rate| rate["percent"].clone())
        };
        assert_eq!(rates("").await, Some(json!("15")));
        assert_eq!(rates("?day=2019-01-01").await, None, "no rate on that day");
    });
}

// feature: D8
// regression: lists and forms offered a box for a line's total, and the save
// replaced what was typed in it.
#[test]
fn what_the_server_works_out_is_read_only() {
    attome_testkit::run_shared(async {
        let Some(w) = World::start().await else {
            return;
        };
        for (entity, worked_out, typed) in [
            ("quote_line", "line_total", "quantity"),
            ("order", "grand_total", "shipping_total"),
            // regression: an order said to come from a shop, and then no
            // price of its lines was worked out or guarded any more.
            ("order", "source", "currency"),
            ("invoice", "vat_total", "amount"),
        ] {
            let schema = w
                .asked(Method::GET, &format!("/api/v1/schema/{entity}"))
                .await;
            let fields = schema["fields"].as_array().expect("the fields");
            let read_only = |name: &str| {
                let field = fields.iter().find(|field| field["name"] == name);
                field.expect(name)["is_read_only"] == true
            };
            assert!(read_only(worked_out), "{entity}.{worked_out}");
            assert!(!read_only(typed), "{entity}.{typed}");
        }
    });
}
