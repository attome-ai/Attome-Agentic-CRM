//! What the readers of the lineage graph share: the links with the names they
//! mean, and what a node is called.
//!
//! A definition says what it uses in one of two ways. A query, flow, metric or
//! dashboard names the entity and the attribute. A form, view, page or any
//! other metadata object keeps their ids (`entity:<id>`, `attribute:<id>`), so
//! that a rename never breaks it. [`LINKS`] turns both into names; a reader
//! that looks at `metadata_reference` itself misses every form and view.

use std::collections::{BTreeMap, HashMap};

use attome_types::AppError;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgConnection;
use uuid::Uuid;

use super::graph::NodeRef;
use crate::ReaderNames;

/// Every link there is (`replaced_at` NULL) or was, by name. `by_id` marks a
/// link of a metadata object: it names each field it uses on its own, so its
/// link to the entity does not mean "all of it".
pub const LINKS: &str = "( \
    SELECT r.from_kind, r.from_ref, r.from_label, r.to_kind, r.to_ref, \
           COALESCE(te.logicalname::text, ae.logicalname::text, r.to_entity) AS to_entity, \
           COALESCE(ta.logicalname::text, r.to_attribute) AS to_attribute, \
           (te.id IS NOT NULL OR ta.id IS NOT NULL) AS by_id, \
           r.edge_kind, r.confidence, r.created_at, r.replaced_at \
      FROM (SELECT from_kind, from_ref, from_label, to_kind, to_ref, to_entity, to_attribute, \
                   edge_kind, confidence, created_at, NULL::timestamptz AS replaced_at \
              FROM metadata_reference \
             UNION ALL \
            SELECT from_kind, from_ref, from_label, to_kind, to_ref, to_entity, to_attribute, \
                   edge_kind, confidence, written_at, replaced_at \
              FROM lineage_edge_history) r \
      LEFT JOIN entity_info te ON r.to_entity = 'entity:' || te.id::text \
      LEFT JOIN attribute_info ta ON r.to_entity = 'attribute:' || ta.id::text \
      LEFT JOIN entity_info ae ON ae.id = ta.entity_ref \
)";

/// The links of [`LINKS`] `l` that held at `$1` (NULL: that hold now).
pub const HELD: &str = "(CASE WHEN $1::timestamptz IS NULL THEN l.replaced_at IS NULL \
     ELSE l.created_at <= $1 AND (l.replaced_at IS NULL OR l.replaced_at > $1) END)";

/// What a node belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[schema(as = LineagePart)]
pub struct Part {
    /// `entity` (of a field, a view or a form) or `dashboard` (of a widget).
    pub kind: String,
    /// The entity's logical name, or the dashboard's id.
    #[serde(rename = "ref")]
    pub reference: String,
    pub name: String,
}

impl Part {
    /// Named in the reader's language.
    pub fn read_by(&mut self, names: &ReaderNames<'_>) {
        if self.kind == "entity" {
            self.name = names.entity(&self.reference, std::mem::take(&mut self.name));
        }
    }
}

/// What a node is called.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Named {
    /// Empty when the thing is gone.
    pub label: String,
    pub part_of: Option<Part>,
}

impl Named {
    /// The name, or `other` when the thing has none any more.
    pub fn label_or(&self, other: String) -> String {
        if self.label.is_empty() {
            other
        } else {
            self.label.clone()
        }
    }
}

/// `node`'s name and what it belongs to, in the reader's language: data by its
/// translation; a form named after its entity by the entity's name.
pub fn read_by(
    node: &NodeRef,
    label: &mut String,
    part_of: &mut Option<Part>,
    names: &ReaderNames<'_>,
) {
    if let Some(part) = part_of {
        part.read_by(names);
    }
    let given = std::mem::take(label);
    *label = match (node, part_of.as_ref()) {
        (
            NodeRef::Data {
                entity,
                attribute: None,
            },
            _,
        ) => names.entity(entity, given),
        (
            NodeRef::Data {
                entity,
                attribute: Some(attribute),
            },
            _,
        ) => names.field(entity, attribute, given),
        (NodeRef::Definition { .. }, Some(part)) if part.reference == given => part.name.clone(),
        (NodeRef::Definition { .. }, _) => given,
    };
}

