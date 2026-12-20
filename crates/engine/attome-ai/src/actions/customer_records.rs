//! N18-T3/T9: the record actions a customer-facing bot takes for the person it
//! talks to: `customer.record.types`, `.list`, `.get`, `.create`, `.update`
//! and `.delete`.
//!
//! ## Whose permission
//!
//! A channel session runs as the channel's service principal, and **none of
//! these reads it**. Each executor resolves the person on the other side from
//! the session row (`customer_access::resolve`) and goes through the web
//! portal's own access plan, so it reaches exactly the rows and fields that
//! person's portal role grants, and the audit trail names the customer. An
//! argument can name an entity or a record, never a person.
//!
//! `gate::admissible` refuses all six outside a channel session, so no staff
//! agent, MCP client or person sees them; staff have `record.*`.
//!
//! ## Confirmation
//!
//! The three writes carry `agent_must_confirm`: the customer sees what would
//! change and answers yes in the chat (`customer_confirm`). An administrator
//! who wants a write to run without asking sets its autonomy level.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use attome_core::EngineState;
use attome_modules::MODULE_CORE;
use attome_portal::assistant;
use attome_records::access_plan::{self, AccessPlan, PortalListQuery};
use attome_types::AppError;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::customer_tasks::{
    CUSTOMER_FLOW_LIST, CUSTOMER_FLOW_RUN, CUSTOMER_INVOICE_OPEN, CUSTOMER_INVOICE_PAY,
    CUSTOMER_ORDER_LIST, CUSTOMER_ORDER_TRACK, CUSTOMER_PAYMENT_METHOD_LIST,
    CUSTOMER_PAYMENT_METHOD_REMOVE, CUSTOMER_SHOP_CART, CUSTOMER_SHOP_CATALOGUE,
    CUSTOMER_SHOP_CHECKOUT, CUSTOMER_SHOP_REVIEW, CUSTOMER_SHOP_SET_LINE,
    CUSTOMER_SUBSCRIPTION_CANCEL, CUSTOMER_SUBSCRIPTION_LIST, CUSTOMER_SUBSCRIPTION_QUANTITY,
};
use crate::context::ActionContext;
use crate::descriptor::{ActionDescriptor, ActionId, Effect, RetryClass, RiskTier};
use crate::execute::{Action, ActionResult};

pub const CUSTOMER_RECORD_TYPES: &str = "customer.record.types";
pub const CUSTOMER_RECORD_LIST: &str = "customer.record.list";
pub const CUSTOMER_RECORD_GET: &str = "customer.record.get";
pub const CUSTOMER_RECORD_CREATE: &str = "customer.record.create";
pub const CUSTOMER_RECORD_UPDATE: &str = "customer.record.update";
pub const CUSTOMER_RECORD_DELETE: &str = "customer.record.delete";
pub const CUSTOMER_RECORD_LOOKUP: &str = "customer.record.lookup";

/// The record actions here.
pub const RECORD_ACTIONS: [&str; 7] = [
    CUSTOMER_RECORD_TYPES,
    CUSTOMER_RECORD_LIST,
    CUSTOMER_RECORD_GET,
    CUSTOMER_RECORD_LOOKUP,
    CUSTOMER_RECORD_CREATE,
    CUSTOMER_RECORD_UPDATE,
    CUSTOMER_RECORD_DELETE,
];

/// The record writes, which the customer confirms.
pub const RECORD_WRITES: [&str; 3] = [
    CUSTOMER_RECORD_CREATE,
    CUSTOMER_RECORD_UPDATE,
    CUSTOMER_RECORD_DELETE,
];

