//! L5-T4: reading the lineage graph.
//!
//! Nodes are definitions (`<kind>:<id>`: a flow, stored query, metric,
//! dashboard, form, view, any model object) and data (`entity:<entity>` or
//! `entity:<entity>.<attribute>`). An edge runs from a definition to what it
//! uses ([`links::LINKS`]).
//!
//! - **Downstream** of a node is what depends on it: the definitions that use
//!   it (for an attribute, also the ones that use its entity without saying
//!   which attributes; for an entity, also the ones that use an attribute of
//!   it), then what depends on those.
//! - **Upstream** of a definition is what it uses, then what that uses when it
//!   is itself a definition (a view's query, a metric). Upstream of data is the
//!   definitions that write or derive it.
//!
//! [`walk`] goes level by level, at most [`MAX_DEPTH`] levels and
//! [`MAX_NODES`] nodes, optionally only through definition kinds in `kinds`,
//! and optionally **as of** a moment: a link counts from the time it was made
//! until the time it was replaced ([`write_edges`](super::write_edges) keeps
//! replaced ones in `lineage_edge_history`). Both ends of every edge it
//! answers are among its nodes. [`compare`] lists what changed between two
//! moments, and [`cleanup`] the links to things that are gone, the cycles
//! among definitions, and the attributes nothing uses.
//!
//! A node about people is flagged `personal`. Nodes the caller may not see are
//! left out and counted in `hidden`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgConnection;
use uuid::Uuid;

use attome_types::AppError;

use super::links::{self, HELD, LINKS, Part};
use crate::{ReaderNames, Sensitivity};

/// The deepest walk.
pub const MAX_DEPTH: u8 = 10;
/// The most nodes one walk returns.
pub const MAX_NODES: usize = 2000;
/// The most items one compare or cleanup list returns.
pub const MAX_ITEMS: usize = 2000;

/// The most links one lineage read takes: five per item.
const MAX_LINK_ROWS: usize = MAX_ITEMS * 5;

/// Which way to walk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
}

/// A node of the graph.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, utoipa::ToSchema)]
#[schema(as = LineageNodeRef)]
pub enum NodeRef {
    /// An entity, or one of its attributes.
    Data {
        entity: String,
        attribute: Option<String>,
    },
    /// A definition: its kind and id.
    Definition { kind: String, id: Uuid },
}

impl NodeRef {
    /// `entity:<e>[.<a>]` or `<kind>:<id>`.
    pub fn key(&self) -> String {
        match self {
            NodeRef::Data {
                entity,
                attribute: Some(a),
            } => format!("entity:{entity}.{a}"),
            NodeRef::Data { entity, .. } => format!("entity:{entity}"),
            NodeRef::Definition { kind, id } => format!("{kind}:{id}"),
        }
    }

    /// The node a `{kind}/{ref}` path names: `entity` with `<e>` or
    /// `<e>.<a>`, or a definition kind with its id.
    pub fn parse(kind: &str, reference: &str) -> Option<Self> {
        if kind == "entity" {
            let (entity, attribute) = match reference.split_once('.') {
                Some((e, a)) => (e, Some(a.to_owned())),
                None => (reference, None),
            };
            (!entity.is_empty()).then(|| NodeRef::Data {
                entity: entity.to_owned(),
                attribute: attribute.filter(|a| !a.is_empty()),
            })
        } else {
            let id = Uuid::parse_str(reference).ok()?;
            (!kind.is_empty() && kind.len() <= 64).then(|| NodeRef::Definition {
                kind: kind.to_owned(),
                id,
            })
        }
    }

    /// The node an edge's target names.
    fn target(to_kind: &str, to_ref: Option<Uuid>, to_entity: &str, to_attribute: &str) -> NodeRef {
        if to_kind != "entity"
            && let Some(id) = to_ref
        {
            return NodeRef::Definition {
                kind: to_kind.to_owned(),
                id,
            };
        }
        if let Some((kind, id)) = to_entity.split_once(':')
            && let Ok(id) = Uuid::parse_str(id)
        {
            return NodeRef::Definition {
                kind: kind.to_owned(),
                id,
            };
        }
        NodeRef::Data {
            entity: to_entity.to_owned(),
            attribute: (!to_attribute.is_empty()).then(|| to_attribute.to_owned()),
        }
    }
}

