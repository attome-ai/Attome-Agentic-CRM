//! N18-T4: what a signed-in portal customer can do beyond their records,
//! shared by the portal's own routes and the customer bot.
//!
//! Each function takes the [`PortalPrincipal`] the caller already proved:
//! the portal routes from the request's session, the bot from the chat's
//! sign-in (`assistant::signed_in`). The account always comes from the
//! principal's contact, never from an argument, and every function refuses
//! with [`AppError::NotFound`] while its module or portal setting is off,
//! for a person with no account and for anything of another account, so a
//! miss reveals nothing. Writes run as the portal's service user
//! (`webportal.service_user_ref`, V2-D1588 (1)) with the audit event naming
//! the portal user, exactly as the routes did before; a customer never
//! gets a staff identity of their own (D-576).

use attome_billing::payment::link::LinkCreated;
use attome_billing::payment::portal::{PortalInvoice, PortalPaymentMethod};
use attome_billing::subscription::portal::PortalSubscription;
use attome_billing::subscription::service::AmendmentResult;
use attome_core::EngineState;
use attome_fulfilment::order_view::OrderFulfilment;
use attome_sales::commerce::{Cart, CatalogueItem, CheckedOut, ShopOrder};
use attome_types::AppError;
use uuid::Uuid;

use crate::auth::PortalPrincipal;

/// The account of the portal user's contact, or `None` (no crm pack, no
/// contact, or a contact with no account).
pub async fn account_of(state: &EngineState, user: Uuid) -> Result<Option<Uuid>, AppError> {
    let installed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns \
                         WHERE table_schema = current_schema() \
                           AND table_name = 'webportal_user' AND column_name = 'contact_ref')",
    )
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if !installed {
        return Ok(None);
    }
    sqlx::query_scalar(
        "SELECT c.account_ref FROM webportal_user u \
           JOIN contact c ON c.id = u.contact_ref \
          WHERE u.id = $1 AND (c.is_active IS NULL OR c.is_active = true)",
    )
    .bind(user)
    .fetch_optional(&state.base.db)
    .await
    .map(Option::flatten)
    .map_err(AppError::internal)
}

async fn account(state: &EngineState, principal: &PortalPrincipal) -> Result<Uuid, AppError> {
    account_of(state, principal.user_id)
        .await?
        .ok_or(AppError::NotFound)
}

/// The portal user's contact, when there is one.
async fn contact_of(state: &EngineState, user: Uuid) -> Result<Option<Uuid>, AppError> {
    sqlx::query_scalar("SELECT contact_ref FROM webportal_user WHERE id = $1")
        .bind(user)
        .fetch_optional(&state.base.db)
        .await
        .map(Option::flatten)
        .map_err(AppError::internal)
}

/// The name the audit event gives the person.
fn behalf(principal: &PortalPrincipal) -> String {
    format!("portal user {}", principal.user_id)
}

/// The portal's service user, resolved; `NotFound` while it has none.
async fn service_ctx(
    state: &EngineState,
    principal: &PortalPrincipal,
) -> Result<std::sync::Arc<attome_server::security::SecurityContext>, AppError> {
    let service_user = crate::provision::service_user(&state.base.db, principal.webportal_id)
        .await?
        .ok_or(AppError::NotFound)?;
    state.base.security.resolve_strict(service_user).await
}