/// Every action a customer-facing bot can be given: the record actions here
/// and the portal operations of `customer_tasks` (N18-T4).
pub const CUSTOMER_ACTIONS: [&str; 23] = [
    CUSTOMER_RECORD_TYPES,
    CUSTOMER_RECORD_LIST,
    CUSTOMER_RECORD_GET,
    CUSTOMER_RECORD_LOOKUP,
    CUSTOMER_RECORD_CREATE,
    CUSTOMER_RECORD_UPDATE,
    CUSTOMER_RECORD_DELETE,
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

/// Every customer write the customer confirms in the chat first.
pub const CUSTOMER_WRITES: [&str; 11] = [
    CUSTOMER_RECORD_CREATE,
    CUSTOMER_RECORD_UPDATE,
    CUSTOMER_RECORD_DELETE,
    CUSTOMER_INVOICE_PAY,
    CUSTOMER_SHOP_SET_LINE,
    CUSTOMER_SUBSCRIPTION_QUANTITY,
    CUSTOMER_SUBSCRIPTION_CANCEL,
    CUSTOMER_PAYMENT_METHOD_REMOVE,
    CUSTOMER_SHOP_CHECKOUT,
    CUSTOMER_SHOP_REVIEW,
    CUSTOMER_FLOW_RUN,
];

/// Whether `id` acts for a portal customer or visitor.
pub fn is_customer_action(id: &str) -> bool {
    CUSTOMER_ACTIONS.contains(&id)
}

/// Whether `id` is one of the record actions here.
pub fn is_record_action(id: &str) -> bool {
    RECORD_ACTIONS.contains(&id)
}

/// Writes of one kind a chat may make in a day and in a minute.
const WRITES_PER_DAY: i64 = 50;
const WRITES_PER_MINUTE: i32 = 10;
/// Records one list call returns at most.
const MAX_LIST: i64 = 25;
/// Entities one `types` call describes at most.
const MAX_TYPES: usize = 50;

const TYPES_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}"#;

const LIST_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "entity": { "type": "string", "description": "Entity name, from customer.record.types." },
    "filters": {
      "type": "object",
      "description": "Field name to the exact value it must have. Only fields marked filterable."
    },
    "order_by": { "type": "string", "description": "A filterable field to sort by." },
    "descending": { "type": "boolean", "description": "Sort from the highest or newest." },
    "page": { "type": "integer", "description": "1 is the first page." }
  },
  "required": ["entity"],
  "additionalProperties": false
}"#;

const GET_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "entity": { "type": "string", "description": "Entity name, from customer.record.types." },
    "record_id": { "type": "string", "format": "uuid", "description": "The record's id, from customer.record.list." }
  },
  "required": ["entity", "record_id"],
  "additionalProperties": false
}"#;

const CREATE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "entity": { "type": "string", "description": "Entity name, from customer.record.types." },
    "values": { "type": "object", "description": "Field name to value. Only fields marked writable." }
  },
  "required": ["entity", "values"],
  "additionalProperties": false
}"#;

const UPDATE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "entity": { "type": "string", "description": "Entity name, from customer.record.types." },
    "record_id": { "type": "string", "format": "uuid", "description": "The record to change." },
    "values": { "type": "object", "description": "Only the fields to change. Only fields marked writable." },
    "row_version": { "type": "integer", "description": "The row_version the record had when it was read." }
  },
  "required": ["entity", "record_id", "values", "row_version"],
  "additionalProperties": false
}"#;

const LOOKUP_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "entity": { "type": "string", "description": "Entity name, from customer.record.types." },
    "match": {
      "type": "object",
      "description": "Every lookup field customer.record.types lists for the entity, each with the exact value the person gave, such as the order number and the phone it was placed with."
    }
  },
  "required": ["entity", "match"],
  "additionalProperties": false
}"#;

