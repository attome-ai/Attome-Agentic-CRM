//! L5-T2: lineage edges captured at publish.
//!
//! A published definition says what it reads, writes, derives or is
//! triggered by. An [`EdgeSource`] turns one kind of definition into
//! [`Edge`]s at attribute level when it can parse the definition, and at
//! entity level marked `entity_only` when it cannot (raw SQL, an expression
//! that does not parse): an attribute is never guessed. The parsers for
//! expressions, query trees, attribute lists and agent definitions are in
//! [`capture`]; flows implement the trait in `attome-workflow`, which owns
//! their graph.
//!
//! [`write_edges`] replaces one definition's edges in the publish's own
//! transaction. An edge says since when it is there and a replaced one until
//! when, so the graph can be read as it stood on any day.

pub mod capture;
/// L5-T4: walking, comparing and tidying the graph.
pub mod graph;
/// L5-T3: the impact engine.
pub mod impact;
/// The links with the names they mean, and what a node is called.
pub mod links;
/// L5-T5: hand-documented links and outside systems.
pub mod manual;

use attome_model::references::{Link, record_links};
use attome_types::AppError;
use serde_json::Value;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// How a definition uses its target.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EdgeKind {
    /// It is started by changes to the target.
    Triggers,
    Reads,
    /// It computes a value from the target.
    Derives,
    Writes,
}

impl EdgeKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Triggers => "triggers",
            Self::Reads => "reads",
            Self::Derives => "derives",
            Self::Writes => "writes",
        }
    }
}

/// How sure the parser is of the edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Confidence {
    /// Only the entity is known; the definition could not be parsed.
    EntityOnly,
    /// Parsed from the definition.
    Parsed,
}

impl Confidence {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::EntityOnly => "entity_only",
            Self::Parsed => "parsed",
        }
    }
}

/// One edge from a definition to an entity or one of its attributes.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Edge {
    pub to_entity: String,
    pub to_attribute: Option<String>,
    pub kind: EdgeKind,
    pub confidence: Confidence,
}

impl Edge {
    /// A parsed, attribute-level edge.
    pub fn attribute(entity: &str, attribute: &str, kind: EdgeKind) -> Self {
        Edge {
            to_entity: entity.to_owned(),
            to_attribute: Some(attribute.to_owned()),
            kind,
            confidence: Confidence::Parsed,
        }
    }

    /// A parsed edge to the entity as a whole (a trigger on any change).
    pub fn entity(entity: &str, kind: EdgeKind) -> Self {
        Edge {
            to_entity: entity.to_owned(),
            to_attribute: None,
            kind,
            confidence: Confidence::Parsed,
        }
    }

    /// An edge to the entity of a definition that could not be parsed.
    pub fn entity_only(entity: &str, kind: EdgeKind) -> Self {
        Edge {
            to_entity: entity.to_owned(),
            to_attribute: None,
            kind,
            confidence: Confidence::EntityOnly,
        }
    }
}

/// Turns one kind of definition into its edges. Pure: no data is read.
pub trait EdgeSource {
    fn edges(&self, def: &Value) -> Vec<Edge>;
}

/// One edge per target: the strongest use (writes over derives over reads
/// over triggers) and the surer confidence, in target order.
pub fn merge(edges: Vec<Edge>) -> Vec<Edge> {
    let mut by_target: std::collections::BTreeMap<(String, Option<String>), Edge> =
        std::collections::BTreeMap::new();
    for edge in edges {
        let key = (edge.to_entity.clone(), edge.to_attribute.clone());
        match by_target.get_mut(&key) {
            Some(kept) => {
                kept.kind = kept.kind.max(edge.kind);
                kept.confidence = kept.confidence.max(edge.confidence);
            }
            None => {
                by_target.insert(key, edge);
            }
        }
    }
    by_target.into_values().collect()
}

/// Makes `edges` what `(from_kind, from_ref)` uses, in the publish's own
/// transaction. What it no longer uses stays in the history with the time it
/// was replaced ([`attome_model::references::record_links`]).
pub async fn write_edges(
    tx: &mut Transaction<'_, Postgres>,
    from_kind: &str,
    from_ref: Uuid,
    from_label: &str,
    edges: Vec<Edge>,
) -> Result<(), AppError> {
    let links: Vec<Link> = merge(edges)
        .into_iter()
        .map(|edge| Link {
            to_kind: "entity",
            to_ref: None,
            to_entity: edge.to_entity,
            to_attribute: edge.to_attribute.unwrap_or_default(),
            edge_kind: edge.kind.as_str(),
            confidence: edge.confidence.as_str(),
        })
        .collect();
    record(tx, from_kind, from_ref, from_label, &links).await
}

/// Records `links`, one save of the same definition at a time.
pub(crate) async fn record(
    tx: &mut Transaction<'_, Postgres>,
    from_kind: &str,
    from_ref: Uuid,
    from_label: &str,
    links: &[Link],
) -> Result<(), AppError> {
    lock(tx, from_kind, from_ref).await?;
    record_links(tx, from_kind, from_ref, from_label, links).await
}

/// Two saves of one definition must not mix their links; saves of two
/// different ones never wait for each other.
pub(crate) async fn lock(
    tx: &mut Transaction<'_, Postgres>,
    from_kind: &str,
    from_ref: Uuid,
) -> Result<(), AppError> {
    crate::try_xact_lock(
        tx,
        &format!("attome-core/metadata-reference:{from_kind}:{from_ref}"),
        "metadata reference write already in progress for this object",
    )
    .await
}
