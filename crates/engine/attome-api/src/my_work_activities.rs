//! The person's own open activities as a `MyWorkProvider`: the calls,
//! meetings, visits and tasks they own that are neither done nor cancelled.
//!
//! `activity` is a platform record type; the CRM pack adds `is_completed`,
//! `activity_date` and `regarding_entity`/`regarding_id` to it. Those four are
//! read out of the row as JSON, so the one query serves a deployment with the
//! pack and one without.
//!
//! Finishing one is an ordinary change of the record, so its action names the
//! record's own `PATCH` route and the item carries the `row_version` that
//! route wants in `If-Match`.

use attome_core::{
    EngineState, MyWorkAction, MyWorkFuture, MyWorkItem, MyWorkPage, MyWorkProvider,
};
use attome_records::entity_crud::{resolve_entity, resolve_visible};
use attome_security::SecurityContextExt;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::my_work_names as names;

/// Same bounded-scan posture as `my_work_approvals::SCAN_LIMIT`.
const SCAN_LIMIT: i64 = 500;
const ENTITY: &str = "activity";

#[derive(Debug)]
pub struct ActivitiesMyWorkProvider;

#[derive(Debug, sqlx::FromRow)]
struct ActivityRow {
    id: Uuid,
    subject: Option<String>,
    activity_type: Option<String>,
    status: Option<String>,
    priority: Option<String>,
    due: Option<DateTime<Utc>>,
    about_entity: Option<String>,
    about_id: Option<String>,
    row_version: i64,
}

impl ActivityRow {
    /// The record it is about, as the key its name is looked up by.
    fn about(&self) -> Option<(String, Uuid)> {
        Some((
            self.about_entity.clone()?,
            self.about_id.as_deref()?.parse().ok()?,
        ))
    }
}

impl MyWorkProvider for ActivitiesMyWorkProvider {
    fn name(&self) -> &'static str {
        "activities"
    }

    fn count<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a SecurityContext,
    ) -> MyWorkFuture<'a, usize> {
        Box::pin(async move { Ok(own_open_activities(state, ctx, None).await?.len()) })
    }

    fn list<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a SecurityContext,
        cursor: Option<&'a str>,
        limit: usize,
    ) -> MyWorkFuture<'a, MyWorkPage> {
        Box::pin(async move {
            let rows = own_open_activities(state, ctx, None).await?;
            let offset: usize = cursor.and_then(|c| c.parse().ok()).unwrap_or(0);
            let shown = rows.iter().skip(offset).take(limit).collect::<Vec<_>>();
            let subjects =
                names::subjects(state, ctx, shown.iter().filter_map(|row| row.about())).await;
            let items = shown
                .into_iter()
                .map(|row| MyWorkItem {
                    provider: "activities".to_string(),
                    source_entity: ENTITY.to_string(),
                    record_id: row.id,
                    title: row.subject.clone().unwrap_or_default(),
                    kind: row.activity_type.clone(),
                    reference: None,
                    about: row.about().and_then(|key| subjects.get(&key).cloned()),
                    asked_by: None,
                    since: None,
                    due_date: row.due,
                    priority: row.priority.clone(),
                    state: row.status.clone().unwrap_or_else(|| "open".to_string()),
                    actions: complete_action(ctx, row.id),
                    row_version: Some(row.row_version),
                })
                .collect::<Vec<_>>();
            let next_cursor =
                (offset + items.len() < rows.len()).then(|| (offset + items.len()).to_string());
            Ok(MyWorkPage::new(items, next_cursor))
        })
    }

    fn actions<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a SecurityContext,
        record_id: Uuid,
    ) -> MyWorkFuture<'a, Vec<MyWorkAction>> {
        Box::pin(async move {
            Ok(own_open_activities(state, ctx, Some(record_id))
                .await?
                .first()
                .map(|row| complete_action(ctx, row.id))
                .unwrap_or_default())
        })
    }
}

/// The caller's own activities that are still open and that they may read,
/// the soonest due first; `only` narrows it to one of them. `count`, `list`
/// and `actions` share this, so they can never disagree.
async fn own_open_activities(
    state: &EngineState,
    ctx: &SecurityContext,
    only: Option<Uuid>,
) -> Result<Vec<ActivityRow>, AppError> {
    let Ok((entity_id, ..)) = resolve_entity(state, ENTITY).await else {
        return Ok(Vec::new());
    };
    let mut rows: Vec<ActivityRow> = sqlx::query_as(
        "SELECT a.id, a.subject, a.activity_type, a.status, a.priority, a.row_version, \
                COALESCE(a.due_at, \
                         NULLIF(to_jsonb(a) ->> 'activity_date', '')::timestamptz) AS due, \
                COALESCE(NULLIF(a.entity_name, ''), \
                         NULLIF(to_jsonb(a) ->> 'regarding_entity', '')) AS about_entity, \
                COALESCE(NULLIF(a.record_id, ''), \
                         NULLIF(to_jsonb(a) ->> 'regarding_id', '')) AS about_id \
         FROM activity a \
         WHERE a.is_active = true AND a.owner_ref = $1 \
           AND COALESCE(a.status, 'open') = 'open' AND a.completed_at IS NULL \
           AND COALESCE((to_jsonb(a) ->> 'is_completed')::boolean, false) = false \
           AND ($2::uuid IS NULL OR a.id = $2) \
         ORDER BY due ASC NULLS LAST, a.id \
         LIMIT $3",
    )
    .bind(ctx.user_id)
    .bind(only)
    .bind(SCAN_LIMIT)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let readable = resolve_visible(state, ctx, entity_id, &ids).await;
    rows.retain(|row| readable.contains_key(&row.id));
    Ok(rows)
}

fn complete_action(ctx: &SecurityContext, id: Uuid) -> Vec<MyWorkAction> {
    if !ctx.allows(ENTITY, "update") {
        return Vec::new();
    }
    vec![MyWorkAction {
        key: "complete".to_string(),
        method: "PATCH".to_string(),
        route: format!("/api/v1/{ENTITY}/{id}"),
    }]
}