const DELETE_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "entity": { "type": "string", "description": "Entity name, from customer.record.types." },
    "record_id": { "type": "string", "format": "uuid", "description": "The record to remove." },
    "row_version": { "type": "integer", "description": "The row_version the record had when it was read." }
  },
  "required": ["entity", "record_id", "row_version"],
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
            CUSTOMER_RECORD_TYPES,
            "List the kinds of records you can reach for the person in this chat, with their \
             fields and what you may do with each. Call it before any other customer.record \
             action. `signed_in` is false when the person has no account open here: if they ask \
             about their own records then, ask them to sign in first. Do NOT use it for policy or \
             how-to questions (search the knowledge instead).",
            TYPES_SCHEMA,
        ),
        read(
            CUSTOMER_RECORD_LIST,
            "List records the person in this chat may see, such as their orders or requests. Do \
             NOT use it to count or total a long list: it returns one page.",
            LIST_SCHEMA,
        ),
        read(
            CUSTOMER_RECORD_GET,
            "Read one record the person in this chat may see, by its id. Do NOT guess an id: list \
             first.",
            GET_SCHEMA,
        ),
        read(
            CUSTOMER_RECORD_LOOKUP,
            "Find one record by the values the person gives for every lookup field of the \
             entity (customer.record.types lists them), such as an order by its number and \
             phone. It answers the one record or found: false. Do NOT guess values or try \
             variations: failed lookups are limited.",
            LOOKUP_SCHEMA,
        ),
        write(
            CUSTOMER_RECORD_CREATE,
            "Create a record for the person in this chat, such as a request or a booking, with \
             the values they gave. Do NOT invent a value they did not give; ask for it. They are \
             asked to confirm before anything is saved, so do NOT also ask them yourself.",
            CREATE_SCHEMA,
        ),
        write(
            CUSTOMER_RECORD_UPDATE,
            "Change a record of the person in this chat. Read it first for its row_version. Do \
             NOT use it to create a record. They are asked to confirm before anything is saved, so \
             do NOT also ask them yourself.",
            UPDATE_SCHEMA,
        ),
        write(
            CUSTOMER_RECORD_DELETE,
            "Remove a record of the person in this chat, only when they explicitly ask for it. Do \
             NOT use it to cancel something that has a status: change the status instead. They are \
             asked to confirm before anything is removed.",
            DELETE_SCHEMA,
        ),
    ]
}