/// A node as a walk reports it.
#[derive(Debug, Clone, Serialize, utoipa::ToSchema)]
#[schema(as = LineageNode)]
pub struct Node {
    pub key: String,
    pub node: NodeRef,
    /// What it is called; empty when it is gone.
    pub label: String,
    /// The entity an attribute, a view or a form belongs to, the dashboard a
    /// widget is on.
    pub part_of: Option<Part>,
    /// How many links away from the start it is.
    pub depth: u8,
    /// An attribute that holds data about people, or a definition that uses
    /// one.
    pub personal: bool,
}

impl Node {
    /// Named in the reader's language.
    pub fn read_by(&mut self, names: &ReaderNames<'_>) {
        links::read_by(&self.node, &mut self.label, &mut self.part_of, names);
    }
}

/// What one end of an edge is called.
#[derive(Debug, Clone, Serialize, utoipa::ToSchema)]
#[schema(as = LineageNodeName)]
pub struct NodeName {
    pub key: String,
    #[serde(skip)]
    pub node: NodeRef,
    /// Empty when it is gone.
    pub label: String,
    pub part_of: Option<Part>,
}

impl NodeName {
    /// Named in the reader's language.
    pub fn read_by(&mut self, names: &ReaderNames<'_>) {
        links::read_by(&self.node, &mut self.label, &mut self.part_of, names);
    }
}

/// An edge as a walk reports it: `from` uses `to`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, utoipa::ToSchema)]
#[schema(as = LineageGraphEdge)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    pub edge_kind: String,
    pub confidence: String,
}

/// A walk's result.
#[derive(Debug, Clone, Default, Serialize, utoipa::ToSchema)]
#[schema(as = LineageGraph)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<GraphEdge>,
    /// Nodes the caller may not see, counted only.
    pub hidden: usize,
    /// There is more than was read.
    pub truncated: bool,
}

/// A link as the readers here take it ([`LINK_COLUMNS`]).
#[derive(sqlx::FromRow)]
struct LinkRow {
    from_kind: String,
    from_ref: Uuid,
    from_label: String,
    to_kind: String,
    to_ref: Option<Uuid>,
    to_entity: String,
    to_attribute: String,
    edge_kind: String,
    confidence: String,
}

const LINK_COLUMNS: &str = "l.from_kind, l.from_ref, l.from_label, l.to_kind, l.to_ref, \
     l.to_entity, l.to_attribute, l.edge_kind, l.confidence";

impl LinkRow {
    /// The definition that uses [`Self::target`].
    fn source(&self) -> NodeRef {
        NodeRef::Definition {
            kind: self.from_kind.clone(),
            id: self.from_ref,
        }
    }

    fn target(&self) -> NodeRef {
        NodeRef::target(
            &self.to_kind,
            self.to_ref,
            &self.to_entity,
            &self.to_attribute,
        )
    }

    fn edge(&self) -> GraphEdge {
        GraphEdge {
            from: self.source().key(),
            to: self.target().key(),
            edge_kind: self.edge_kind.clone(),
            confidence: self.confidence.clone(),
        }
    }
}

/// `nodes` as the statements below bind them: the definitions' keys, and the
/// entities and attributes (empty for the entity itself).
fn bound(nodes: &[NodeRef]) -> (Vec<String>, Vec<String>, Vec<String>) {
    let (mut keys, mut entities, mut attributes) = (Vec::new(), Vec::new(), Vec::new());
    for node in nodes {
        match node {
            NodeRef::Definition { .. } => keys.push(node.key()),
            NodeRef::Data { entity, attribute } => {
                entities.push(entity.clone());
                attributes.push(attribute.clone().unwrap_or_default());
            }
        }
    }
    (keys, entities, attributes)
}

