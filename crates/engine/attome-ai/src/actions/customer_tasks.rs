//! N18-T4: what a portal customer can do besides their records, as bot
//! actions: bills and payment links, subscriptions, saved payment methods,
//! orders and their tracking, the shop, reviews, and the flows and custom
//! actions an administrator gave the person's portal role.
//!
//! ## Whose permission
//!
//! As with `customer_records`, none of these reads the channel's service
//! principal. Each resolves the person from the chat
//! (`customer_access::resolve`) and calls the same
//! `attome_portal::customer_tasks` function the portal's own route calls,
//! with the portal principal the chat is signed in as. The account always
//! comes from that principal's contact, never from an argument: an argument
//! names an invoice, an order or a product, never a person. Everything but
//! the flows needs a signed-in customer; a visitor runs only the flows the
//! portal's visitor role was given.
//!
//! A payment is a payment link: the customer pays on the hosted page it
//! opens, and the chat never takes a card detail.
//!
//! ## Flows and custom actions
//!
//! An administrator gives a portal role flows and custom actions one by one
//! (`/api/v1/admin/webportals/{id}/roles/{role_id}/flows`); none is given by
//! default. The bot runs one as the portal's service user, after the
//! customer confirms, with who they are written by the server into the
//! flow's context under `_portal` (anything the model put there is
//! replaced).
//!
//! ## Parity
//!
//! [`PORTAL_PARITY`] maps every customer route of the portal to the bot
//! action that does the same, or to the reason it has none; a test fails
//! when a portal route is in neither.

use std::future::Future;
use std::pin::Pin;

use attome_core::{EngineState, WorkflowStartRequest};
use attome_modules::MODULE_CORE;
use attome_portal::assistant::BotCaller;
use attome_portal::customer_tasks as portal;
use attome_portal::roles::{self, FlowKind};
use attome_types::AppError;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::context::ActionContext;
use crate::descriptor::{ActionDescriptor, ActionId, Effect, RetryClass, RiskTier};
use crate::execute::{Action, ActionResult};

pub const CUSTOMER_INVOICE_OPEN: &str = "customer.invoice.open";
pub const CUSTOMER_INVOICE_PAY: &str = "customer.invoice.pay";
pub const CUSTOMER_SUBSCRIPTION_LIST: &str = "customer.subscription.list";
pub const CUSTOMER_SUBSCRIPTION_QUANTITY: &str = "customer.subscription.change_quantity";
pub const CUSTOMER_SUBSCRIPTION_CANCEL: &str = "customer.subscription.cancel";
pub const CUSTOMER_PAYMENT_METHOD_LIST: &str = "customer.payment_method.list";
pub const CUSTOMER_PAYMENT_METHOD_REMOVE: &str = "customer.payment_method.remove";
pub const CUSTOMER_ORDER_LIST: &str = "customer.order.list";
pub const CUSTOMER_ORDER_TRACK: &str = "customer.order.track";
pub const CUSTOMER_SHOP_CATALOGUE: &str = "customer.shop.catalogue";
pub const CUSTOMER_SHOP_CART: &str = "customer.shop.cart";
pub const CUSTOMER_SHOP_SET_LINE: &str = "customer.shop.set_cart_line";
pub const CUSTOMER_SHOP_CHECKOUT: &str = "customer.shop.checkout";
pub const CUSTOMER_SHOP_REVIEW: &str = "customer.shop.review";
pub const CUSTOMER_FLOW_LIST: &str = "customer.flow.list";
pub const CUSTOMER_FLOW_RUN: &str = "customer.flow.run";

/// Every action here.
pub const TASK_ACTIONS: [&str; 16] = [
    CUSTOMER_INVOICE_OPEN,
    CUSTOMER_INVOICE_PAY,
    CUSTOMER_SUBSCRIPTION_LIST,
    CUSTOMER_SUBSCRIPTION_QUANTITY,
    CUSTOMER_SUBSCRIPTION_CANCEL,
    CUSTOMER_PAYMENT_METHOD_LIST,
    CUSTOMER_PAYMENT_METHOD_REMOVE,
    CUSTOMER_ORDER_LIST,
    CUSTOMER_ORDER_TRACK,
    CUSTOMER_SHOP_CATALOGUE,
    CUSTOMER_SHOP_CART,
    CUSTOMER_SHOP_SET_LINE,
    CUSTOMER_SHOP_CHECKOUT,
    CUSTOMER_SHOP_REVIEW,
    CUSTOMER_FLOW_LIST,
    CUSTOMER_FLOW_RUN,
];

/// The ones that read.
pub const TASK_READS: [&str; 8] = [
    CUSTOMER_INVOICE_OPEN,
    CUSTOMER_SUBSCRIPTION_LIST,
    CUSTOMER_PAYMENT_METHOD_LIST,
    CUSTOMER_ORDER_LIST,
    CUSTOMER_ORDER_TRACK,
    CUSTOMER_SHOP_CATALOGUE,
    CUSTOMER_SHOP_CART,
    CUSTOMER_FLOW_LIST,
];