pub(crate) fn executors() -> Vec<Box<dyn Action>> {
    vec![
        Box::new(CustomerRecordTypes),
        Box::new(CustomerRecordList),
        Box::new(CustomerRecordGet),
        Box::new(CustomerRecordLookup),
        Box::new(CustomerRecordCreate),
        Box::new(CustomerRecordUpdate),
        Box::new(CustomerRecordDelete),
    ]
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ListArgs {
    entity: String,
    #[serde(default)]
    filters: Map<String, Value>,
    #[serde(default)]
    order_by: Option<String>,
    #[serde(default)]
    descending: bool,
    #[serde(default)]
    page: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct GetArgs {
    entity: String,
    record_id: Uuid,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct LookupArgs {
    entity: String,
    #[serde(rename = "match")]
    matching: Map<String, Value>,
}

/// Failed lookups a chat may make in an hour, and failed lookups of one
/// value (the first lookup field's) from anywhere.
const LOOKUP_MISSES_PER_CHAT: i64 = 10;
const LOOKUP_MISSES_PER_VALUE: i64 = 5;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateArgs {
    entity: String,
    values: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateArgs {
    entity: String,
    record_id: Uuid,
    values: Map<String, Value>,
    row_version: i64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteArgs {
    entity: String,
    record_id: Uuid,
    row_version: i64,
}

fn parse<T: serde::de::DeserializeOwned>(args: &Value) -> Result<T, AppError> {
    serde_json::from_value(args.clone())
        .map_err(|e| AppError::Validation(format!("invalid action arguments: {e}")))
}

fn to_value<T: serde::Serialize>(value: T) -> Result<Value, AppError> {
    serde_json::to_value(value).map_err(AppError::internal)
}

/// The channel session an invocation runs under. The gate already refused any
/// other; an executor never relies on that alone.
fn session_of(ctx: &ActionContext) -> Result<Uuid, AppError> {
    ctx.agent_session_id
        .filter(|_| ctx.anonymous_channel)
        .ok_or(AppError::Forbidden)
}

/// One answer for an entity that does not exist, is not granted or is blocked.
fn out_of_reach(entity: &str) -> AppError {
    AppError::Validation(format!(
        "'{entity}' is not available to this person; customer.record.types lists what is"
    ))
}

/// The plan `action` runs under in `session` now: refused unless the setting
/// gives the person the action and their role reaches `entity`.
pub(crate) async fn plan_for(
    state: &EngineState,
    session: Uuid,
    action: &str,
    entity: &str,
    write: bool,
) -> Result<AccessPlan, AppError> {
    let resolved = crate::customer_access::resolve(&state.base.db, session)
        .await?
        .filter(|r| r.actions.contains(&action))
        .ok_or_else(|| {
            AppError::Validation("this is not available to this person in this chat".to_owned())
        })?;
    if resolved.blocked_entities.iter().any(|e| e == entity) {
        return Err(out_of_reach(entity));
    }
    let registry = Arc::clone(&state.entities.load());
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    let plan = assistant::plan(&mut conn, &registry, &resolved.caller, entity, write).await?;
    plan.ok_or_else(|| out_of_reach(entity))
}

/// The plan of a write the person's role grants (`granted`), inside the caps
/// every chat's writes are under.
///
/// N18-T9: a visitor's role never grants a change or a removal, but a visitor
/// may change or remove `own`, a record this same chat created
/// ([`chat_created`]): the plan then allows exactly that, still inside the
/// grant's conditions and writable fields.
async fn write_plan(
    state: &EngineState,
    ctx: &ActionContext,
    action: &str,
    entity: &str,
    granted: fn(&AccessPlan) -> bool,
    own: Option<Uuid>,
) -> Result<AccessPlan, AppError> {
    let session = session_of(ctx)?;
    let mut plan = plan_for(state, session, action, entity, true).await?;
    if !granted(&plan) {
        let visitor = plan.portal_user_id.is_nil();
        let ours = match own {
            Some(id) if visitor => chat_created(state, session, entity, id).await?,
            _ => false,
        };
        if !ours {
            return Err(AppError::Validation(format!(
                "this person may not do that with '{entity}'{}",
                if visitor {
                    "; a visitor changes or removes only what this chat created"
                } else {
                    ""
                }
            )));
        }
        match action {
            CUSTOMER_RECORD_UPDATE => plan.can_update = true,
            CUSTOMER_RECORD_DELETE => plan.can_delete = true,
            _ => {}
        }
    }
    crate::write_guard::enforce_write_caps(
        state,
        session,
        action,
        WRITES_PER_DAY,
        WRITES_PER_MINUTE,
    )
    .await?;
    if plan.portal_user_id.is_nil() {
        crate::write_guard::enforce_visitor_portal_cap(state, plan.webportal_id).await?;
    }
    Ok(plan)
}

/// N18-T9: remembers that the chat `session` created `record`, so a visitor
/// may change or remove it later in the same chat.
async fn remember_created(
    state: &EngineState,
    session: Uuid,
    entity: &str,
    record: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO agent_session_created_record (agent_session_id, entity, record_id) \
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    )
    .bind(session)
    .bind(entity)
    .bind(record)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Whether the chat `session` created `record` of `entity`.
async fn chat_created(
    state: &EngineState,
    session: Uuid,
    entity: &str,
    record: Uuid,
) -> Result<bool, AppError> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_session_created_record \
                         WHERE agent_session_id = $1 AND entity = $2 AND record_id = $3)",
    )
    .bind(session)
    .bind(entity)
    .bind(record)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// A filter value as the portal's list query takes it.
fn filter_text(field: &str, value: &Value) -> Result<String, AppError> {
    match value {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        Value::Bool(b) => Ok(b.to_string()),
        _ => Err(AppError::Validation(format!(
            "the filter on '{field}' needs one value"
        ))),
    }
}

type ActionFuture<'a> = Pin<Box<dyn Future<Output = Result<ActionResult, AppError>> + Send + 'a>>;

pub(crate) struct CustomerRecordTypes;

impl Action for CustomerRecordTypes {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_TYPES)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        _args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move {
            let session = session_of(ctx)?;
            let Some(resolved) = crate::customer_access::resolve(&state.base.db, session).await?
            else {
                return Ok(ActionResult::plain(
                    json!({ "signed_in": false, "types": [] }),
                ));
            };
            let may = |action: &str| resolved.actions.contains(&action);
            let registry = Arc::clone(&state.entities.load());
            let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
            let mut types = Vec::new();
            for entity in assistant::entities(&mut conn, &resolved.caller)
                .await?
                .into_iter()
                .filter(|e| !resolved.blocked_entities.contains(e))
                .take(MAX_TYPES)
            {
                let Some(mut plan) = assistant::plan(
                    &mut conn,
                    &registry,
                    &resolved.caller,
                    &entity,
                    may(CUSTOMER_RECORD_CREATE),
                )
                .await?
                else {
                    continue;
                };
                plan.can_read &= may(CUSTOMER_RECORD_GET) || may(CUSTOMER_RECORD_LIST);
                plan.can_create &= may(CUSTOMER_RECORD_CREATE);
                plan.can_update &= may(CUSTOMER_RECORD_UPDATE);
                plan.can_delete &= may(CUSTOMER_RECORD_DELETE);
                // N18-T9: the fields a lookup of one record must match.
                let lookup = match resolved.caller.principal.role_id {
                    Some(role) if may(CUSTOMER_RECORD_LOOKUP) => {
                        attome_portal::roles::lookup_fields(&mut conn, role, &entity).await?
                    }
                    _ => Vec::new(),
                };
                if !(plan.can_read || plan.can_create || !lookup.is_empty()) {
                    continue;
                }
                let mut described = to_value(access_plan::describe(
                    &plan,
                    &registry,
                    None,
                    &BTreeMap::new(),
                ))?;
                if let Value::Object(members) = &mut described {
                    members.insert("lookup_fields".to_owned(), json!(lookup));
                }
                types.push(described);
            }
            Ok(ActionResult::plain(json!({
                "signed_in": resolved.caller.signed_in,
                "types": types,
            })))
        })
    }
}