/// Whether a link points into one of the data nodes `$3`, `$4`: at the
/// attribute itself, at any attribute of an entity, or at an attribute's entity
/// without naming the attributes.
const INTO_DATA: &str = "l.to_kind = 'entity' AND EXISTS ( \
     SELECT 1 FROM unnest($3::text[], $4::text[]) AS n(entity, attribute) \
      WHERE n.entity = l.to_entity \
        AND (n.attribute = '' OR n.attribute = l.to_attribute \
             OR (l.to_attribute = '' AND NOT l.by_id)))";

/// The links `statement` chooses. It reads the moment as `$1` and `nodes` as
/// `$2` to `$4` ([`bound`]).
async fn read_links(
    conn: &mut PgConnection,
    statement: &str,
    nodes: &[NodeRef],
    at: Option<DateTime<Utc>>,
) -> Result<Vec<LinkRow>, AppError> {
    let (keys, entities, attributes) = bound(nodes);
    sqlx::query_as(statement)
        .bind(at)
        .bind(keys)
        .bind(entities)
        .bind(attributes)
        .fetch_all(conn)
        .await
        .map_err(AppError::internal)
}

/// The links into `nodes`.
async fn into(
    conn: &mut PgConnection,
    nodes: &[NodeRef],
    at: Option<DateTime<Utc>>,
) -> Result<Vec<LinkRow>, AppError> {
    let statement = format!(
        "SELECT {LINK_COLUMNS} FROM {LINKS} l \
          WHERE {HELD} AND (l.to_entity = ANY($2) OR ({INTO_DATA})) \
          ORDER BY l.from_kind, l.from_ref, l.to_entity, l.to_attribute LIMIT {MAX_LINK_ROWS}"
    );
    read_links(conn, &statement, nodes, at).await
}

/// The links upstream of `nodes`: what its definitions use, and what writes or
/// derives its data.
async fn upstream(
    conn: &mut PgConnection,
    nodes: &[NodeRef],
    at: Option<DateTime<Utc>>,
) -> Result<Vec<LinkRow>, AppError> {
    let statement = format!(
        "SELECT {LINK_COLUMNS} FROM {LINKS} l \
          WHERE {HELD} AND (l.from_kind || ':' || l.from_ref::text = ANY($2) \
                OR (l.edge_kind IN ('writes', 'derives') AND {INTO_DATA})) \
          ORDER BY l.from_kind, l.from_ref, l.to_entity, l.to_attribute LIMIT {MAX_LINK_ROWS}"
    );
    read_links(conn, &statement, nodes, at).await
}