/// The writes: every one waits for the customer's yes in the chat, as the
/// record writes do. A payment link and a cart line change little, but a
/// write the chat does not ask about would stop with nobody to answer it.
pub const TASK_CONFIRMED: [&str; 8] = [
    CUSTOMER_INVOICE_PAY,
    CUSTOMER_SUBSCRIPTION_QUANTITY,
    CUSTOMER_SUBSCRIPTION_CANCEL,
    CUSTOMER_PAYMENT_METHOD_REMOVE,
    CUSTOMER_SHOP_SET_LINE,
    CUSTOMER_SHOP_CHECKOUT,
    CUSTOMER_SHOP_REVIEW,
    CUSTOMER_FLOW_RUN,
];

/// What a visitor, who has no account, may be given here.
pub const VISITOR_TASKS: [&str; 2] = [CUSTOMER_FLOW_LIST, CUSTOMER_FLOW_RUN];

/// Writes of one kind a chat may make in a day and in a minute.
const WRITES_PER_DAY: i64 = 50;
const WRITES_PER_MINUTE: i32 = 10;
/// Items one list answer carries at most.
const MAX_ITEMS: usize = 25;

/// How a portal route is met in the chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Parity {
    /// The bot action that does the same.
    Action(&'static str),
    /// Why the bot has none.
    Reason(&'static str),
}

const SIGN_IN: Parity = Parity::Reason(
    "signing in, out and up, passwords, two-step sign-in and linked sign-in providers stay on \
     the portal page: the chat signs in through its own code (N18-T5) and never handles a \
     credential",
);
const SESSIONS: Parity = Parity::Reason(
    "the person's sign-ins on other devices: a security setting they manage on the signed-in \
     portal page",
);
const PROFILE: Parity = Parity::Reason(
    "the person's own profile and consents: changed on the signed-in portal page, where they \
     see what they agree to; the chat records nothing on their behalf",
);
const PRIVACY: Parity = Parity::Reason(
    "a privacy or erasure request needs the person to see and confirm what it covers on the \
     signed-in portal page; the chat hands off to staff when asked",
);
const PARTNER: Parity = Parity::Reason(
    "a partner's back office (applications, leads, members, statement), not a customer \
     conversation; it stays on the partner portal",
);
const GUEST: Parity = Parity::Reason(
    "guest checkout proves the buyer by a code texted to their phone on the shop page; the chat \
     checks out only a signed-in customer's cart",
);
const FILES: Parity = Parity::Reason(
    "a file moves between the browser and storage directly; the chat sends no file through the \
     model",
);
const PUBLIC_PAGE: Parity = Parity::Reason(
    "public content the portal page shows to everyone; the chat answers from the knowledge base",
);

/// Every customer route of the web portal (`/{keyword}/api/v1/...`), as
/// `METHOD path` from `openapi.json`, and how the bot meets it.
pub const PORTAL_PARITY: &[(&str, Parity)] = &[
    (
        "POST /{keyword}/api/v1/assistant/code",
        Parity::Reason(
            "the code the signed-in portal page hands the chat to sign it in (N18-T2); the chat redeems it",
        ),
    ),
    ("POST /{keyword}/api/v1/auth/email/verify", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/invitation/accept", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/login", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/logout", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/mfa/confirm", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/mfa/disable", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/mfa/enroll", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/mfa/recovery-codes", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/oidc/link", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/oidc/mfa", SIGN_IN),
    (
        "GET /{keyword}/api/v1/auth/oidc/{provider}/callback",
        SIGN_IN,
    ),
    ("GET /{keyword}/api/v1/auth/oidc/{provider}/start", SIGN_IN),
    ("GET /{keyword}/api/v1/auth/oidc/providers", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/refresh", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/reset-confirm", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/reset-request", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/signup", SIGN_IN),
    ("POST /{keyword}/api/v1/auth/signup/verify", SIGN_IN),
    (
        "GET /{keyword}/api/v1/billing/invoices/open",
        Parity::Action(CUSTOMER_INVOICE_OPEN),
    ),
    (
        "POST /{keyword}/api/v1/billing/invoices/{id}/pay",
        Parity::Action(CUSTOMER_INVOICE_PAY),
    ),
    (
        "GET /{keyword}/api/v1/billing/payment-methods",
        Parity::Action(CUSTOMER_PAYMENT_METHOD_LIST),
    ),
    (
        "DELETE /{keyword}/api/v1/billing/payment-methods/{id}",
        Parity::Action(CUSTOMER_PAYMENT_METHOD_REMOVE),
    ),
    (
        "GET /{keyword}/api/v1/billing/subscriptions",
        Parity::Action(CUSTOMER_SUBSCRIPTION_LIST),
    ),
    (
        "POST /{keyword}/api/v1/billing/subscriptions/{id}/cancel",
        Parity::Action(CUSTOMER_SUBSCRIPTION_CANCEL),
    ),
    (
        "POST /{keyword}/api/v1/billing/subscriptions/{id}/quantity",
        Parity::Action(CUSTOMER_SUBSCRIPTION_QUANTITY),
    ),
    (
        "GET /{keyword}/api/v1/fulfilment/orders/{order_id}",
        Parity::Action(CUSTOMER_ORDER_TRACK),
    ),
    ("GET /{keyword}/api/v1/me", PROFILE),
    ("PATCH /{keyword}/api/v1/me", PROFILE),
    ("GET /{keyword}/api/v1/me/consent", PROFILE),
    ("POST /{keyword}/api/v1/me/consent", PROFILE),
    ("POST /{keyword}/api/v1/me/erasure-request", PRIVACY),
    ("GET /{keyword}/api/v1/me/identities", SIGN_IN),
    ("DELETE /{keyword}/api/v1/me/identities/{id}", SIGN_IN),
    ("POST /{keyword}/api/v1/me/password", SIGN_IN),
    ("GET /{keyword}/api/v1/me/privacy-requests", PRIVACY),
    ("POST /{keyword}/api/v1/me/privacy-requests", PRIVACY),
    ("GET /{keyword}/api/v1/me/sessions", SESSIONS),
    ("POST /{keyword}/api/v1/me/sessions/end-others", SESSIONS),
    ("DELETE /{keyword}/api/v1/me/sessions/{id}", SESSIONS),
    (
        "GET /{keyword}/api/v1/metadata",
        Parity::Action("customer.record.types"),
    ),
    (
        "GET /{keyword}/api/v1/metadata/{entity}",
        Parity::Action("customer.record.types"),
    ),
    ("GET /{keyword}/api/v1/pages", PUBLIC_PAGE),
    ("GET /{keyword}/api/v1/pages/{name}", PUBLIC_PAGE),
    ("POST /{keyword}/api/v1/partner/applications", PARTNER),
    ("POST /{keyword}/api/v1/partner/leads/{id}/accept", PARTNER),
    ("POST /{keyword}/api/v1/partner/leads/{id}/reject", PARTNER),
    ("GET /{keyword}/api/v1/partner/members", PARTNER),
    ("POST /{keyword}/api/v1/partner/members", PARTNER),
    (
        "POST /{keyword}/api/v1/partner/members/{id}/deactivate",
        PARTNER,
    ),
    ("GET /{keyword}/api/v1/partner/statement", PARTNER),
    (
        "GET /{keyword}/api/v1/records/{entity}",
        Parity::Action("customer.record.list"),
    ),
    (
        "POST /{keyword}/api/v1/records/{entity}",
        Parity::Action("customer.record.create"),
    ),
    (
        "GET /{keyword}/api/v1/records/{entity}/{id}",
        Parity::Action("customer.record.get"),
    ),
    (
        "DELETE /{keyword}/api/v1/records/{entity}/{id}",
        Parity::Action("customer.record.delete"),
    ),
    (
        "PATCH /{keyword}/api/v1/records/{entity}/{id}",
        Parity::Action("customer.record.update"),
    ),
    (
        "GET /{keyword}/api/v1/records/{entity}/{id}/files/{field}",
        FILES,
    ),
    (
        "POST /{keyword}/api/v1/records/{entity}/{id}/files/{field}/upload-session",
        FILES,
    ),
    (
        "GET /{keyword}/api/v1/records/{entity}/{id}/files/{field}/upload-session/{session_id}",
        FILES,
    ),
    (
        "POST /{keyword}/api/v1/records/{entity}/{id}/files/{field}/upload-session/{session_id}/finalize",
        FILES,
    ),
    (
        "GET /{keyword}/api/v1/shop/cart",
        Parity::Action(CUSTOMER_SHOP_CART),
    ),
    (
        "POST /{keyword}/api/v1/shop/cart/checkout",
        Parity::Action(CUSTOMER_SHOP_CHECKOUT),
    ),
    (
        "PUT /{keyword}/api/v1/shop/cart/lines/{product_id}",
        Parity::Action(CUSTOMER_SHOP_SET_LINE),
    ),
    (
        "GET /{keyword}/api/v1/shop/catalogue",
        Parity::Action(CUSTOMER_SHOP_CATALOGUE),
    ),
    ("GET /{keyword}/api/v1/shop/guest/catalogue", GUEST),
    ("POST /{keyword}/api/v1/shop/guest/confirm", GUEST),
    ("POST /{keyword}/api/v1/shop/guest/start", GUEST),
    (
        "GET /{keyword}/api/v1/shop/orders",
        Parity::Action(CUSTOMER_ORDER_LIST),
    ),
    (
        "GET /{keyword}/api/v1/shop/products/{product_id}/reviews",
        PUBLIC_PAGE,
    ),
    (
        "POST /{keyword}/api/v1/shop/reviews",
        Parity::Action(CUSTOMER_SHOP_REVIEW),
    ),
    (
        "GET /{keyword}/api/v1/shop/shipping",
        Parity::Reason(
            "shipping options and their prices are worked out at checkout from the cart; the chat's \
         checkout uses the same rules",
        ),
    ),
];

const EMPTY_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}"#;

const INVOICE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "invoice_id": { "type": "string", "format": "uuid", "description": "From customer.invoice.open." }
  },
  "required": ["invoice_id"],
  "additionalProperties": false
}"#;