pub(crate) struct CustomerRecordList;

impl Action for CustomerRecordList {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_LIST)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move {
            let args: ListArgs = parse(args)?;
            let session = session_of(ctx)?;
            let plan = plan_for(state, session, CUSTOMER_RECORD_LIST, &args.entity, false).await?;
            if !plan.can_read {
                return Err(out_of_reach(&args.entity));
            }
            let filters = args
                .filters
                .iter()
                .map(|(field, value)| Ok((field.clone(), filter_text(field, value)?)))
                .collect::<Result<Vec<_>, AppError>>()?;
            let page = access_plan::plan_list(
                state,
                &plan,
                PortalListQuery {
                    page: args.page.unwrap_or(1).max(1),
                    page_size: MAX_LIST,
                    filters,
                    order_by: args.order_by.map(|field| (field, args.descending)),
                },
            )
            .await?;
            Ok(ActionResult::plain(to_value(page)?))
        })
    }
}

pub(crate) struct CustomerRecordGet;

impl Action for CustomerRecordGet {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_GET)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move {
            let args: GetArgs = parse(args)?;
            let session = session_of(ctx)?;
            let plan = plan_for(state, session, CUSTOMER_RECORD_GET, &args.entity, false).await?;
            // Another customer's record and one that never existed answer alike.
            match access_plan::plan_get(state, &plan, args.record_id).await {
                Ok(record) => Ok(ActionResult::plain(
                    json!({ "found": true, "record": to_value(record)? }),
                )),
                Err(AppError::NotFound) => Ok(ActionResult::plain(json!({ "found": false }))),
                Err(e) => Err(e),
            }
        })
    }
}

pub(crate) struct CustomerRecordLookup;