/// The graph records a dashboard's links by its widgets: a walk from the
/// dashboard starts at every one of them.
async fn widgets_of(conn: &mut PgConnection, start: &NodeRef) -> Result<Vec<NodeRef>, AppError> {
    let NodeRef::Definition { kind, id } = start else {
        return Ok(Vec::new());
    };
    if kind != "dashboard" || !links::table_exists(conn, "dashboard_widget").await? {
        return Ok(Vec::new());
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT w.id FROM dashboard_widget w \
           JOIN dashboard_section s ON s.id = w.section_id \
           JOIN dashboard_page p ON p.id = s.page_id \
          WHERE p.dashboard_id = $1 AND w.is_active = true ORDER BY w.id",
    )
    .bind(id)
    .fetch_all(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(ids
        .into_iter()
        .map(|id| NodeRef::Definition {
            kind: kind.clone(),
            id,
        })
        .collect())
}

/// The nodes a walk has found, each once, at the depth it was first met.
#[derive(Default)]
struct Found {
    nodes: Vec<(NodeRef, u8)>,
    seen: HashSet<String>,
    /// More were met than [`MAX_NODES`].
    full: bool,
}

impl Found {
    /// Takes `node` in; `true` when it is new. A node beyond the limit is left
    /// out, and `false`.
    fn take(&mut self, node: &NodeRef, depth: u8) -> bool {
        let key = node.key();
        if self.seen.contains(&key) {
            return false;
        }
        if self.nodes.len() >= MAX_NODES {
            self.full = true;
            return false;
        }
        self.seen.insert(key);
        self.nodes.push((node.clone(), depth));
        true
    }

    fn has(&self, node: &NodeRef) -> bool {
        self.seen.contains(&node.key())
    }
}

/// Walks the graph from `start`, as it stood at `at` (now without one).
/// `visible` says whether the caller may see a node; a hidden node is counted
/// and not walked through.
#[allow(clippy::too_many_arguments)]
pub async fn walk(
    conn: &mut PgConnection,
    start: &NodeRef,
    direction: Direction,
    depth: u8,
    kinds: Option<&[String]>,
    at: Option<DateTime<Utc>>,
    visible: impl Fn(&NodeRef) -> bool,
) -> Result<Graph, AppError> {
    let allowed = |n: &NodeRef| match (n, kinds) {
        (NodeRef::Definition { kind, .. }, Some(kinds)) => kinds.iter().any(|k| k == kind),
        _ => true,
    };
    let mut level = vec![start.clone()];
    level.extend(widgets_of(conn, start).await?);
    let mut found = Found::default();
    for node in &level {
        found.take(node, 0);
    }
    let mut hidden: HashSet<String> = HashSet::new();
    let mut edges: BTreeSet<GraphEdge> = BTreeSet::new();
    // The names the links carry, for a definition that is gone.
    let mut given: HashMap<String, String> = HashMap::new();
    let mut truncated = false;
    for step in 1..=depth.clamp(1, MAX_DEPTH) {
        if level.is_empty() {
            break;
        }
        let rows = match direction {
            Direction::Down => into(conn, &level, at).await?,
            Direction::Up => upstream(conn, &level, at).await?,
        };
        truncated |= rows.len() >= MAX_LINK_ROWS;
        let here: HashSet<String> = level.iter().map(NodeRef::key).collect();
        let mut next = Vec::new();
        for row in rows {
            let (source, target) = (row.source(), row.target());
            // Up from a definition is what it uses; every other way is who
            // uses the data or the definition.
            let (reached, near) = if direction == Direction::Up && here.contains(&source.key()) {
                (&target, &source)
            } else {
                (&source, &target)
            };
            if !allowed(reached) {
                continue;
            }
            // What is in the answer already may stand at the end of an edge: the
            // start is the caller's own word.
            let unseen = [reached, near]
                .into_iter()
                .find(|n| !found.has(n) && !visible(n));
            if let Some(unseen) = unseen {
                hidden.insert(unseen.key());
                continue;
            }
            // The attribute of the entity the walk is at, or the entity of the
            // attribute: the near end of the edge belongs in the answer too.
            found.take(near, step - 1);
            if found.take(reached, step) {
                next.push(reached.clone());
            }
            if found.has(near) && found.has(reached) {
                edges.insert(row.edge());
            }
            given.entry(source.key()).or_insert(row.from_label);
        }
        level = next;
    }
    let nodes: Vec<NodeRef> = found.nodes.iter().map(|(node, _)| node.clone()).collect();
    let mut names = links::names(conn, &nodes).await?;
    let personal = personal_among(conn, &nodes, at).await?;
    Ok(Graph {
        nodes: found
            .nodes
            .into_iter()
            .map(|(node, depth)| {
                let key = node.key();
                let name = names.remove(&key).unwrap_or_default();
                Node {
                    label: name.label_or(given.remove(&key).unwrap_or_default()),
                    part_of: name.part_of,
                    depth,
                    personal: personal.contains(&key),
                    key,
                    node,
                }
            })
            .collect(),
        edges: edges.into_iter().collect(),
        hidden: hidden.len(),
        truncated: truncated || found.full,
    })
}

/// The keys of the `nodes` about people: an attribute that holds personal
/// data, a definition that uses one.
async fn personal_among(
    conn: &mut PgConnection,
    nodes: &[NodeRef],
    at: Option<DateTime<Utc>>,
) -> Result<HashSet<String>, AppError> {
    let (keys, entities, attributes) = bound(nodes);
    let found: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT DISTINCT l.from_kind || ':' || l.from_ref::text \
           FROM {LINKS} l \
           JOIN entity_info e ON e.logicalname = l.to_entity \
           JOIN attribute_info a ON a.entity_ref = e.id AND a.logicalname = l.to_attribute \
          WHERE {HELD} AND l.from_kind || ':' || l.from_ref::text = ANY($2) AND {PERSONAL} \
         UNION \
         SELECT 'entity:' || e.logicalname || '.' || a.logicalname \
           FROM unnest($3::text[], $4::text[]) AS n(entity, attribute) \
           JOIN entity_info e ON e.logicalname = n.entity \
           JOIN attribute_info a ON a.entity_ref = e.id AND a.logicalname = n.attribute \
          WHERE {PERSONAL}",
        PERSONAL = Sensitivity::FIELD_IS_PERSONAL
    ))
    .bind(at)
    .bind(keys)
    .bind(entities)
    .bind(attributes)
    .fetch_all(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(found.into_iter().collect())
}