const QUANTITY_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "subscription_id": { "type": "string", "format": "uuid", "description": "From customer.subscription.list." },
    "line_id": { "type": "string", "format": "uuid", "description": "The line to change, from customer.subscription.list." },
    "quantity": { "type": "string", "description": "The new quantity, such as \"5\"." }
  },
  "required": ["subscription_id", "line_id", "quantity"],
  "additionalProperties": false
}"#;

const CANCEL_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "subscription_id": { "type": "string", "format": "uuid", "description": "From customer.subscription.list." },
    "reason": { "type": "string", "description": "Why, in the customer's words." }
  },
  "required": ["subscription_id", "reason"],
  "additionalProperties": false
}"#;

const METHOD_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "payment_method_id": { "type": "string", "format": "uuid", "description": "From customer.payment_method.list." }
  },
  "required": ["payment_method_id"],
  "additionalProperties": false
}"#;

const ORDER_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "order_id": { "type": "string", "format": "uuid", "description": "From customer.order.list." }
  },
  "required": ["order_id"],
  "additionalProperties": false
}"#;

const CATALOGUE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "search": { "type": "string", "description": "Part of a product's name or SKU." }
  },
  "additionalProperties": false
}"#;

const SET_LINE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "product_id": { "type": "string", "format": "uuid", "description": "From customer.shop.catalogue." },
    "quantity": { "type": "string", "description": "How many, such as \"2\"; \"0\" takes it out." }
  },
  "required": ["product_id", "quantity"],
  "additionalProperties": false
}"#;