/// Where the kinds of definition with a table of their own keep their names:
/// the kind, a table that must be there, and the statement that reads `$1`'s
/// id, name, and the kind, reference and name of what each belongs to. Every
/// other kind is a metadata object.
const NAMES: &[(&str, &str, &str)] = &[
    (
        "query",
        "sql_query",
        "SELECT q.id, q.record_no::text, NULL::text, NULL::text, NULL::text \
           FROM sql_query q WHERE q.id = ANY($1)",
    ),
    (
        "workflow",
        "workflow_definition",
        "SELECT w.id, w.name::text, NULL::text, NULL::text, NULL::text \
           FROM workflow_definition w WHERE w.id = ANY($1)",
    ),
    (
        "metric",
        "dashboard_metric_definition",
        "SELECT m.id, COALESCE(NULLIF(m.name::text, ''), m.key::text), NULL::text, NULL::text, \
                NULL::text \
           FROM dashboard_metric_definition m WHERE m.id = ANY($1)",
    ),
    (
        "report",
        "attome_report",
        "SELECT r.id, r.name::text, NULL::text, NULL::text, NULL::text \
           FROM attome_report r WHERE r.id = ANY($1)",
    ),
    (
        "system",
        "lineage_system",
        "SELECT s.id, s.name, NULL::text, NULL::text, NULL::text \
           FROM lineage_system s WHERE s.id = ANY($1)",
    ),
    (
        "view",
        "view",
        "SELECT v.id, v.name::text, 'entity', e.logicalname::text, \
                COALESCE(e.name, e.logicalname)::text \
           FROM \"view\" v LEFT JOIN entity_info e ON e.id = v.entity_logical_name \
          WHERE v.id = ANY($1)",
    ),
    // The graph records a dashboard's widgets, each by its own id.
    (
        "dashboard",
        "dashboard_widget",
        "SELECT w.id, w.name::text, 'dashboard', d.id::text, d.name::text \
           FROM dashboard_widget w \
           LEFT JOIN dashboard_section s ON s.id = w.section_id \
           LEFT JOIN dashboard_page p ON p.id = s.page_id \
           LEFT JOIN attome_dashboard d ON d.id = p.dashboard_id \
          WHERE w.id = ANY($1) \
         UNION ALL \
         SELECT d.id, d.name::text, NULL, NULL, NULL FROM attome_dashboard d WHERE d.id = ANY($1)",
    ),
];

/// Whether definitions of this node's kind have a table of their own: when
/// [`names`] finds nothing under the id of one, it is gone.
pub(super) fn named_by_table(node: &NodeRef) -> bool {
    matches!(node, NodeRef::Definition { kind, .. } if NAMES.iter().any(|(known, ..)| known == kind))
}

/// A metadata object's name; a form and a record type's settings belong to the
/// one entity they are for.
const OBJECT_NAMES: &str = "SELECT o.id, o.name, CASE WHEN e.id IS NOT NULL THEN 'entity' END, \
            e.logicalname::text, COALESCE(e.name, e.logicalname)::text \
       FROM metadata_object o \
       LEFT JOIN LATERAL ( \
            SELECT ei.id, ei.logicalname, ei.name FROM metadata_reference r \
              JOIN entity_info ei ON r.to_entity = 'entity:' || ei.id::text \
             WHERE r.from_kind = o.kind AND r.from_ref = o.id \
               AND o.kind IN ('form', 'entity_settings') \
             ORDER BY ei.logicalname LIMIT 1) e ON true \
      WHERE o.id = ANY($1)";