/// What `keys` are called: every end of `edges`, each once. `given` holds the
/// names the links carry, for a definition that is gone.
async fn names_of(
    conn: &mut PgConnection,
    nodes: BTreeMap<String, NodeRef>,
    given: &HashMap<String, String>,
) -> Result<Vec<NodeName>, AppError> {
    let refs: Vec<NodeRef> = nodes.values().cloned().collect();
    let mut names = links::names(conn, &refs).await?;
    Ok(nodes
        .into_iter()
        .map(|(key, node)| {
            let name = names.remove(&key).unwrap_or_default();
            NodeName {
                label: name.label_or(given.get(&key).cloned().unwrap_or_default()),
                part_of: name.part_of,
                key,
                node,
            }
        })
        .collect())
}

/// The ends of `rows` by key, and the names the links carry.
fn ends(rows: &[LinkRow]) -> (BTreeMap<String, NodeRef>, HashMap<String, String>) {
    let mut nodes = BTreeMap::new();
    let mut given = HashMap::new();
    for row in rows {
        for node in [row.source(), row.target()] {
            nodes.insert(node.key(), node);
        }
        given.insert(row.source().key(), row.from_label.clone());
    }
    (nodes, given)
}

/// L5-T6: one edge of the whole graph, as an export reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edge {
    /// The definition that uses `to`.
    pub from: NodeRef,
    pub from_label: String,
    pub to: NodeRef,
    pub edge_kind: String,
    pub confidence: String,
}

/// The most edges one export reads.
pub const MAX_EXPORT_EDGES: usize = 50_000;

/// One more than [`MAX_EXPORT_EDGES`], so a read can tell it was cut short.
const EXPORT_READ_LIMIT: usize = MAX_EXPORT_EDGES + 1;

/// L5-T6: every edge of the current graph, up to [`MAX_EXPORT_EDGES`];
/// `true` when there were more.
pub async fn all_edges(conn: &mut PgConnection) -> Result<(Vec<Edge>, bool), AppError> {
    let mut rows: Vec<LinkRow> = sqlx::query_as(&format!(
        "SELECT {LINK_COLUMNS} FROM {LINKS} l WHERE l.replaced_at IS NULL \
          ORDER BY l.from_kind, l.from_ref, l.to_entity, l.to_attribute \
          LIMIT {EXPORT_READ_LIMIT}"
    ))
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let truncated = rows.len() > MAX_EXPORT_EDGES;
    rows.truncate(MAX_EXPORT_EDGES);
    let sources: BTreeMap<String, NodeRef> = rows
        .iter()
        .map(|row| (row.source().key(), row.source()))
        .collect();
    let names = links::names(conn, &sources.into_values().collect::<Vec<_>>()).await?;
    Ok((
        rows.into_iter()
            .map(|row| {
                let from = row.source();
                let name = names.get(&from.key()).cloned().unwrap_or_default();
                Edge {
                    to: row.target(),
                    from_label: name.label_or(row.from_label),
                    from,
                    edge_kind: row.edge_kind,
                    confidence: row.confidence,
                }
            })
            .collect(),
        truncated,
    ))
}

/// One link that began or ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[schema(as = LineageChange)]
pub struct Change {
    /// The definition that uses `to`.
    pub from: String,
    pub to: String,
    pub edge_kind: String,
    pub confidence: String,
    /// `true`: it began to; `false`: it stopped.
    pub added: bool,
    pub at: DateTime<Utc>,
}