const CHECKOUT_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "coupon": { "type": "string", "description": "A coupon code the customer gave." }
  },
  "additionalProperties": false
}"#;

const REVIEW_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "product_id": { "type": "string", "format": "uuid", "description": "A product the customer received." },
    "rating": { "type": "integer", "minimum": 1, "maximum": 5 },
    "text": { "type": "string", "description": "The review in the customer's words." }
  },
  "required": ["product_id", "rating"],
  "additionalProperties": false
}"#;

const FLOW_RUN_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "kind": { "type": "string", "enum": ["flow", "custom_action"], "description": "From customer.flow.list." },
    "name": { "type": "string", "description": "From customer.flow.list." },
    "input": { "type": "object", "description": "The values its input schema asks for, from the customer." }
  },
  "required": ["kind", "name"],
  "additionalProperties": false
}"#;

fn read(id: &'static str, description: &'static str, schema: &'static str) -> ActionDescriptor {
    ActionDescriptor::new(
        id,
        description,
        RiskTier::Read,
        Effect::Read,
        RetryClass::Idempotent,
        MODULE_CORE,
        &[],
    )
    .input_schema(schema)
}

fn write(id: &'static str, description: &'static str, schema: &'static str) -> ActionDescriptor {
    ActionDescriptor::new(
        id,
        description,
        RiskTier::Reversible,
        Effect::Write,
        RetryClass::RequiresKey,
        MODULE_CORE,
        &[],
    )
    .input_schema(schema)
    .agent_must_confirm()
}