impl CustomerRecordLookup {
    async fn run(
        state: &EngineState,
        ctx: &ActionContext,
        args: &Value,
    ) -> Result<Value, AppError> {
        let args: LookupArgs = parse(args)?;
        let session = session_of(ctx)?;
        let resolved = crate::customer_access::resolve(&state.base.db, session)
            .await?
            .filter(|r| r.actions.contains(&CUSTOMER_RECORD_LOOKUP))
            .ok_or_else(|| {
                AppError::Validation("this is not available to this person in this chat".to_owned())
            })?;
        if resolved.blocked_entities.iter().any(|e| e == &args.entity) {
            return Err(out_of_reach(&args.entity));
        }
        let role = resolved
            .caller
            .principal
            .role_id
            .ok_or_else(|| out_of_reach(&args.entity))?;
        let registry = Arc::clone(&state.entities.load());
        let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
        let fields = attome_portal::roles::lookup_fields(&mut conn, role, &args.entity).await?;
        if fields.is_empty() {
            return Err(out_of_reach(&args.entity));
        }
        // Every lookup field, and nothing else: fewer would make guessing easy.
        let given: std::collections::BTreeSet<&String> = args.matching.keys().collect();
        let wanted: std::collections::BTreeSet<&String> = fields.iter().collect();
        if given != wanted {
            return Err(AppError::Validation(format!(
                "a lookup of '{}' needs exactly these fields: {}",
                args.entity,
                fields.join(", ")
            )));
        }
        let mut filters = Vec::with_capacity(fields.len());
        for field in &fields {
            let value = filter_text(field, &args.matching[field])?;
            if value.trim().is_empty() {
                return Err(AppError::Validation(format!("'{field}' needs a value")));
            }
            filters.push((field.clone(), value.trim().to_owned()));
        }
        let key = format!("{}:{}", args.entity, filters[0].1.to_lowercase());
        let (by_chat, by_value): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM portal_lookup_miss \
                      WHERE agent_session_id = $1 AND missed_at > now() - interval '1 hour'), \
                    (SELECT count(*) FROM portal_lookup_miss \
                      WHERE entity = $2 AND key_hash = md5($3) \
                        AND missed_at > now() - interval '1 hour')",
        )
        .bind(session)
        .bind(&args.entity)
        .bind(&key)
        .fetch_one(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        if by_chat >= LOOKUP_MISSES_PER_CHAT || by_value >= LOOKUP_MISSES_PER_VALUE {
            return Err(AppError::Validation(
                "too many lookups found nothing; try again in an hour, or ask for a person"
                    .to_owned(),
            ));
        }
        let plan = assistant::plan(&mut conn, &registry, &resolved.caller, &args.entity, false)
            .await?
            .ok_or_else(|| out_of_reach(&args.entity))?;
        // The grant's conditions and readable fields stand; the lookup may
        // filter on exactly its fields, and reads at most one record.
        let plan = AccessPlan {
            can_read: true,
            filterable: fields.iter().cloned().collect(),
            ..plan
        };
        let page = access_plan::plan_list(
            state,
            &plan,
            PortalListQuery {
                page: 1,
                page_size: 2,
                filters,
                order_by: None,
            },
        )
        .await?;
        if let [record] = page.items.as_slice() {
            return Ok(json!({ "found": true, "record": to_value(record)? }));
        }
        // None, or more than one (the fields do not single a record out):
        // both are a miss, and say the same.
        sqlx::query(
            "WITH old AS (DELETE FROM portal_lookup_miss WHERE missed_at < now() - interval '1 day') \
             INSERT INTO portal_lookup_miss (agent_session_id, entity, key_hash) \
             VALUES ($1, $2, md5($3))",
        )
        .bind(session)
        .bind(&args.entity)
        .bind(&key)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        Ok(json!({ "found": false }))
    }
}

impl Action for CustomerRecordLookup {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_LOOKUP)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move { Self::run(state, ctx, args).await.map(ActionResult::plain) })
    }
}

pub(crate) struct CustomerRecordCreate;