/// What changed in the graph between two moments.
#[derive(Debug, Clone, Default, Serialize, utoipa::ToSchema)]
#[schema(as = LineageComparison)]
pub struct Comparison {
    pub since: DateTime<Utc>,
    pub until: DateTime<Utc>,
    /// The latest first.
    pub changes: Vec<Change>,
    /// What both ends of those links are called.
    pub nodes: Vec<NodeName>,
    /// There were more changes than were read.
    pub truncated: bool,
}

/// A link that held at only one of two moments, and when that changed.
#[derive(sqlx::FromRow)]
struct ChangedRow {
    #[sqlx(flatten)]
    link: LinkRow,
    added: bool,
    changed_at: DateTime<Utc>,
}

/// What began and what ended between `since` and `until`. A link that ended
/// and began again in between did not change.
pub async fn compare(
    conn: &mut PgConnection,
    since: DateTime<Utc>,
    until: DateTime<Utc>,
) -> Result<Comparison, AppError> {
    // Whatever held at both moments was neither made nor replaced in between.
    let rows: Vec<ChangedRow> = sqlx::query_as(&format!(
        "SELECT {LINK_COLUMNS}, l.created_at > $1 AS added, \
                CASE WHEN l.created_at > $1 THEN l.created_at ELSE l.replaced_at END AS changed_at \
           FROM {LINKS} l \
          WHERE (l.created_at <= $1 AND l.replaced_at > $1 AND l.replaced_at <= $2) \
             OR (l.created_at > $1 AND l.created_at <= $2 \
                 AND (l.replaced_at IS NULL OR l.replaced_at > $2)) \
          ORDER BY changed_at DESC, l.from_kind, l.from_ref, l.to_entity, l.to_attribute \
          LIMIT {MAX_LINK_ROWS}"
    ))
    .bind(since)
    .bind(until)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let mut truncated = rows.len() >= MAX_LINK_ROWS;
    let sides = |added: bool| -> HashSet<GraphEdge> {
        rows.iter()
            .filter(|row| row.added == added)
            .map(|row| row.link.edge())
            .collect()
    };
    let (began, ended) = (sides(true), sides(false));
    let mut kept: Vec<ChangedRow> = Vec::new();
    for row in rows {
        let other = if row.added { &ended } else { &began };
        if other.contains(&row.link.edge()) {
            continue;
        }
        if kept.len() >= MAX_ITEMS {
            truncated = true;
            break;
        }
        kept.push(row);
    }
    let changes = kept
        .iter()
        .map(|row| {
            let edge = row.link.edge();
            Change {
                from: edge.from,
                to: edge.to,
                edge_kind: edge.edge_kind,
                confidence: edge.confidence,
                added: row.added,
                at: row.changed_at,
            }
        })
        .collect();
    let links: Vec<LinkRow> = kept.into_iter().map(|row| row.link).collect();
    let (nodes, given) = ends(&links);
    Ok(Comparison {
        since,
        until,
        changes,
        nodes: names_of(conn, nodes, &given).await?,
        truncated,
    })
}

/// An attribute no definition uses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, utoipa::ToSchema, sqlx::FromRow)]
#[schema(as = LineageUnusedAttribute)]
pub struct UnusedAttribute {
    pub entity: String,
    pub attribute: String,
    pub entity_name: String,
    pub attribute_name: String,
}

impl UnusedAttribute {
    /// Named in the reader's language.
    pub fn read_by(&mut self, names: &ReaderNames<'_>) {
        self.entity_name = names.entity(&self.entity, std::mem::take(&mut self.entity_name));
        self.attribute_name = names.field(
            &self.entity,
            &self.attribute,
            std::mem::take(&mut self.attribute_name),
        );
    }
}

/// What needs tidying in the graph.
#[derive(Debug, Clone, Default, Serialize, utoipa::ToSchema)]
#[schema(as = LineageCleanup)]
pub struct Cleanup {
    /// Links to data or to a definition that is no longer there.
    pub dangling: Vec<GraphEdge>,
    /// Definitions that, through other definitions, depend on themselves.
    pub cycles: Vec<Vec<String>>,
    /// Attributes this deployment added that no definition uses: the ones it
    /// may take away.
    pub unused_attributes: Vec<UnusedAttribute>,
    /// What the ends of the links and the steps of the cycles are called.
    pub nodes: Vec<NodeName>,
    /// One of the lists is longer than was read.
    pub truncated: bool,
}