pub fn descriptors() -> Vec<ActionDescriptor> {
    vec![
        read(
            CUSTOMER_INVOICE_OPEN,
            "List the signed-in customer's invoices that still have an amount to pay, oldest due \
             first. Do NOT use it for paid invoices: those are records (customer.record.list).",
            EMPTY_SCHEMA,
        ),
        write(
            CUSTOMER_INVOICE_PAY,
            "Make a payment link for one of the customer's open invoices and give it to them: \
             they pay on the page it opens. NEVER ask for or accept card details in the chat. The customer is asked to confirm first.",
            INVOICE_SCHEMA,
        ),
        read(
            CUSTOMER_SUBSCRIPTION_LIST,
            "List the signed-in customer's subscriptions with their lines and coming charges.",
            EMPTY_SCHEMA,
        ),
        write(
            CUSTOMER_SUBSCRIPTION_QUANTITY,
            "Change the quantity of one line of the customer's subscription, from today. The \
             customer is asked to confirm before anything changes, so do NOT also ask them.",
            QUANTITY_SCHEMA,
        ),
        write(
            CUSTOMER_SUBSCRIPTION_CANCEL,
            "Cancel one of the customer's subscriptions at the end of its term (never at once), \
             only when they ask for it. The customer is asked to confirm first.",
            CANCEL_SCHEMA,
        ),
        read(
            CUSTOMER_PAYMENT_METHOD_LIST,
            "List the customer's saved payment methods: brand, last four digits and expiry.",
            EMPTY_SCHEMA,
        ),
        write(
            CUSTOMER_PAYMENT_METHOD_REMOVE,
            "Remove one of the customer's saved payment methods, only when they ask. The \
             customer is asked to confirm first.",
            METHOD_SCHEMA,
        ),
        read(
            CUSTOMER_ORDER_LIST,
            "List the signed-in customer's orders, newest first.",
            EMPTY_SCHEMA,
        ),
        read(
            CUSTOMER_ORDER_TRACK,
            "Where one of the customer's orders is: each line's status, its shipments and their \
             tracking numbers. List the orders first for the id.",
            ORDER_SCHEMA,
        ),
        read(
            CUSTOMER_SHOP_CATALOGUE,
            "Find products on sale to the signed-in customer, at their prices.",
            CATALOGUE_SCHEMA,
        ),
        read(
            CUSTOMER_SHOP_CART,
            "Show the customer's open cart.",
            EMPTY_SCHEMA,
        ),
        write(
            CUSTOMER_SHOP_SET_LINE,
            "Put a product in the customer's cart, change how many, or take it out with \"0\". \
             Nothing is ordered until checkout. The customer is asked to confirm first.",
            SET_LINE_SCHEMA,
        ),
        write(
            CUSTOMER_SHOP_CHECKOUT,
            "Order what is in the customer's cart. Show them the cart first. The customer is \
             asked to confirm before the order is made.",
            CHECKOUT_SCHEMA,
        ),
        write(
            CUSTOMER_SHOP_REVIEW,
            "Send the customer's review of a product they received; staff publish it. The \
             customer is asked to confirm first.",
            REVIEW_SCHEMA,
        ),
        read(
            CUSTOMER_FLOW_LIST,
            "List the services this person may start here, such as booking a visit, with the \
             values each one needs.",
            EMPTY_SCHEMA,
        ),
        write(
            CUSTOMER_FLOW_RUN,
            "Start one of the services from customer.flow.list with the values the person gave. \
             Do NOT invent a value; ask for it. The person is asked to confirm first.",
            FLOW_RUN_SCHEMA,
        ),
    ]
}

pub(crate) fn executors() -> Vec<Box<dyn Action>> {
    TASK_ACTIONS
        .iter()
        .map(|id| Box::new(CustomerTask(id)) as Box<dyn Action>)
        .collect()
}