type NameRow = (
    Uuid,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// What each of `nodes` is called now, by its key. One that is gone is not in
/// the answer.
pub async fn names(
    conn: &mut PgConnection,
    nodes: &[NodeRef],
) -> Result<HashMap<String, Named>, AppError> {
    let mut entities: Vec<String> = Vec::new();
    let mut attributes: Vec<String> = Vec::new();
    let mut definitions: BTreeMap<String, Vec<Uuid>> = BTreeMap::new();
    for node in nodes {
        match node {
            NodeRef::Data { entity, attribute } => {
                entities.push(entity.clone());
                attributes.push(attribute.clone().unwrap_or_default());
            }
            NodeRef::Definition { kind, id } => {
                definitions.entry(kind.clone()).or_default().push(*id);
            }
        }
    }
    let mut out = HashMap::new();
    if !entities.is_empty() {
        let rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
            "SELECT DISTINCT n.entity, n.attribute, COALESCE(e.name, e.logicalname)::text, \
                    COALESCE(a.name, a.logicalname)::text \
               FROM unnest($1::text[], $2::text[]) AS n(entity, attribute) \
               JOIN entity_info e ON e.logicalname = n.entity \
               LEFT JOIN attribute_info a ON a.entity_ref = e.id AND a.logicalname = n.attribute",
        )
        .bind(&entities)
        .bind(&attributes)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        for (entity, attribute, entity_name, attribute_name) in rows {
            let named = if attribute.is_empty() {
                Named {
                    label: entity_name,
                    part_of: None,
                }
            } else {
                Named {
                    // A column every table has is no field of its own.
                    label: attribute_name.unwrap_or_else(|| attribute.clone()),
                    part_of: Some(Part {
                        kind: "entity".to_owned(),
                        reference: entity.clone(),
                        name: entity_name,
                    }),
                }
            };
            let node = NodeRef::Data {
                entity,
                attribute: (!attribute.is_empty()).then_some(attribute),
            };
            out.insert(node.key(), named);
        }
    }
    for (kind, ids) in definitions {
        let sql = match NAMES.iter().find(|(known, ..)| *known == kind) {
            None => OBJECT_NAMES,
            Some((_, table, sql)) => {
                if !table_exists(conn, table).await? {
                    continue;
                }
                sql
            }
        };
        let rows: Vec<NameRow> = sqlx::query_as(sql)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::internal)?;
        for (id, name, part_kind, part_ref, part_name) in rows {
            let node = NodeRef::Definition {
                kind: kind.clone(),
                id,
            };
            let part_of = part_kind.zip(part_ref).map(|(kind, reference)| Part {
                kind,
                name: part_name.unwrap_or_default(),
                reference,
            });
            out.insert(
                node.key(),
                Named {
                    label: name.unwrap_or_default().trim().to_owned(),
                    part_of,
                },
            );
        }
    }
    Ok(out)
}

/// One definition that uses something: an entity, an attribute or another
/// definition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[schema(as = LineageUse)]
pub struct Use {
    /// `query`, `view`, `form`, `workflow`, `dashboard` (a widget of one),
    /// `metric`, ...
    pub kind: String,
    pub id: Uuid,
    /// What it is called; empty when it is gone.
    pub label: String,
    /// The entity a view or a form is for, the dashboard a widget is on.
    pub part_of: Option<Part>,
    /// The attributes it uses, as far as it names them.
    pub attributes: Vec<String>,
    /// It uses the entity without naming the attributes.
    pub whole_entity: bool,
    /// Since when it does.
    pub since: DateTime<Utc>,
}

impl Use {
    /// Named in the reader's language.
    pub fn read_by(&mut self, names: &ReaderNames<'_>) {
        let node = NodeRef::Definition {
            kind: self.kind.clone(),
            id: self.id,
        };
        read_by(&node, &mut self.label, &mut self.part_of, names);
    }
}