fn billing_on(state: &EngineState, open: fn(&EngineState) -> bool) -> Result<(), AppError> {
    if state.modules.load().has(attome_modules::MODULE_BILLING) && open(state) {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

pub(crate) fn subscriptions_on(state: &EngineState) -> Result<(), AppError> {
    billing_on(state, attome_billing::subscription::portal::portal_on)
}

pub(crate) fn payments_on(state: &EngineState) -> Result<(), AppError> {
    billing_on(state, attome_billing::payment::portal::portal_on)
}

pub(crate) fn shop_on(state: &EngineState) -> Result<(), AppError> {
    if state.modules.load().has(attome_modules::MODULE_SALES)
        && attome_sales::commerce::enabled(state)
    {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

pub(crate) fn fulfilment_on(state: &EngineState) -> Result<(), AppError> {
    if state.modules.load().has(attome_modules::MODULE_FULFILMENT)
        && attome_fulfilment::customer_updates::portal_on(state)
    {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

// ── Billing ───────────────────────────────────────────────────────────────────

/// The account's subscriptions, with the lines in force and the coming charges.
pub async fn subscriptions(
    state: &EngineState,
    principal: &PortalPrincipal,
) -> Result<Vec<PortalSubscription>, AppError> {
    subscriptions_on(state)?;
    let account = account(state, principal).await?;
    attome_billing::subscription::portal::for_account(state, account).await
}

/// Sets one line of one of the account's subscriptions to `quantity`.
pub async fn change_quantity(
    state: &EngineState,
    principal: &PortalPrincipal,
    subscription: Uuid,
    line: Uuid,
    quantity: &str,
) -> Result<AmendmentResult, AppError> {
    subscriptions_on(state)?;
    let account = account(state, principal).await?;
    let quantity = attome_billing::subscription::portal::parse_quantity(quantity)?;
    let ctx = service_ctx(state, principal).await?;
    attome_billing::subscription::portal::change_quantity(
        state,
        &ctx,
        &behalf(principal),
        account,
        subscription,
        line,
        quantity,
    )
    .await
}

/// Cancels one of the account's subscriptions at the end of its term.
pub async fn cancel_subscription(
    state: &EngineState,
    principal: &PortalPrincipal,
    subscription: Uuid,
    reason: &str,
) -> Result<chrono::NaiveDate, AppError> {
    subscriptions_on(state)?;
    let account = account(state, principal).await?;
    let ctx = service_ctx(state, principal).await?;
    attome_billing::subscription::portal::cancel_at_term_end(
        state,
        &ctx,
        &behalf(principal),
        account,
        subscription,
        reason.trim(),
    )
    .await
}

/// The account's issued invoices with an amount open.
pub async fn open_invoices(
    state: &EngineState,
    principal: &PortalPrincipal,
) -> Result<Vec<PortalInvoice>, AppError> {
    payments_on(state)?;
    let account = account(state, principal).await?;
    attome_billing::payment::portal::open_invoices(state, account).await
}

/// The account's saved payment methods, without their tokens.
pub async fn payment_methods(
    state: &EngineState,
    principal: &PortalPrincipal,
) -> Result<Vec<PortalPaymentMethod>, AppError> {
    payments_on(state)?;
    let account = account(state, principal).await?;
    attome_billing::payment::portal::payment_methods(state, account).await
}

/// A payment link for one of the account's open invoices. The customer pays
/// on the hosted page it opens; no card detail passes through here.
pub async fn pay_invoice(
    state: &EngineState,
    principal: &PortalPrincipal,
    invoice: Uuid,
) -> Result<LinkCreated, AppError> {
    payments_on(state)?;
    let account = account(state, principal).await?;
    let ctx = service_ctx(state, principal).await?;
    attome_billing::payment::portal::pay_invoice(state, &ctx, &behalf(principal), account, invoice)
        .await
}

/// Removes one of the account's saved payment methods.
pub async fn remove_payment_method(
    state: &EngineState,
    principal: &PortalPrincipal,
    method: Uuid,
) -> Result<(), AppError> {
    payments_on(state)?;
    let account = account(state, principal).await?;
    let ctx = service_ctx(state, principal).await?;
    attome_billing::payment::portal::remove_method(state, &ctx, &behalf(principal), account, method)
        .await
}

// ── Orders and the shop ───────────────────────────────────────────────────────

/// One of the account's orders, line by line, with its shipments.
pub async fn order(
    state: &EngineState,
    principal: &PortalPrincipal,
    order_id: Uuid,
) -> Result<OrderFulfilment, AppError> {
    fulfilment_on(state)?;
    let account = account(state, principal).await?;
    attome_fulfilment::customer_updates::portal_order(state, account, order_id)
        .await?
        .ok_or(AppError::NotFound)
}

/// The account's orders, newest first.
pub async fn orders(
    state: &EngineState,
    principal: &PortalPrincipal,
) -> Result<Vec<ShopOrder>, AppError> {
    shop_on(state)?;
    let account = account(state, principal).await?;
    attome_sales::commerce::orders(state, account).await
}

/// The products on sale to the account, priced for it.
pub async fn catalogue(
    state: &EngineState,
    principal: &PortalPrincipal,
    search: Option<&str>,
) -> Result<Vec<CatalogueItem>, AppError> {
    shop_on(state)?;
    let account = account(state, principal).await?;
    attome_sales::commerce::catalogue(state, account, search).await
}

/// The person's open cart.
pub async fn cart(state: &EngineState, principal: &PortalPrincipal) -> Result<Cart, AppError> {
    shop_on(state)?;
    let account = account(state, principal).await?;
    attome_sales::commerce::cart(state, principal.user_id, account).await
}

/// Sets one product's quantity in the person's cart (`"0"` removes it).
pub async fn set_cart_line(
    state: &EngineState,
    principal: &PortalPrincipal,
    product: Uuid,
    quantity: &str,
) -> Result<Cart, AppError> {
    shop_on(state)?;
    let account = account(state, principal).await?;
    let quantity = attome_billing::subscription::portal::parse_quantity(quantity)?;
    attome_sales::commerce::set_line(state, principal.user_id, account, product, quantity).await
}

/// Turns the person's cart into a draft order for the account, with an
/// approval request above the shop's limit.
pub async fn checkout(
    state: &EngineState,
    principal: &PortalPrincipal,
    coupon: Option<&str>,
) -> Result<CheckedOut, AppError> {
    shop_on(state)?;
    let account = account(state, principal).await?;
    let contact = contact_of(state, principal.user_id).await?;
    let ctx = service_ctx(state, principal).await?;
    attome_sales::commerce::checkout(
        state,
        &ctx,
        &behalf(principal),
        principal.user_id,
        account,
        contact,
        coupon,
    )
    .await
}

/// Reviews a product the person received; it waits for a store person to
/// publish it. `Forbidden` without a contact.
pub async fn review(
    state: &EngineState,
    principal: &PortalPrincipal,
    product: Uuid,
    rating: i32,
    body: Option<&str>,
) -> Result<Uuid, AppError> {
    shop_on(state)?;
    // The shop needs an account, as every shop call does.
    account(state, principal).await?;
    let contact = contact_of(state, principal.user_id)
        .await?
        .ok_or(AppError::Forbidden)?;
    let ctx = service_ctx(state, principal).await?;
    attome_sales::review::submit(
        state,
        &ctx,
        &behalf(principal),
        contact,
        product,
        rating,
        body,
    )
    .await
}