/// Whether `id` is one of these actions.
pub fn is_task_action(id: &str) -> bool {
    TASK_ACTIONS.contains(&id)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct InvoiceArgs {
    invoice_id: Uuid,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct QuantityArgs {
    subscription_id: Uuid,
    line_id: Uuid,
    quantity: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CancelArgs {
    subscription_id: Uuid,
    reason: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct MethodArgs {
    payment_method_id: Uuid,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct OrderArgs {
    order_id: Uuid,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct CatalogueArgs {
    #[serde(default)]
    search: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SetLineArgs {
    product_id: Uuid,
    quantity: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckoutArgs {
    #[serde(default)]
    coupon: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewArgs {
    product_id: Uuid,
    rating: i32,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FlowRunArgs {
    kind: String,
    name: String,
    #[serde(default)]
    input: Map<String, Value>,
}

fn parse<T: serde::de::DeserializeOwned>(args: &Value) -> Result<T, AppError> {
    let args = if args.is_null() {
        json!({})
    } else {
        args.clone()
    };
    serde_json::from_value(args)
        .map_err(|e| AppError::Validation(format!("invalid action arguments: {e}")))
}

fn to_value<T: serde::Serialize>(value: T) -> Result<Value, AppError> {
    serde_json::to_value(value).map_err(AppError::internal)
}

/// A list, at most [`MAX_ITEMS`] long, saying when there were more.
fn listed<T: serde::Serialize>(items: Vec<T>) -> Result<Value, AppError> {
    let more = items.len() > MAX_ITEMS;
    let items: Vec<T> = items.into_iter().take(MAX_ITEMS).collect();
    Ok(json!({ "items": to_value(items)?, "more": more }))
}

/// One answer for "switched off here", "no account" and "not theirs", so a
/// miss tells the model nothing about other customers.
fn plainly(error: AppError) -> AppError {
    match error {
        AppError::NotFound | AppError::Forbidden => AppError::Validation(
            "that is not available for this person here, or there is no such item".to_owned(),
        ),
        other => other,
    }
}

/// The chat session an invocation runs under, and the person it speaks for,
/// when the live setting gives them `action`.
async fn caller(
    state: &EngineState,
    ctx: &ActionContext,
    action: &str,
) -> Result<(Uuid, BotCaller), AppError> {
    let session = ctx
        .agent_session_id
        .filter(|_| ctx.anonymous_channel)
        .ok_or(AppError::Forbidden)?;
    let resolved = crate::customer_access::resolve(&state.base.db, session)
        .await?
        .filter(|r| r.actions.contains(&action))
        .ok_or_else(|| {
            AppError::Validation("this is not available to this person in this chat".to_owned())
        })?;
    if !resolved.caller.signed_in && !VISITOR_TASKS.contains(&action) {
        return Err(AppError::Validation(
            "the person has to sign in first: ask them to".to_owned(),
        ));
    }
    if !TASK_READS.contains(&action) {
        crate::write_guard::enforce_write_caps(
            state,
            session,
            action,
            WRITES_PER_DAY,
            WRITES_PER_MINUTE,
        )
        .await?;
        if !resolved.caller.signed_in {
            crate::write_guard::enforce_visitor_portal_cap(state, resolved.caller.portal.id)
                .await?;
        }
    }
    Ok((session, resolved.caller))
}

/// What the role of `caller` was given, with what the model needs to run
/// each: a custom action's description and input schema. A custom action
/// that is not loaded, or is not a flow, is left out.
async fn flows_for(state: &EngineState, caller: &BotCaller) -> Result<Vec<Value>, AppError> {
    let Some(role) = caller.principal.role_id else {
        return Ok(Vec::new());
    };
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    let given = roles::role_flows(&mut conn, role).await?;
    Ok(given
        .into_iter()
        .filter_map(|given| match given.kind {
            FlowKind::Flow => Some(json!({ "kind": "flow", "name": given.name })),
            FlowKind::CustomAction => {
                let action = crate::custom_action::get(&given.name)?;
                action.flow()?;
                let descriptor = action.descriptor();
                Some(json!({
                    "kind": "custom_action",
                    "name": given.name,
                    "description": descriptor.description,
                    "input_schema": serde_json::from_str::<Value>(descriptor.input_schema)
                        .unwrap_or(Value::Null),
                }))
            }
        })
        .collect())
}

/// Starts what `args` names, when the caller's role was given it.
async fn run_flow(
    state: &EngineState,
    session: Uuid,
    caller: &BotCaller,
    args: FlowRunArgs,
) -> Result<Value, AppError> {
    let kind = FlowKind::parse(&args.kind)?;
    let role = caller
        .principal
        .role_id
        .ok_or_else(|| plainly(AppError::NotFound))?;
    let given = {
        let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
        roles::role_flows(&mut conn, role).await?
    };
    if !given.iter().any(|g| g.kind == kind && g.name == args.name) {
        return Err(plainly(AppError::NotFound));
    }
    let input = Value::Object(args.input);
    let flow = match kind {
        FlowKind::Flow => args.name.clone(),
        FlowKind::CustomAction => {
            let action =
                crate::custom_action::get(&args.name).ok_or_else(|| plainly(AppError::NotFound))?;
            let errors =
                crate::custom_action::validate_args(action.descriptor().input_schema, &input);
            if !errors.is_empty() {
                let said: Vec<String> = errors
                    .iter()
                    .map(|e| format!("{}: {}", e.field, e.message))
                    .collect();
                return Err(AppError::Validation(said.join("; ")));
            }
            action
                .flow()
                .map(str::to_owned)
                .ok_or(AppError::FeatureUnavailable)?
        }
    };
    let service_user = attome_portal::provision::service_user(&state.base.db, caller.portal.id)
        .await?
        .ok_or_else(|| plainly(AppError::NotFound))?;
    let account = if caller.signed_in {
        portal::account_of(state, caller.principal.user_id).await?
    } else {
        None
    };
    let mut context = match input {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    // Who is asking comes from the chat's sign-in, never from the model.
    context.insert(
        "_portal".to_owned(),
        json!({
            "webportal_id": caller.portal.id,
            "signed_in": caller.signed_in,
            "portal_user_id": caller.signed_in.then_some(caller.principal.user_id),
            "account_id": account,
            "agent_session_id": session,
        }),
    );
    let starter = state
        .workflow_starter
        .as_ref()
        .ok_or(AppError::FeatureUnavailable)?;
    let instance_id = starter
        .start(
            state,
            WorkflowStartRequest {
                definition_logicalname: flow,
                started_by: service_user,
                correlation_entity_id: None,
                context: Value::Object(context),
            },
        )
        .await?;
    Ok(
        json!({ "kind": kind.as_str(), "name": args.name, "started": true, "instance_id": instance_id }),
    )
}

type ActionFuture<'a> = Pin<Box<dyn Future<Output = Result<ActionResult, AppError>> + Send + 'a>>;

/// Every action here: one executor, dispatched on its id.
pub(crate) struct CustomerTask(&'static str);

impl CustomerTask {
    async fn run(
        &self,
        state: &EngineState,
        ctx: &ActionContext,
        args: &Value,
    ) -> Result<Value, AppError> {
        let action = self.0;
        let (session, caller) = caller(state, ctx, action).await?;
        let who = &caller.principal;
        let answer = match action {
            CUSTOMER_INVOICE_OPEN => listed(portal::open_invoices(state, who).await?),
            CUSTOMER_INVOICE_PAY => {
                let a: InvoiceArgs = parse(args)?;
                let link = portal::pay_invoice(state, who, a.invoice_id).await?;
                Ok(json!({
                    "payment_link": link.url,
                    "expires_at": link.expires_at,
                    "note": "give the customer this link; they pay on its page",
                }))
            }
            CUSTOMER_SUBSCRIPTION_LIST => listed(portal::subscriptions(state, who).await?),
            CUSTOMER_SUBSCRIPTION_QUANTITY => {
                let a: QuantityArgs = parse(args)?;
                let done =
                    portal::change_quantity(state, who, a.subscription_id, a.line_id, &a.quantity)
                        .await?;
                Ok(
                    json!({ "changed": true, "amendment_id": done.amendment_id, "charges": done.charges }),
                )
            }
            CUSTOMER_SUBSCRIPTION_CANCEL => {
                let a: CancelArgs = parse(args)?;
                let ends_on =
                    portal::cancel_subscription(state, who, a.subscription_id, &a.reason).await?;
                Ok(json!({ "cancelled": true, "ends_on": ends_on }))
            }
            CUSTOMER_PAYMENT_METHOD_LIST => listed(portal::payment_methods(state, who).await?),
            CUSTOMER_PAYMENT_METHOD_REMOVE => {
                let a: MethodArgs = parse(args)?;
                portal::remove_payment_method(state, who, a.payment_method_id).await?;
                Ok(json!({ "removed": true }))
            }
            CUSTOMER_ORDER_LIST => listed(portal::orders(state, who).await?),
            CUSTOMER_ORDER_TRACK => {
                let a: OrderArgs = parse(args)?;
                match portal::order(state, who, a.order_id).await {
                    Ok(order) => Ok(json!({ "found": true, "order": to_value(order)? })),
                    // Another customer's order and none at all answer alike.
                    Err(AppError::NotFound) => Ok(json!({ "found": false })),
                    Err(e) => Err(e),
                }
            }
            CUSTOMER_SHOP_CATALOGUE => {
                let a: CatalogueArgs = parse(args)?;
                listed(portal::catalogue(state, who, a.search.as_deref()).await?)
            }
            CUSTOMER_SHOP_CART => to_value(portal::cart(state, who).await?),
            CUSTOMER_SHOP_SET_LINE => {
                let a: SetLineArgs = parse(args)?;
                to_value(portal::set_cart_line(state, who, a.product_id, &a.quantity).await?)
            }
            CUSTOMER_SHOP_CHECKOUT => {
                let a: CheckoutArgs = parse(args)?;
                to_value(portal::checkout(state, who, a.coupon.as_deref()).await?)
            }
            CUSTOMER_SHOP_REVIEW => {
                let a: ReviewArgs = parse(args)?;
                let review =
                    portal::review(state, who, a.product_id, a.rating, a.text.as_deref()).await?;
                Ok(json!({ "review_id": review, "status": "pending" }))
            }
            CUSTOMER_FLOW_LIST => Ok(json!({ "items": flows_for(state, &caller).await? })),
            CUSTOMER_FLOW_RUN => run_flow(state, session, &caller, parse(args)?).await,
            _ => Err(AppError::NotFound),
        };
        answer.map_err(plainly)
    }
}

impl Action for CustomerTask {
    fn id(&self) -> ActionId {
        ActionId(self.0)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move { self.run(state, ctx, args).await.map(ActionResult::plain) })
    }

    fn confirmation_proposal(&self, args: &Value) -> Option<Value> {
        TASK_CONFIRMED
            .contains(&self.0)
            .then(|| json!({ "action": self.0, "args": args }))
    }
}

/// The line the chat shows when asking the customer to confirm `action`,
/// written from the stored arguments, never the model's text. `None` for an
/// action that is not one of these.
pub fn confirm_line(action: &str, args: &Value, arabic: bool) -> Option<String> {
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect::<String>()
    };
    let line = match (action, arabic) {
        (CUSTOMER_INVOICE_PAY, false) => "Send you a link to pay this invoice".to_owned(),
        (CUSTOMER_INVOICE_PAY, true) => "إرسال رابط لدفع هذه الفاتورة".to_owned(),
        (CUSTOMER_SHOP_SET_LINE, false) => {
            format!("Set this product in your cart to {}", text("quantity"))
        }
        (CUSTOMER_SHOP_SET_LINE, true) => {
            format!("جعل كمية هذا المنتج في سلتك {}", text("quantity"))
        }
        (CUSTOMER_SUBSCRIPTION_QUANTITY, false) => {
            format!(
                "Change the quantity on your subscription to {}",
                text("quantity")
            )
        }
        (CUSTOMER_SUBSCRIPTION_QUANTITY, true) => {
            format!("تغيير الكمية في اشتراكك إلى {}", text("quantity"))
        }
        (CUSTOMER_SUBSCRIPTION_CANCEL, false) => {
            "Cancel your subscription at the end of its term".to_owned()
        }
        (CUSTOMER_SUBSCRIPTION_CANCEL, true) => "إلغاء اشتراكك في نهاية مدته".to_owned(),
        (CUSTOMER_PAYMENT_METHOD_REMOVE, false) => "Remove a saved payment method".to_owned(),
        (CUSTOMER_PAYMENT_METHOD_REMOVE, true) => "حذف وسيلة دفع محفوظة".to_owned(),
        (CUSTOMER_SHOP_CHECKOUT, false) => match text("coupon") {
            c if c.is_empty() => "Order what is in your cart".to_owned(),
            c => format!("Order what is in your cart, with coupon {c}"),
        },
        (CUSTOMER_SHOP_CHECKOUT, true) => match text("coupon") {
            c if c.is_empty() => "طلب ما في سلتك".to_owned(),
            c => format!("طلب ما في سلتك مع القسيمة {c}"),
        },
        (CUSTOMER_SHOP_REVIEW, false) => format!(
            "Send your review ({} of 5)",
            args.get("rating")
                .and_then(Value::as_i64)
                .unwrap_or_default()
        ),
        (CUSTOMER_SHOP_REVIEW, true) => format!(
            "إرسال تقييمك ({} من 5)",
            args.get("rating")
                .and_then(Value::as_i64)
                .unwrap_or_default()
        ),
        (CUSTOMER_FLOW_RUN, false) => format!("Start: {}", text("name")),
        (CUSTOMER_FLOW_RUN, true) => format!("بدء: {}", text("name")),
        _ => return None,
    };
    Some(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_task_is_registered_and_every_write_asks() {
        let descriptors = descriptors();
        assert_eq!(descriptors.len(), TASK_ACTIONS.len());
        for d in &descriptors {
            let id = d.id.as_str();
            assert!(is_task_action(id), "{id}");
            let reads = TASK_READS.contains(&id);
            let asks = TASK_CONFIRMED.contains(&id);
            assert!(reads != asks, "{id} is either a read or a write that asks");
            assert_eq!(d.effect == Effect::Read, reads, "{id}");
            assert_eq!(d.agent_must_confirm, asks, "{id}");
            assert!(
                serde_json::from_str::<Value>(d.input_schema).is_ok(),
                "{id}"
            );
        }
        assert_eq!(TASK_READS.len() + TASK_CONFIRMED.len(), TASK_ACTIONS.len());
    }

    #[test]
    fn every_parity_action_exists_and_every_route_is_listed_once() {
        let mut seen = std::collections::HashSet::new();
        for (route, parity) in PORTAL_PARITY {
            assert!(seen.insert(*route), "{route} listed twice");
            match parity {
                Parity::Action(id) => assert!(
                    is_task_action(id) || crate::actions::customer_records::is_record_action(id),
                    "{route}: {id} is not a customer action"
                ),
                Parity::Reason(why) => assert!(why.len() > 20, "{route}: say why"),
            }
        }
    }

    #[test]
    fn every_confirmed_task_has_a_line_in_both_languages() {
        let args = json!({ "quantity": "5", "rating": 4, "name": "book_visit" });
        for id in TASK_CONFIRMED {
            assert!(confirm_line(id, &args, false).is_some(), "{id}");
            assert!(confirm_line(id, &args, true).is_some(), "{id}");
        }
        assert!(confirm_line("customer.record.create", &args, false).is_none());
        assert_eq!(
            confirm_line(CUSTOMER_SUBSCRIPTION_QUANTITY, &args, false).unwrap(),
            "Change the quantity on your subscription to 5"
        );
    }

    #[test]
    fn a_miss_says_the_same_for_off_absent_and_another_customers() {
        for e in [AppError::NotFound, AppError::Forbidden] {
            match plainly(e) {
                AppError::Validation(said) => assert!(said.contains("not available")),
                other => panic!("{other:?}"),
            }
        }
    }
}