/// The cycles among definition-to-definition edges, each listed once.
pub fn find_cycles(edges: &[(String, String)]) -> Vec<Vec<String>> {
    let mut next: HashMap<&str, Vec<&str>> = HashMap::new();
    for (from, to) in edges {
        next.entry(from.as_str()).or_default().push(to.as_str());
    }
    let mut cycles: BTreeSet<Vec<String>> = BTreeSet::new();
    let starts: BTreeSet<&str> = next.keys().copied().collect();
    for start in starts {
        // Depth-first from `start`, bounded by the edge count.
        let mut stack = vec![(start, vec![start])];
        let mut steps = 0;
        while let Some((at, path)) = stack.pop() {
            steps += 1;
            if steps > 10_000 || cycles.len() >= MAX_ITEMS {
                break;
            }
            for &to in next.get(at).into_iter().flatten() {
                if to == start {
                    // Canonical: rotated to its smallest node.
                    let mut cycle: Vec<String> = path.iter().map(|s| (*s).to_owned()).collect();
                    let min = cycle
                        .iter()
                        .enumerate()
                        .min_by(|a, b| a.1.cmp(b.1))
                        .map_or(0, |(i, _)| i);
                    cycle.rotate_left(min);
                    cycles.insert(cycle);
                } else if !path.contains(&to) && path.len() < usize::from(MAX_DEPTH) {
                    let mut longer = path.clone();
                    longer.push(to);
                    stack.push((to, longer));
                }
            }
        }
    }
    cycles.into_iter().collect()
}

/// Whether the data a link `l` names is gone. An entity that carries metadata
/// is gone when it was retired; one without is there as long as its table is (a
/// log, a partition). The same goes for an attribute and its column. A link of
/// a metadata object that still shows an id found nothing under it.
const DATA_IS_GONE: &str = "CASE \
     WHEN l.to_entity LIKE 'entity:%' OR l.to_entity LIKE 'attribute:%' THEN true \
     WHEN position(':' in l.to_entity) > 0 THEN false \
     WHEN e.id IS NOT NULL AND e.is_active IS FALSE THEN true \
     WHEN e.id IS NULL AND to_regclass(quote_ident(l.to_entity)) IS NULL THEN true \
     WHEN l.to_attribute = '' THEN false \
     WHEN a.id IS NOT NULL THEN a.is_active IS FALSE \
     ELSE NOT EXISTS (SELECT 1 FROM pg_attribute c \
                       WHERE c.attrelid = to_regclass(quote_ident(l.to_entity)) \
                         AND c.attname = l.to_attribute AND c.attnum > 0 AND NOT c.attisdropped) \
     END";