/// [`uses_of`] for one node.
pub async fn uses(
    conn: &mut PgConnection,
    node: &NodeRef,
    limit: i64,
) -> Result<Vec<Use>, AppError> {
    let mut found = uses_of(conn, std::slice::from_ref(node), limit).await?;
    Ok(found.pop().unwrap_or_default())
}

#[derive(sqlx::FromRow)]
struct UseRow {
    /// Which of the nodes, counted from 1.
    at: i64,
    from_kind: String,
    from_ref: Uuid,
    from_label: String,
    attributes: Vec<String>,
    whole_entity: bool,
    since: DateTime<Utc>,
}

/// What uses each of `nodes` itself, one row per definition, by kind and
/// newest first, at most `limit` for one node. For an entity that is whatever
/// uses it or one of its attributes; for an attribute, whatever names it and
/// whatever uses its entity without saying which attributes.
pub async fn uses_of(
    conn: &mut PgConnection,
    nodes: &[NodeRef],
    limit: i64,
) -> Result<Vec<Vec<Use>>, AppError> {
    let (targets, attributes): (Vec<String>, Vec<String>) = nodes
        .iter()
        .map(|node| match node {
            NodeRef::Data { entity, attribute } => {
                (entity.clone(), attribute.clone().unwrap_or_default())
            }
            NodeRef::Definition { .. } => (node.key(), String::new()),
        })
        .unzip();
    let rows: Vec<UseRow> = sqlx::query_as(&format!(
        "SELECT at, from_kind, from_ref, from_label, attributes, whole_entity, since FROM ( \
             SELECT n.at, l.from_kind, l.from_ref, max(l.from_label) AS from_label, \
                    COALESCE(array_agg(DISTINCT l.to_attribute) \
                                 FILTER (WHERE l.to_attribute <> ''), '{{}}') AS attributes, \
                    bool_or(l.to_attribute = '' AND NOT l.by_id) AS whole_entity, \
                    min(l.created_at) AS since, \
                    row_number() OVER (PARTITION BY n.at \
                        ORDER BY l.from_kind, min(l.created_at) DESC, l.from_ref) AS place \
               FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS n(target, attribute, at) \
               JOIN {LINKS} l ON l.to_entity = n.target \
                AND (n.attribute = '' OR l.to_attribute = n.attribute \
                     OR (l.to_attribute = '' AND NOT l.by_id)) \
              WHERE l.replaced_at IS NULL \
              GROUP BY n.at, l.from_kind, l.from_ref) found \
          WHERE place <= $3 ORDER BY at, place"
    ))
    .bind(&targets)
    .bind(&attributes)
    .bind(limit)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let sources: Vec<NodeRef> = rows
        .iter()
        .map(|row| NodeRef::Definition {
            kind: row.from_kind.clone(),
            id: row.from_ref,
        })
        .collect();
    let named = names(conn, &sources).await?;
    let mut out: Vec<Vec<Use>> = vec![Vec::new(); nodes.len()];
    for (row, source) in rows.into_iter().zip(sources) {
        let Some(list) = usize::try_from(row.at - 1)
            .ok()
            .and_then(|at| out.get_mut(at))
        else {
            continue;
        };
        let name = named.get(&source.key()).cloned().unwrap_or_default();
        list.push(Use {
            kind: row.from_kind,
            id: row.from_ref,
            label: name.label_or(row.from_label),
            part_of: name.part_of,
            attributes: row.attributes,
            whole_entity: row.whole_entity,
            since: row.since,
        });
    }
    Ok(out)
}

/// Whether this deployment has `table`: dashboards, metrics and reports are
/// record types, made when their module is installed.
pub(super) async fn table_exists(conn: &mut PgConnection, table: &str) -> Result<bool, AppError> {
    sqlx::query_scalar("SELECT to_regclass(quote_ident($1)) IS NOT NULL")
        .bind(table)
        .fetch_one(conn)
        .await
        .map_err(AppError::internal)
}