impl Action for CustomerRecordCreate {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_CREATE)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move {
            let args: CreateArgs = parse(args)?;
            let plan = write_plan(
                state,
                ctx,
                CUSTOMER_RECORD_CREATE,
                &args.entity,
                |p| p.can_create,
                None,
            )
            .await?;
            let record = access_plan::plan_create(state, &plan, Value::Object(args.values)).await?;
            remember_created(state, session_of(ctx)?, &args.entity, record.id).await?;
            Ok(ActionResult::plain(json!({
                "entity": args.entity,
                "record_id": record.id,
                "record": to_value(record)?,
            })))
        })
    }

    fn confirmation_proposal(&self, args: &Value) -> Option<Value> {
        let args: CreateArgs = parse(args).ok()?;
        Some(json!({
            "action": CUSTOMER_RECORD_CREATE, "entity": args.entity, "values": args.values,
        }))
    }
}

pub(crate) struct CustomerRecordUpdate;

impl Action for CustomerRecordUpdate {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_UPDATE)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move {
            let args: UpdateArgs = parse(args)?;
            let plan = write_plan(
                state,
                ctx,
                CUSTOMER_RECORD_UPDATE,
                &args.entity,
                |p| p.can_update,
                Some(args.record_id),
            )
            .await?;
            let record = access_plan::plan_update(
                state,
                &plan,
                args.record_id,
                args.row_version,
                Value::Object(args.values),
            )
            .await?;
            Ok(ActionResult::plain(json!({
                "entity": args.entity,
                "record_id": record.id,
                "record": to_value(record)?,
            })))
        })
    }

    fn confirmation_proposal(&self, args: &Value) -> Option<Value> {
        let args: UpdateArgs = parse(args).ok()?;
        Some(json!({
            "action": CUSTOMER_RECORD_UPDATE, "entity": args.entity,
            "record_id": args.record_id, "values": args.values,
        }))
    }
}

pub(crate) struct CustomerRecordDelete;

impl Action for CustomerRecordDelete {
    fn id(&self) -> ActionId {
        ActionId(CUSTOMER_RECORD_DELETE)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> ActionFuture<'a> {
        Box::pin(async move {
            let args: DeleteArgs = parse(args)?;
            let plan = write_plan(
                state,
                ctx,
                CUSTOMER_RECORD_DELETE,
                &args.entity,
                |p| p.can_delete,
                Some(args.record_id),
            )
            .await?;
            access_plan::plan_delete(state, &plan, args.record_id, Some(args.row_version)).await?;
            Ok(ActionResult::plain(json!({
                "entity": args.entity, "record_id": args.record_id, "deleted": true,
            })))
        })
    }

    fn confirmation_proposal(&self, args: &Value) -> Option<Value> {
        let args: DeleteArgs = parse(args).ok()?;
        Some(json!({
            "action": CUSTOMER_RECORD_DELETE, "entity": args.entity, "record_id": args.record_id,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_customer_action_is_registered_and_every_write_asks() {
        let descriptors = descriptors();
        assert_eq!(descriptors.len(), RECORD_ACTIONS.len());
        for d in &descriptors {
            let id = d.id.as_str();
            assert!(is_record_action(id) && is_customer_action(id), "{id}");
            let writes = RECORD_WRITES.contains(&id);
            assert_eq!(d.effect == Effect::Write, writes, "{id}");
            assert_eq!(d.agent_must_confirm, writes, "{id}");
        }
        assert!(!is_customer_action("record.delete"));
        // The two lists are the records' and the tasks', nothing else.
        assert_eq!(
            CUSTOMER_ACTIONS.len(),
            RECORD_ACTIONS.len() + super::super::customer_tasks::TASK_ACTIONS.len()
        );
        for id in super::super::customer_tasks::TASK_ACTIONS {
            assert!(is_customer_action(id), "{id}");
        }
        for id in super::super::customer_tasks::TASK_CONFIRMED {
            assert!(CUSTOMER_WRITES.contains(&id), "{id}");
        }
    }

    #[test]
    fn a_filter_takes_one_plain_value() {
        assert_eq!(filter_text("a", &json!("open")).unwrap(), "open");
        assert_eq!(filter_text("a", &json!(3)).unwrap(), "3");
        assert!(filter_text("a", &json!(["open"])).is_err());
        assert!(filter_text("a", &json!({"$ne": 1})).is_err());
    }
}