/// The graph's dangling links, cycles and unused attributes.
pub async fn cleanup(conn: &mut PgConnection) -> Result<Cleanup, AppError> {
    let mut dangling: Vec<LinkRow> = sqlx::query_as(&format!(
        "SELECT {LINK_COLUMNS} FROM {LINKS} l \
           LEFT JOIN entity_info e ON e.logicalname = l.to_entity \
           LEFT JOIN attribute_info a ON a.entity_ref = e.id AND a.logicalname = l.to_attribute \
          WHERE l.replaced_at IS NULL AND l.to_kind = 'entity' AND {DATA_IS_GONE} \
          ORDER BY l.to_entity, l.to_attribute, l.from_kind, l.from_ref LIMIT {MAX_ITEMS}"
    ))
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let between: Vec<LinkRow> = sqlx::query_as(&format!(
        "SELECT {LINK_COLUMNS} FROM {LINKS} l \
          WHERE l.replaced_at IS NULL AND position(':' in l.to_entity) > 0 \
            AND l.to_entity NOT LIKE 'entity:%' AND l.to_entity NOT LIKE 'attribute:%' \
          ORDER BY l.from_kind, l.from_ref, l.to_entity LIMIT {MAX_LINK_ROWS}"
    ))
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let unused_attributes: Vec<UnusedAttribute> = sqlx::query_as(&format!(
        "WITH used AS MATERIALIZED ( \
             SELECT DISTINCT l.to_entity, l.to_attribute FROM {LINKS} l \
              WHERE l.replaced_at IS NULL AND NOT (l.by_id AND l.to_attribute = '')) \
         SELECT e.logicalname::text AS entity, a.logicalname::text AS attribute, \
                COALESCE(e.name, e.logicalname)::text AS entity_name, \
                COALESCE(a.name, a.logicalname)::text AS attribute_name \
           FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
          WHERE a.is_active IS NOT FALSE AND e.is_active IS NOT FALSE \
            AND a.owner_layer IN ('project', 'customer') \
            AND NOT EXISTS (SELECT 1 FROM used u WHERE u.to_entity = e.logicalname \
                               AND u.to_attribute IN ('', a.logicalname)) \
          ORDER BY e.logicalname, a.logicalname LIMIT {MAX_ITEMS}"
    ))
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let mut truncated = dangling.len() >= MAX_ITEMS
        || between.len() >= MAX_LINK_ROWS
        || unused_attributes.len() >= MAX_ITEMS;
    let pairs: Vec<(String, String)> = between
        .iter()
        .map(|row| (row.source().key(), row.target().key()))
        .collect();
    let cycles = find_cycles(&pairs);
    // A link to a definition is dangling when nothing is found under its id.
    let (targets, _) = ends(&between);
    let there = links::names(conn, &targets.into_values().collect::<Vec<_>>()).await?;
    let on_a_cycle: HashSet<&String> = cycles.iter().flatten().collect();
    let mut on_cycles: Vec<LinkRow> = Vec::new();
    for row in between {
        let target = row.target();
        if links::named_by_table(&target) && !there.contains_key(&target.key()) {
            if dangling.len() < MAX_ITEMS {
                dangling.push(row);
            } else {
                truncated = true;
            }
        } else if on_a_cycle.contains(&row.source().key()) {
            on_cycles.push(row);
        }
    }
    let edges = dangling.iter().map(LinkRow::edge).collect();
    let (mut nodes, given) = ends(&dangling);
    let (cycle_nodes, cycle_given) = ends(&on_cycles);
    nodes.extend(cycle_nodes);
    let given = given.into_iter().chain(cycle_given).collect();
    Ok(Cleanup {
        dangling: edges,
        nodes: names_of(conn, nodes, &given).await?,
        cycles,
        unused_attributes,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lineage_nodes_parse_and_key() {
        assert_eq!(
            NodeRef::parse("entity", "invoice.amount").unwrap().key(),
            "entity:invoice.amount"
        );
        assert_eq!(
            NodeRef::parse("entity", "invoice").unwrap().key(),
            "entity:invoice"
        );
        let id = Uuid::now_v7();
        assert_eq!(
            NodeRef::parse("metric", &id.to_string()).unwrap().key(),
            format!("metric:{id}")
        );
        assert!(NodeRef::parse("metric", "not-an-id").is_none());
        assert_eq!(
            NodeRef::target("entity", None, &format!("dashboard:{id}"), ""),
            NodeRef::Definition {
                kind: "dashboard".into(),
                id
            }
        );
        assert_eq!(
            NodeRef::target("metric", Some(id), &format!("metric:{id}"), ""),
            NodeRef::Definition {
                kind: "metric".into(),
                id
            }
        );
    }

    #[test]
    fn lineage_cycles_are_found_once() {
        let e = |a: &str, b: &str| (a.to_owned(), b.to_owned());
        let cycles = find_cycles(&[
            e("metric:b", "metric:a"),
            e("metric:a", "metric:b"),
            e("dashboard:x", "metric:a"),
            e("metric:c", "metric:c"),
        ]);
        assert_eq!(
            cycles,
            vec![
                vec!["metric:a".to_owned(), "metric:b".to_owned()],
                vec!["metric:c".to_owned()],
            ]
        );
    }
}
