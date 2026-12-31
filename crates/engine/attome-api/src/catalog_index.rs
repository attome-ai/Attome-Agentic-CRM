//! L4-T2: the data catalog's asset index (`catalog_asset`, migration 0060)
//! filled from the metadata itself.
//!
//! [`rebuild_assets`] reads every asset kind and writes one row per asset,
//! keyed by `(kind, ref)`, then deletes rows whose asset is gone:
//!
//! - `entity` (`entity_info`, ref = logical name) and `attribute`
//!   (`attribute_info`, ref = `entity.field`, parent = the entity); a choice
//!   attribute is also an `option_set` (same ref);
//! - `view` (`view`) and `saved_query` (`sql_query`), parent = the entity they
//!   list; `report` (`attome_report`), `dashboard` (`attome_dashboard`),
//!   `metric` (`dashboard_metric_definition`) and `flow`
//!   (`workflow_definition`), ref = id;
//! - `agent_tool`: every action of the AI registry, ref = action id.
//!
//! Rows are read whole (`row_to_json`) and named from the first of their
//! name columns that is set, so a table's column set may differ; a table a
//! deployment lacks is skipped; a row marked inactive or deleted is left
//! out. An entity or attribute carries the names given to it in English and
//! Arabic (`metadata_label`), its label ([`Sensitivity::OF_FIELD`]) and its
//! entity's data domain. Names, reference and descriptions make the search
//! vector, in that order of weight (`simple` configuration, Arabic normalised:
//! alef forms, taa marbuta, diacritics). A description a person has written or
//! approved is kept; any other follows the metadata.
//!
//! It runs after every model publish and from the `catalog_asset_rebuild`
//! job (every 15 minutes, first at boot), so changes made through the entity,
//! view and query admin routes are picked up too. Only assets that changed are
//! written.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::common_labels::common_label;
use attome_core::lineage::graph::NodeRef;
use attome_core::lineage::links::{self, Use};
use attome_core::match_normalize::normalize_ar;
use attome_core::{EngineState, ReaderNames, Sensitivity, quote_ident};
use attome_security::SecurityContextExt;
use attome_security::field_gate::{self, Surface};
use attome_server::authz::AdminArea;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;
use uuid::Uuid;

/// The registered job.
pub const JOB: &str = "catalog_asset_rebuild";

/// One asset to index.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Asset {
    pub kind: &'static str,
    pub reference: String,
    pub parent: Option<String>,
    pub name_en: Option<String>,
    pub name_ar: Option<String>,
    pub description_en: Option<String>,
    pub description_ar: Option<String>,
    /// The data domain of the entity it is, or belongs to.
    pub domain: Option<Uuid>,
    /// How sensitive its values are; `None` for ordinary ones.
    pub label: Option<String>,
}

/// What a rebuild did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RebuildCounts {
    /// The assets there are.
    pub indexed: usize,
    /// The new ones, and the ones whose names, description, domain or label
    /// changed.
    pub written: u64,
    pub removed: u64,
}

/// The last is what a stored query is called.
const NAME_EN: [&str; 6] = [
    "display_name",
    "label_en",
    "name_en",
    "name",
    "title",
    "record_no",
];
const NAME_AR: [&str; 4] = ["display_name_ar", "label_ar", "name_ar", "title_ar"];
const DESC_EN: [&str; 2] = ["description_en", "description"];
const DESC_AR: [&str; 1] = ["description_ar"];

/// The first non-blank text among `keys`. Pure.
pub fn pick(row: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .filter_map(|k| row.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Whether a row is live: not `is_active = false`, not `is_deleted = true`.
/// Pure.
pub fn live(row: &Map<String, Value>) -> bool {
    row.get("is_active").and_then(Value::as_bool) != Some(false)
        && row.get("is_deleted").and_then(Value::as_bool) != Some(true)
}

/// An asset from a whole row. Pure.
pub fn asset_from(
    kind: &'static str,
    reference: String,
    parent: Option<String>,
    row: &Map<String, Value>,
) -> Asset {
    Asset {
        kind,
        reference,
        parent,
        name_en: pick(row, &NAME_EN),
        name_ar: pick(row, &NAME_AR),
        description_en: pick(row, &DESC_EN),
        description_ar: pick(row, &DESC_AR),
        ..Asset::default()
    }
}

/// `text` cut into its words. Pure.
fn words(text: &str) -> Vec<&str> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect()
}

/// What an asset is found by, the heaviest first: its names, its reference
/// (`account.billing_city` by each of its words, an id not at all) and its
/// descriptions. Arabic is normalised. Pure.
pub fn search_words(asset: &Asset) -> [String; 3] {
    let both = |english: Option<&str>, arabic: Option<&str>| {
        [
            english.unwrap_or_default().to_owned(),
            arabic.map(normalize_ar).unwrap_or_default(),
        ]
        .join(" ")
        .trim()
        .to_owned()
    };
    let reference = if Uuid::parse_str(&asset.reference).is_ok() {
        String::new()
    } else {
        words(&asset.reference).join(" ")
    };
    [
        both(asset.name_en.as_deref(), asset.name_ar.as_deref()),
        reference,
        both(
            asset.description_en.as_deref(),
            asset.description_ar.as_deref(),
        ),
    ]
}

/// The search vector of the three texts of [`search_words`], which stand in the
/// columns of `t`.
const SEARCH_VECTOR: &str = "(setweight(to_tsvector('simple', t.names), 'A') \
     || setweight(to_tsvector('simple', t.reference), 'B') \
     || setweight(to_tsvector('simple', t.descriptions), 'D'))";

/// `columns` of every live row of `table` `a` (none when the table does not
/// exist).
async fn rows(
    state: &EngineState,
    table: &str,
    columns: &str,
) -> Result<Vec<Map<String, Value>>, AppError> {
    if !table_exists(&state.base.db, table).await? {
        return Ok(Vec::new());
    }
    let found: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT row_to_json(t) FROM (SELECT {columns} FROM {} a) t",
        quote_ident(table)
    ))
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(found
        .into_iter()
        .filter_map(|v| match v {
            Value::Object(map) if live(&map) => Some(map),
            _ => None,
        })
        .collect())
}

fn text(row: &Map<String, Value>, key: &str) -> Option<String> {
    row.get(key).and_then(Value::as_str).map(str::to_owned)
}

/// A label worth showing: anything but the one every field starts with.
fn telling(label: Option<String>) -> Option<String> {
    label.filter(|l| l != Sensitivity::Internal.as_str())
}

/// Every asset of every kind, read from the metadata.
pub async fn collect(state: &EngineState) -> Result<Vec<Asset>, AppError> {
    let mut assets = Vec::new();
    let mut entities: HashMap<String, String> = HashMap::new();
    let mut domains: HashMap<String, Uuid> = HashMap::new();
    for row in rows(state, "entity_info", "a.*").await? {
        let (Some(id), Some(name)) = (text(&row, "id"), text(&row, "logicalname")) else {
            continue;
        };
        if let Some(domain) = text(&row, "domain_ref").and_then(|d| Uuid::parse_str(&d).ok()) {
            domains.insert(name.clone(), domain);
        }
        let confirmed = row.get("sensitivity_confirmed").and_then(Value::as_bool) == Some(true);
        assets.push(Asset {
            label: telling(text(&row, "sensitivity").filter(|_| confirmed)),
            ..asset_from("entity", name.clone(), None, &row)
        });
        entities.insert(id, name);
    }
    let labelled = format!("a.*, {} AS label", Sensitivity::OF_FIELD);
    for row in rows(state, "attribute_info", &labelled).await? {
        let (Some(entity), Some(field)) = (
            text(&row, "entity_ref").and_then(|e| entities.get(&e)),
            text(&row, "logicalname"),
        ) else {
            continue;
        };
        let has_choices = row
            .get("options")
            .and_then(|o| o.get("choices"))
            .and_then(Value::as_array)
            .is_some_and(|c| !c.is_empty());
        let asset = Asset {
            label: telling(text(&row, "label")),
            ..asset_from(
                "attribute",
                format!("{entity}.{field}"),
                Some(entity.clone()),
                &row,
            )
        };
        if has_choices {
            assets.push(Asset {
                kind: "option_set",
                ..asset.clone()
            });
        }
        assets.push(asset);
    }
    for (kind, table) in [
        ("view", "view"),
        ("saved_query", "sql_query"),
        ("report", "attome_report"),
        ("dashboard", "attome_dashboard"),
        ("metric", "dashboard_metric_definition"),
        ("flow", "workflow_definition"),
    ] {
        for row in rows(state, table, "a.*").await? {
            let Some(id) = text(&row, "id") else { continue };
            // A view and a query name their entity by id, a metric by name.
            let parent = text(&row, "entity_logical_name")
                .and_then(|e| entities.get(&e).cloned())
                .or_else(|| {
                    text(&row, "entity_logicalname").filter(|e| entities.values().any(|n| n == e))
                });
            assets.push(asset_from(kind, id, parent, &row));
        }
    }
    for action in attome_ai::actions::all() {
        assets.push(Asset {
            kind: "agent_tool",
            reference: action.id.0.to_owned(),
            name_en: Some(action.id.0.to_owned()),
            description_en: Some(action.description.to_owned()),
            ..Asset::default()
        });
    }
    // One row per (kind, ref): the first wins.
    let mut seen = BTreeSet::new();
    assets.retain(|a| seen.insert((a.kind, a.reference.clone())));

    let labels = state.labels.load();
    let english = ReaderNames::new(&labels, Some("en"), "en");
    let arabic = ReaderNames::new(&labels, Some("ar"), "ar");
    for asset in &mut assets {
        asset.domain = asset
            .parent
            .as_ref()
            .or((asset.kind == "entity").then_some(&asset.reference))
            .and_then(|entity| domains.get(entity).copied());
        name_in_both(asset, &english, &arabic);
    }
    Ok(assets)
}

/// Gives an asset the names its entity or attribute was given in each
/// language; anything else the Arabic of a name many share (`Name`,
/// `Status`), when it has none of its own.
fn name_in_both(asset: &mut Asset, english: &ReaderNames<'_>, arabic: &ReaderNames<'_>) {
    let Some(given) = asset.name_en.clone() else {
        return;
    };
    let named = |names: &ReaderNames<'_>| match (asset.kind, asset.reference.split_once('.')) {
        ("entity", _) => names.entity(&asset.reference, given.clone()),
        ("attribute" | "option_set", Some((entity, field))) => {
            names.field(entity, field, given.clone())
        }
        _ => given.clone(),
    };
    let (in_english, in_arabic) = (named(english), named(arabic));
    if asset.name_ar.is_none() {
        asset.name_ar = (in_arabic != given)
            .then_some(in_arabic)
            .or_else(|| common_label(&given, Some("ar")));
    }
    asset.name_en = Some(in_english);
}

/// Whether a person wrote or approved the description of a row `o` of
/// `catalog_asset`: the metadata never changes it then.
const WRITTEN: &str = "(o.description_by IS NOT NULL OR o.description_status = 'reviewed')";

/// Rebuilds the index: writes every asset that is new or changed and removes
/// the ones gone.
pub async fn rebuild_assets(state: &EngineState) -> Result<RebuildCounts, AppError> {
    let mut assets = collect(state).await?;
    let written: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(&format!(
        "SELECT o.kind, o.ref, o.description_en, o.description_ar FROM catalog_asset o \
              WHERE {WRITTEN}"
    ))
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut written: HashMap<(String, String), (Option<String>, Option<String>)> = written
        .into_iter()
        .map(|(kind, reference, en, ar)| ((kind, reference), (en, ar)))
        .collect();
    for asset in &mut assets {
        if let Some((en, ar)) = written.remove(&(asset.kind.to_owned(), asset.reference.clone())) {
            asset.description_en = en;
            asset.description_ar = ar;
        }
    }
    let col = |f: fn(&Asset) -> Option<String>| assets.iter().map(f).collect::<Vec<_>>();
    let kinds: Vec<String> = assets.iter().map(|a| a.kind.to_owned()).collect();
    let refs: Vec<String> = assets.iter().map(|a| a.reference.clone()).collect();
    let domains: Vec<Option<Uuid>> = assets.iter().map(|a| a.domain).collect();
    let (mut names, mut references, mut descriptions) = (Vec::new(), Vec::new(), Vec::new());
    for [name, reference, description] in assets.iter().map(search_words) {
        names.push(name);
        references.push(reference);
        descriptions.push(description);
    }
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let changed = sqlx::query(&format!(
        "INSERT INTO catalog_asset AS o (id, kind, ref, parent_ref, name_en, name_ar, \
                description_en, description_ar, description_status, domain_ref, label, search, \
                updated_at) \
         SELECT uuidv7(), u.kind, u.ref, u.parent, u.name_en, u.name_ar, u.desc_en, u.desc_ar, \
                u.status, u.domain, u.label, u.search, now() \
           FROM (SELECT t.*, {SEARCH_VECTOR} AS search, \
                        CASE WHEN COALESCE(t.desc_en, t.desc_ar) IS NULL THEN 'missing' \
                             ELSE 'draft' END AS status \
                   FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], \
                               $6::text[], $7::text[], $8::uuid[], $9::text[], $10::text[], \
                               $11::text[], $12::text[]) \
                        AS t(kind, ref, parent, name_en, name_ar, desc_en, desc_ar, domain, \
                             label, names, reference, descriptions)) u \
           LEFT JOIN catalog_asset o ON o.kind = u.kind AND o.ref = u.ref \
          WHERE o.id IS NULL \
             OR (o.parent_ref, o.name_en, o.name_ar, o.domain_ref, o.label, o.search) \
                IS DISTINCT FROM (u.parent, u.name_en, u.name_ar, u.domain, u.label, u.search) \
             OR (NOT {WRITTEN} \
                 AND (o.description_en, o.description_ar, o.description_status) \
                     IS DISTINCT FROM (u.desc_en, u.desc_ar, u.status)) \
         ON CONFLICT (kind, ref) DO UPDATE SET \
                parent_ref = EXCLUDED.parent_ref, \
                name_en = EXCLUDED.name_en, \
                name_ar = EXCLUDED.name_ar, \
                description_en = CASE WHEN {WRITTEN} THEN o.description_en \
                                      ELSE EXCLUDED.description_en END, \
                description_ar = CASE WHEN {WRITTEN} THEN o.description_ar \
                                      ELSE EXCLUDED.description_ar END, \
                description_status = CASE WHEN {WRITTEN} THEN o.description_status \
                                          ELSE EXCLUDED.description_status END, \
                domain_ref = EXCLUDED.domain_ref, \
                label = EXCLUDED.label, \
                search = EXCLUDED.search, \
                updated_at = now()"
    ))
    .bind(&kinds)
    .bind(&refs)
    .bind(col(|a| a.parent.clone()))
    .bind(col(|a| a.name_en.clone()))
    .bind(col(|a| a.name_ar.clone()))
    .bind(col(|a| a.description_en.clone()))
    .bind(col(|a| a.description_ar.clone()))
    .bind(&domains)
    .bind(col(|a| a.label.clone()))
    .bind(&names)
    .bind(&references)
    .bind(&descriptions)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    let removed = sqlx::query(
        "DELETE FROM catalog_asset c \
          WHERE NOT EXISTS (SELECT 1 FROM unnest($1::text[], $2::text[]) AS u(kind, ref) \
                             WHERE u.kind = c.kind AND u.ref = c.ref)",
    )
    .bind(&kinds)
    .bind(&refs)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    attome_db::tx::commit(tx).await?;
    Ok(RebuildCounts {
        indexed: assets.len(),
        written: changed,
        removed,
    })
}

// ── L4-T4: search, the asset page, descriptions and access ─────────────────

/// The catalogue's privilege: an administrator holds every one.
pub const METADATA_READ: &str = "metadata.read";

/// The catalogue is for holders of [`METADATA_READ`] and for the area that
/// looks after it.
pub fn may_browse(ctx: &SecurityContext) -> Result<(), AppError> {
    if AdminArea::Compliance.held_by(ctx) {
        return Ok(());
    }
    ctx.require_key(METADATA_READ)
}

/// What a caller may see of the index (L4-T3's rule over every asset): an
/// entity they may read, an attribute or option set of such an entity that
/// field security does not keep from them, and every other kind (views,
/// queries, reports, dashboards, metrics, flows, agent tools).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AssetScope {
    /// `None` for whoever looks after them: every asset.
    pub entities: Option<Vec<String>>,
    /// `entity.field` of each attribute the caller may not read.
    pub hidden_attributes: Vec<String>,
}

impl AssetScope {
    /// Whether the caller may see `entity`, or its attribute. Pure.
    pub fn shows(&self, entity: &str, attribute: Option<&str>) -> bool {
        self.entities
            .as_ref()
            .is_none_or(|readable| readable.iter().any(|e| e == entity))
            && attribute.is_none_or(|a| {
                !self
                    .hidden_attributes
                    .iter()
                    .any(|hidden| hidden.split_once('.') == Some((entity, a)))
            })
    }
}

/// What `ctx` sees of the index: an administrator of the compliance area
/// looks after all of it, anyone else sees what they may read.
pub fn asset_scope(state: &EngineState, ctx: &SecurityContext) -> AssetScope {
    if AdminArea::Compliance.held_by(ctx) {
        return AssetScope::default();
    }
    readable(state, ctx, Surface::Interactive)
}

/// The data `ctx` may read on `surface`. A profile sums up the values of all
/// records, so it follows this for the area that looks after the catalogue too.
fn readable(state: &EngineState, ctx: &SecurityContext, surface: Surface) -> AssetScope {
    let registry = state.entities.load();
    let mut entities = Vec::new();
    let mut hidden_attributes = Vec::new();
    for meta in registry.iter() {
        if ctx.require(&meta.logicalname, "read").is_err() {
            continue;
        }
        let name = meta.primary_name_attribute.as_deref();
        for a in &meta.attrs {
            if !field_gate::readable(ctx, &meta.logicalname, a, name, surface) {
                hidden_attributes.push(format!("{}.{}", meta.logicalname, a.logicalname));
            }
        }
        entities.push(meta.logicalname.clone());
    }
    AssetScope {
        entities: (!ctx.is_admin).then_some(entities),
        hidden_attributes,
    }
}

/// The visibility predicate over `catalog_asset a`, binding `$1` (the
/// readable entities, or NULL for all) and `$2` (the hidden attributes).
const VISIBLE: &str = "($1::text[] IS NULL \
     OR (a.kind = 'entity' AND a.ref = ANY($1)) \
     OR (a.kind IN ('attribute', 'option_set') AND a.parent_ref = ANY($1) \
         AND NOT (a.ref = ANY($2))) \
     OR a.kind NOT IN ('entity', 'attribute', 'option_set'))";

const ASSET_COLUMNS: &str = "a.id, a.kind, a.ref AS asset_ref, a.parent_ref, a.name_en, a.name_ar, \
     a.description_en, a.description_ar, a.description_status, a.domain_ref, a.label, \
     CASE a.kind WHEN 'agent_tool' THEN NULL \
                 WHEN 'attribute' THEN 'entity:' || a.ref \
                 WHEN 'option_set' THEN 'entity:' || a.ref \
                 WHEN 'saved_query' THEN 'query:' || a.ref \
                 WHEN 'flow' THEN 'workflow:' || a.ref \
                 ELSE a.kind || ':' || a.ref END AS node, \
     a.row_version, a.updated_at";

/// One asset as the catalogue lists it.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct CatalogAssetSummary {
    pub id: Uuid,
    /// `entity`, `attribute`, `option_set`, `view`, `saved_query`, `report`,
    /// `dashboard`, `metric`, `flow` or `agent_tool`.
    pub kind: String,
    /// The asset's own reference: a logical name, `entity.field` or an id.
    #[serde(rename = "ref")]
    pub asset_ref: String,
    /// The entity an attribute, a view, a query or a metric is about.
    pub parent_ref: Option<String>,
    pub name_en: Option<String>,
    pub name_ar: Option<String>,
    pub description_en: Option<String>,
    pub description_ar: Option<String>,
    /// `missing`, `draft` (the metadata's own, or proposed by a person or an
    /// agent) or `reviewed` (approved).
    pub description_status: String,
    pub domain_ref: Option<Uuid>,
    /// How sensitive its values are: `public`, `personal`, `financial`,
    /// `health` or `secret`; none for ordinary ones.
    pub label: Option<String>,
    /// Its key in the lineage graph; none for an agent tool, which has no
    /// place there.
    pub node: Option<String>,
    pub row_version: i64,
    pub updated_at: DateTime<Utc>,
}

/// One facet value and its count.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct CatalogFacet {
    pub value: String,
    /// What a data domain is called; a kind or a label needs no name.
    pub name: Option<String>,
    pub count: i64,
}

/// Counts by kind, domain and label over the visible assets: what choosing a
/// value would give, with the words and the other two choices as they are.
#[derive(Debug, Clone, Default, Serialize, ToSchema)]
pub struct CatalogFacets {
    pub kind: Vec<CatalogFacet>,
    pub domain: Vec<CatalogFacet>,
    pub label: Vec<CatalogFacet>,
}

/// What a catalogue search narrows to.
#[derive(Debug, Clone, Default)]
pub struct AssetFilter {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub domain: Option<Uuid>,
    pub label: Option<String>,
    /// The asset with exactly this reference.
    pub reference: Option<String>,
    /// Listed by their Arabic names.
    pub in_arabic: bool,
}

/// The words of a search as a `tsquery`, each the beginning of a word, so that
/// a search answers while it is typed; `None` without a word. Pure.
fn words_query(q: Option<&str>) -> Option<String> {
    let folded = normalize_ar(q?);
    let words: Vec<String> = words(&folded)
        .into_iter()
        .map(|word| format!("'{word}':*"))
        .collect();
    (!words.is_empty()).then(|| words.join(" & "))
}

/// The assets the words (`$3`) and the reference (`$4`) of an [`AssetFilter`] let
/// through.
const FOUND: &str = "($3::text IS NULL OR a.search @@ to_tsquery('simple', $3)) \
     AND ($4::text IS NULL OR a.ref = $4)";

/// Of those, the ones of the chosen kind (`$5`), domain (`$6`) and label (`$7`).
const CHOSEN: &str = "($5::text IS NULL OR a.kind = $5) \
     AND ($6::uuid IS NULL OR a.domain_ref = $6) \
     AND ($7::text IS NULL OR a.label = $7)";

/// [`CHOSEN`] without the choice the counts of `f.facet` are for.
const CHOSEN_ELSEWHERE: &str = "(f.facet = 'kind' OR $5::text IS NULL OR a.kind = $5) \
     AND (f.facet = 'domain' OR $6::uuid IS NULL OR a.domain_ref = $6) \
     AND (f.facet = 'label' OR $7::text IS NULL OR a.label = $7)";

/// The most values one facet offers.
const FACET_VALUES: usize = 50;

/// A page of the visible assets `filter` selects, their total and the facet
/// counts. What is called by the words comes first, then what is only
/// described by them; of either, what a person looks for most: entities, then
/// what shows them, then the attributes.
pub async fn search_assets(
    state: &EngineState,
    scope: &AssetScope,
    filter: &AssetFilter,
    page_size: i64,
    offset: i64,
) -> Result<(Vec<CatalogAssetSummary>, i64, CatalogFacets), AppError> {
    let db = &state.base.db;
    let q = words_query(filter.q.as_deref());
    let items: Vec<CatalogAssetSummary> = sqlx::query_as(&format!(
        "SELECT {ASSET_COLUMNS} FROM catalog_asset a WHERE {VISIBLE} AND {FOUND} AND {CHOSEN} \
          ORDER BY CASE WHEN $3::text IS NULL THEN false \
                        ELSE ts_rank('{{0, 0, 0, 1}}', a.search, to_tsquery('simple', $3)) \
                             < 0.0001 END, \
                   array_position(ARRAY['entity', 'dashboard', 'report', 'metric', 'view', \
                                        'saved_query', 'flow', 'attribute', 'option_set', \
                                        'agent_tool'], a.kind), \
                   CASE WHEN $3::text IS NULL THEN 0 \
                        ELSE ts_rank(a.search, to_tsquery('simple', $3)) END DESC, \
                   lower(CASE WHEN $8 THEN COALESCE(a.name_ar, a.name_en, a.ref) \
                              ELSE COALESCE(a.name_en, a.name_ar, a.ref) END), a.ref \
          LIMIT $9 OFFSET $10"
    ))
    .bind(scope.entities.as_deref())
    .bind(&scope.hidden_attributes)
    .bind(q.as_deref())
    .bind(filter.reference.as_deref())
    .bind(filter.kind.as_deref())
    .bind(filter.domain)
    .bind(filter.label.as_deref())
    .bind(filter.in_arabic)
    .bind(page_size)
    .bind(offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT count(*) FROM catalog_asset a WHERE {VISIBLE} AND {FOUND} AND {CHOSEN}"
    ))
    .bind(scope.entities.as_deref())
    .bind(&scope.hidden_attributes)
    .bind(q.as_deref())
    .bind(filter.reference.as_deref())
    .bind(filter.kind.as_deref())
    .bind(filter.domain)
    .bind(filter.label.as_deref())
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    let counted: Vec<(String, String, Option<String>, i64)> = sqlx::query_as(&format!(
        "SELECT g.facet, g.value, d.name::text, g.count \
           FROM (SELECT f.facet, f.value, count(*) AS count \
                   FROM catalog_asset a \
                  CROSS JOIN LATERAL (VALUES ('kind', a.kind), ('domain', a.domain_ref::text), \
                                             ('label', a.label)) AS f(facet, value) \
                  WHERE f.value IS NOT NULL AND {VISIBLE} AND {FOUND} AND {CHOSEN_ELSEWHERE} \
                  GROUP BY f.facet, f.value) g \
           LEFT JOIN data_domain d ON g.facet = 'domain' AND d.id::text = g.value \
          ORDER BY g.count DESC, g.value"
    ))
    .bind(scope.entities.as_deref())
    .bind(&scope.hidden_attributes)
    .bind(q.as_deref())
    .bind(filter.reference.as_deref())
    .bind(filter.kind.as_deref())
    .bind(filter.domain)
    .bind(filter.label.as_deref())
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let mut facets = CatalogFacets::default();
    for (facet, value, name, count) in counted {
        let values = match facet.as_str() {
            "kind" => &mut facets.kind,
            "domain" => &mut facets.domain,
            _ => &mut facets.label,
        };
        if values.len() < FACET_VALUES {
            values.push(CatalogFacet { value, name, count });
        }
    }
    Ok((items, total, facets))
}

/// The asset `id`, when `scope` sees it.
pub async fn visible_asset(
    state: &EngineState,
    scope: &AssetScope,
    id: Uuid,
) -> Result<CatalogAssetSummary, AppError> {
    sqlx::query_as(&format!(
        "SELECT {ASSET_COLUMNS} FROM catalog_asset a WHERE a.id = $3 AND {VISIBLE}"
    ))
    .bind(scope.entities.as_deref())
    .bind(&scope.hidden_attributes)
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)
}

/// The data domain an asset belongs to (M15).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogDomain {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    pub stewards: Vec<Uuid>,
}

/// A glossary term about an entity or an attribute.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogTerm {
    pub id: Uuid,
    pub term: Option<String>,
    pub definition: Option<String>,
    pub status: Option<String>,
}

/// An entity's latest quality score in one dimension.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogQuality {
    pub dimension: String,
    /// 0 to 100.
    pub score: f64,
    pub period: String,
    pub computed_at: DateTime<Utc>,
}

/// An entity's nightly usage numbers.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogUsage {
    pub record_count: i64,
    pub last_write_at: Option<DateTime<Utc>>,
    pub search_impressions_30d: i64,
    /// L4-T5: how many definitions of each kind use it.
    pub readers: BTreeMap<String, i64>,
    /// L4-T5: no write in 90 days, no search in 30 and nothing uses it.
    pub unused: bool,
    pub computed_at: DateTime<Utc>,
}

/// An asset's certification.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogCertification {
    pub status: String,
    pub certified_by: Option<Uuid>,
    pub certified_at: DateTime<Utc>,
}

/// One change of an entity's definition.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CatalogChange {
    pub change_kind: String,
    pub created_at: DateTime<Utc>,
}

/// One attribute of an entity, as the entity's page lists it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CatalogField {
    /// Its own asset, to open or to ask for access to.
    pub asset_id: Option<Uuid>,
    pub logicalname: String,
    /// In the reader's language.
    pub name: String,
    /// Empty for a hidden one.
    pub field_type: String,
    /// How sensitive its values are; none for ordinary ones.
    pub label: Option<String>,
    pub is_required: bool,
    /// The caller may not read it: it is here by its name only, and only where
    /// the deployment shows what is hidden (`catalog.show_hidden_existence`).
    pub hidden: bool,
}

/// Everything known about one asset, each fact from the feature that owns
/// it; a fact that does not go with its kind, or whose feature this deployment
/// lacks (its table is absent), is `null`, not an error.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CatalogAssetPage {
    pub asset: CatalogAssetSummary,
    pub domain: Option<CatalogDomain>,
    /// An entity's attributes the caller may read, in their own order.
    pub fields: Option<Vec<CatalogField>>,
    /// The glossary terms about the entity, or about the attribute.
    pub terms: Option<Vec<CatalogTerm>>,
    /// An entity's latest quality score per dimension.
    pub quality: Option<Vec<CatalogQuality>>,
    /// The latest completed profile of the entity (an attribute's own
    /// column only, for an attribute), with the attributes the caller may
    /// read the records of.
    #[schema(value_type = Option<Object>)]
    pub profile: Option<Value>,
    /// What uses it, one row per definition: queries, views, forms, flows,
    /// dashboards, metrics; at most 200. `null` for an agent tool.
    pub lineage: Option<Vec<Use>>,
    pub usage: Option<CatalogUsage>,
    pub certification: Option<CatalogCertification>,
    /// An entity's latest definition changes.
    pub history: Option<Vec<CatalogChange>>,
    /// The caller's own request for access that still waits for an answer.
    pub my_request: Option<CatalogAccessRequest>,
}

/// The most uses an asset page lists.
const LINEAGE_LIMIT: i64 = 200;

/// L4-T3: whether a hidden attribute is listed by name, marked hidden.
const SHOW_HIDDEN_SETTING: &str = "catalog.show_hidden_existence";

fn setting_is_on(state: &EngineState, key: &str) -> bool {
    attome_core::setting_registry()
        .get(key)
        .map(|d| state.settings.load().resolve(d, None, None).0)
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

async fn table_exists(db: &attome_db::DbPool, table: &str) -> Result<bool, AppError> {
    sqlx::query_scalar("SELECT to_regclass(quote_ident($1)) IS NOT NULL")
        .bind(table)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)
}

/// The JSON `sql` answers with, binding `args`, or `None` when it has no row or
/// `table` is absent.
async fn fact<T: DeserializeOwned>(
    db: &attome_db::DbPool,
    table: &str,
    sql: &str,
    args: &[&str],
) -> Result<Option<T>, AppError> {
    if !table_exists(db, table).await? {
        return Ok(None);
    }
    let mut query = sqlx::query_scalar::<_, Option<Value>>(sql);
    for arg in args {
        query = query.bind(*arg);
    }
    query
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
        .flatten()
        .map(serde_json::from_value)
        .transpose()
        .map_err(AppError::internal)
}

/// The entity an asset is or belongs to, and its attribute when it is one.
fn asset_entity(asset: &CatalogAssetSummary) -> (Option<&str>, Option<&str>) {
    match asset.kind.as_str() {
        "entity" => (Some(&asset.asset_ref), None),
        "attribute" | "option_set" => (
            asset.parent_ref.as_deref(),
            asset.asset_ref.split_once('.').map(|(_, field)| field),
        ),
        _ => (asset.parent_ref.as_deref(), None),
    }
}

/// The data domain of an asset: its own, else its entity's now.
async fn domain_of(
    state: &EngineState,
    asset: &CatalogAssetSummary,
) -> Result<Option<Uuid>, AppError> {
    let (Some(entity), None) = (asset_entity(asset).0, asset.domain_ref) else {
        return Ok(asset.domain_ref);
    };
    sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT domain_ref FROM entity_info WHERE logicalname = $1",
    )
    .bind(entity)
    .fetch_optional(&state.base.db)
    .await
    .map(Option::flatten)
    .map_err(AppError::internal)
}

/// What the asset page of an entity says beside what every asset has.
#[derive(Default)]
struct EntityFacts {
    fields: Option<Vec<CatalogField>>,
    quality: Option<Vec<CatalogQuality>>,
    usage: Option<CatalogUsage>,
    history: Option<Vec<CatalogChange>>,
}

#[derive(sqlx::FromRow)]
struct FieldRow {
    logicalname: String,
    name: String,
    field_type: Option<i32>,
    label: String,
    required: Option<bool>,
    asset_id: Option<Uuid>,
}

async fn entity_facts(
    state: &EngineState,
    scope: &AssetScope,
    entity: &str,
) -> Result<EntityFacts, AppError> {
    let db = &state.base.db;
    let show_hidden = setting_is_on(state, SHOW_HIDDEN_SETTING);
    let rows: Vec<FieldRow> = sqlx::query_as(&format!(
        "SELECT a.logicalname::text, COALESCE(a.name, a.logicalname)::text AS name, \
                a.\"type\" AS field_type, {} AS label, a.required, c.id AS asset_id \
           FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
           LEFT JOIN catalog_asset c \
             ON c.kind = 'attribute' AND c.ref = e.logicalname || '.' || a.logicalname \
          WHERE e.logicalname = $1 AND a.is_active IS NOT FALSE \
          ORDER BY a.sort_order, a.created_at NULLS LAST, a.logicalname",
        Sensitivity::OF_FIELD
    ))
    .bind(entity)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let fields = rows
        .into_iter()
        .filter_map(|row| {
            let hidden = !scope.shows(entity, Some(&row.logicalname));
            (!hidden || show_hidden).then(|| CatalogField {
                asset_id: row.asset_id,
                name: row.name,
                field_type: if hidden {
                    String::new()
                } else {
                    crate::schema::int_to_type(row.field_type.unwrap_or(3)).to_owned()
                },
                label: telling(Some(row.label)).filter(|_| !hidden),
                is_required: !hidden && row.required.unwrap_or(false),
                logicalname: row.logicalname,
                hidden,
            })
        })
        .collect();
    Ok(EntityFacts {
        fields: Some(fields),
        quality: fact(
            db,
            "quality_score",
            "SELECT COALESCE(json_agg(q), '[]'::json) FROM (SELECT DISTINCT ON (dimension) \
                    dimension, score, period, computed_at FROM quality_score \
              WHERE entity_logicalname = $1 ORDER BY dimension, computed_at DESC) q",
            &[entity],
        )
        .await?,
        usage: fact(
            db,
            "catalog_usage_rollup",
            "SELECT row_to_json(u) FROM (SELECT record_count, last_write_at, \
                    search_impressions_30d, readers, unused, computed_at \
               FROM catalog_usage_rollup WHERE entity_logicalname = $1) u",
            &[entity],
        )
        .await?,
        history: fact(
            db,
            "metadata_change_log",
            "SELECT COALESCE(json_agg(h), '[]'::json) FROM (SELECT change_kind, created_at \
               FROM metadata_change_log WHERE logicalname = $1 \
              ORDER BY created_at DESC LIMIT 20) h",
            &[entity],
        )
        .await?,
    })
}

/// The asset page for `id` as `ctx` sees it, in the language of `locale`.
pub async fn asset_page(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
    locale: Option<&str>,
) -> Result<CatalogAssetPage, AppError> {
    let scope = asset_scope(state, ctx);
    let asset = visible_asset(state, &scope, id).await?;
    let db = &state.base.db;
    let (entity, field) = asset_entity(&asset);
    let facts = match asset.kind.as_str() {
        "entity" => entity_facts(state, &scope, &asset.asset_ref).await?,
        _ => EntityFacts::default(),
    };
    let domain = match domain_of(state, &asset).await? {
        Some(domain) => {
            fact(
                db,
                "data_domain",
                "SELECT row_to_json(d) FROM (SELECT id, name, description, \
                        ARRAY(SELECT g.user_id FROM governance_role g \
                               WHERE g.domain_ref = data_domain.id AND g.role = 'steward' \
                               ORDER BY g.user_id) AS stewards \
                   FROM data_domain WHERE id = $1::uuid AND is_deleted = false) d",
                &[&domain.to_string()],
            )
            .await?
        }
        None => None,
    };
    let (mut terms, mut profile) = (None, None);
    if let (Some(entity), "entity" | "attribute" | "option_set") = (entity, asset.kind.as_str()) {
        terms = fact(
            db,
            "glossary_term",
            "SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT id, term, definition, status \
               FROM glossary_term WHERE primary_entity_logicalname = $1 \
                AND ($2 = '' OR primary_attribute_logicalname = $2) \
                AND is_active IS NOT FALSE ORDER BY term LIMIT 50) t",
            &[entity, field.unwrap_or_default()],
        )
        .await?;
        profile = fact(
            db,
            "data_profile",
            "SELECT row_to_json(p) FROM (SELECT row_count, completed_at, fields FROM data_profile \
              WHERE entity_logicalname = $1 AND status = 'completed' AND is_deleted = false \
              ORDER BY completed_at DESC NULLS LAST LIMIT 1) p",
            &[entity],
        )
        .await?
        .map(|p| {
            let theirs = readable(state, ctx, Surface::Bulk);
            profile_of(p, |f| {
                theirs.shows(entity, Some(f)) && field.is_none_or(|own| own == f)
            })
        });
    }
    let node = asset
        .node
        .as_deref()
        .and_then(|key| key.split_once(':'))
        .and_then(|(kind, reference)| NodeRef::parse(kind, reference));
    let mut lineage = match &node {
        Some(node) => {
            let mut conn = db.acquire().await.map_err(AppError::internal)?;
            Some(links::uses(&mut conn, node, LINEAGE_LIMIT).await?)
        }
        None => None,
    };
    let certification = fact(
        db,
        "governance_certification",
        "SELECT row_to_json(c) FROM (SELECT status, certified_by, certified_at \
           FROM governance_certification WHERE asset_kind = $1 AND asset_ref = $2) c",
        &[&asset.kind, &asset.asset_ref],
    )
    .await?;
    let my_request: Option<CatalogAccessRequest> = sqlx::query_as(&format!(
        "SELECT {REQUEST_COLUMNS} FROM catalog_access_request \
          WHERE asset_id = $1 AND requester_id = $2 AND status = 'pending' LIMIT 1"
    ))
    .bind(id)
    .bind(ctx.user_id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;

    let (labels, deployment) = (state.labels.load(), state.deployment_locale());
    let names = ReaderNames::new(&labels, locale, &deployment);
    let mut fields = facts.fields;
    for one in fields.iter_mut().flatten() {
        one.name = names.field(
            &asset.asset_ref,
            &one.logicalname,
            std::mem::take(&mut one.name),
        );
    }
    for user in lineage.iter_mut().flatten() {
        user.read_by(&names);
        // A hidden attribute is never named through what uses it.
        user.attributes
            .retain(|a| entity.is_none_or(|e| scope.shows(e, Some(a))));
    }
    Ok(CatalogAssetPage {
        domain,
        fields,
        terms,
        quality: facts.quality,
        profile,
        lineage,
        usage: facts.usage,
        certification,
        history: facts.history,
        my_request,
        asset,
    })
}

/// A profile with only the attributes `shown`. Pure.
fn profile_of(mut profile: Value, shown: impl Fn(&str) -> bool) -> Value {
    if let Some(fields) = profile.get_mut("fields").and_then(Value::as_array_mut) {
        fields.retain(|f| f.get("field").and_then(Value::as_str).is_some_and(&shown));
    }
    profile
}

/// A description edit.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CatalogDescriptionBody {
    #[serde(default)]
    pub description_en: Option<String>,
    #[serde(default)]
    pub description_ar: Option<String>,
}

const MAX_DESCRIPTION_CHARS: usize = 4_000;

fn clean_description(text: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(text) = text.map(str::trim) else {
        return Ok(None);
    };
    if text.chars().count() > MAX_DESCRIPTION_CHARS {
        return Err(AppError::Validation(format!(
            "a description is at most {MAX_DESCRIPTION_CHARS} characters"
        )));
    }
    Ok(Some(text.to_owned()))
}

/// Proposes a description for a visible asset at `expected` row version: it
/// becomes a `draft` until it is approved. An empty text takes a description
/// away; with neither left, the one of the metadata comes back at the next
/// rebuild. Audited as a configuration change.
pub async fn set_description(
    state: &EngineState,
    ctx: &SecurityContext,
    scope: &AssetScope,
    id: Uuid,
    expected: i64,
    body: &CatalogDescriptionBody,
) -> Result<CatalogAssetSummary, AppError> {
    visible_asset(state, scope, id).await?;
    let en = clean_description(body.description_en.as_deref())?;
    let ar = clean_description(body.description_ar.as_deref())?;
    if en.is_none() && ar.is_none() {
        return Err(AppError::Validation(
            "give description_en, description_ar or both".into(),
        ));
    }
    let mut tx = SecurityTx::begin(
        state,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "catalog_asset",
            Some(id),
        )
        .comment("catalog description drafted"),
    )
    .await?;
    let updated: Option<CatalogAssetSummary> = sqlx::query_as(&format!(
        "UPDATE catalog_asset a SET description_en = given.en, description_ar = given.ar, \
                description_status = CASE WHEN given.none THEN 'missing' ELSE 'draft' END, \
                description_by = CASE WHEN given.none THEN NULL ELSE $5::uuid END, \
                description_reviewed_by = NULL, \
                row_version = a.row_version + 1, updated_at = now() \
           FROM (SELECT t.en, t.ar, COALESCE(t.en, t.ar) IS NULL AS none \
                   FROM (SELECT NULLIF(COALESCE($3, o.description_en), '') AS en, \
                                NULLIF(COALESCE($4, o.description_ar), '') AS ar \
                           FROM catalog_asset o WHERE o.id = $1) t) given \
          WHERE a.id = $1 AND a.row_version = $2 RETURNING {ASSET_COLUMNS}"
    ))
    .bind(id)
    .bind(expected)
    .bind(&en)
    .bind(&ar)
    .bind(ctx.user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let Some(updated) = updated else {
        return Err(AppError::VersionConflict);
    };
    // What was written is found from now on.
    let [names, reference, descriptions] = search_words(&Asset {
        reference: updated.asset_ref.clone(),
        name_en: updated.name_en.clone(),
        name_ar: updated.name_ar.clone(),
        description_en: updated.description_en.clone(),
        description_ar: updated.description_ar.clone(),
        ..Asset::default()
    });
    sqlx::query(&format!(
        "UPDATE catalog_asset a SET search = {SEARCH_VECTOR} \
           FROM (SELECT $2::text AS names, $3::text AS reference, $4::text AS descriptions) t \
          WHERE a.id = $1"
    ))
    .bind(id)
    .bind(names)
    .bind(reference)
    .bind(descriptions)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    tx.commit().await?;
    Ok(updated)
}

/// Approves a drafted description at `expected` row version (an
/// administrator of the compliance area). Audited as a configuration change.
pub async fn approve_description(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
    expected: i64,
) -> Result<CatalogAssetSummary, AppError> {
    if !AdminArea::Compliance.held_by(ctx) {
        return Err(AppError::Forbidden);
    }
    let mut tx = SecurityTx::begin(
        state,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "catalog_asset",
            Some(id),
        )
        .comment("catalog description approved"),
    )
    .await?;
    let current: Option<(i64, String)> = sqlx::query_as(
        "SELECT row_version, description_status FROM catalog_asset WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let (version, status) = current.ok_or(AppError::NotFound)?;
    if version != expected {
        return Err(AppError::VersionConflict);
    }
    if status != "draft" {
        return Err(AppError::Conflict("only a drafted description is approved"));
    }
    let updated: CatalogAssetSummary = sqlx::query_as(&format!(
        "UPDATE catalog_asset a SET description_status = 'reviewed', description_reviewed_by = $2, \
                row_version = a.row_version + 1, updated_at = now() \
          WHERE a.id = $1 RETURNING {ASSET_COLUMNS}"
    ))
    .bind(id)
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    tx.commit().await?;
    Ok(updated)
}

/// A request for access to an asset.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct CatalogAccessRequest {
    pub id: Uuid,
    pub asset_id: Uuid,
    pub requester_id: Uuid,
    pub reason: String,
    /// `pending`, `granted`, `refused` or `withdrawn`.
    pub status: String,
    /// The role asked for or granted.
    pub role_ref: Option<Uuid>,
    pub decided_by: Option<Uuid>,
    pub decided_at: Option<DateTime<Utc>>,
    /// When the grant waits for a second administrator (D-195).
    pub approval_request_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

const REQUEST_COLUMNS: &str = "id, asset_id, requester_id, reason, status, role_ref, decided_by, \
     decided_at, approval_request_id, created_at";

/// Asks for access.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CatalogAccessRequestBody {
    pub reason: String,
    /// The role that would give the access, when the requester knows it.
    #[serde(default)]
    pub role_id: Option<Uuid>,
}

/// Records `ctx`'s request for access to an asset they can see in the
/// catalogue (a hidden attribute shows by name when the deployment says so,
/// L4-T3), and tells the people who look after it. One pending request per
/// person and asset.
pub async fn request_access(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
    body: &CatalogAccessRequestBody,
) -> Result<CatalogAccessRequest, AppError> {
    let reason = body.reason.trim();
    if reason.is_empty() || reason.chars().count() > 1_000 {
        return Err(AppError::Validation(
            "give a reason of 1 to 1,000 characters".into(),
        ));
    }
    let asset = known_asset(state, ctx, id).await?;
    let owners =
        crate::quality::alerts::recipients(&state.base.db, asset_entity(&asset).0.unwrap_or(""))
            .await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let pending: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM catalog_access_request \
           WHERE asset_id = $1 AND requester_id = $2 AND status = 'pending')",
    )
    .bind(id)
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if pending {
        return Err(AppError::Conflict(
            "you already asked for access to this asset",
        ));
    }
    let request: CatalogAccessRequest = sqlx::query_as(&format!(
        "INSERT INTO catalog_access_request (asset_id, requester_id, reason, role_ref) \
         VALUES ($1, $2, $3, $4) RETURNING {REQUEST_COLUMNS}"
    ))
    .bind(id)
    .bind(ctx.user_id)
    .bind(reason)
    .bind(body.role_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_audit::write_business_event_in_tx(
        &mut tx,
        &attome_audit::audit_service(state),
        attome_audit::BusinessEvent::new(
            "catalog_access_request",
            request.id,
            AuditOperation::Submitted,
            "catalog.access_requested",
            ctx.user_id,
        ),
    )
    .await?;
    for owner in owners.into_iter().filter(|owner| *owner != ctx.user_id) {
        attome_notification::dispatch::create_dispatch_in_tx(
            &mut tx,
            &state.base.config.notification,
            access_notice(state, owner, &asset, AccessNews::Asked(reason)),
            None,
        )
        .await?;
    }
    attome_db::tx::commit(tx).await?;
    Ok(request)
}

/// The asset `id`, when `ctx` may know of it: one the catalogue shows them, or
/// an attribute hidden from them where the deployment names those.
async fn known_asset(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
) -> Result<CatalogAssetSummary, AppError> {
    let scope = asset_scope(state, ctx);
    match visible_asset(state, &scope, id).await {
        Err(AppError::NotFound) if setting_is_on(state, SHOW_HIDDEN_SETTING) => {}
        seen => return seen,
    }
    any_asset(state, id)
        .await?
        .filter(|asset| {
            asset.kind == "attribute"
                && asset_entity(asset)
                    .0
                    .is_some_and(|entity| scope.shows(entity, None))
        })
        .ok_or(AppError::NotFound)
}

/// The asset `id`, whoever asks.
async fn any_asset(state: &EngineState, id: Uuid) -> Result<Option<CatalogAssetSummary>, AppError> {
    sqlx::query_as(&format!(
        "SELECT {ASSET_COLUMNS} FROM catalog_asset a WHERE a.id = $1"
    ))
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// What a notice about a request for access says.
#[derive(Debug, Clone, Copy)]
enum AccessNews<'a> {
    /// To the people who look after the asset, with the reason given.
    Asked(&'a str),
    /// To the person who asked.
    Granted,
    /// To the person who asked.
    Refused,
}

/// The subject and the body of a notice about `asset`, in Arabic or English.
/// Pure.
fn access_text(news: AccessNews<'_>, asset: &str, arabic: bool) -> (String, String) {
    match (news, arabic) {
        (AccessNews::Asked(reason), false) => (
            format!("Access asked for: {asset}"),
            format!("Someone asks for access to {asset}: {reason}"),
        ),
        (AccessNews::Asked(reason), true) => (
            format!("طلب صلاحية: {asset}"),
            format!("يطلب أحد الأشخاص صلاحية الوصول إلى {asset}: {reason}"),
        ),
        (AccessNews::Granted, false) => (
            format!("You have access to {asset}"),
            format!("Your request for access to {asset} was accepted."),
        ),
        (AccessNews::Granted, true) => (
            format!("لديك الآن صلاحية الوصول إلى {asset}"),
            format!("قُبل طلبك للوصول إلى {asset}."),
        ),
        (AccessNews::Refused, false) => (
            format!("No access to {asset}"),
            format!("Your request for access to {asset} was refused."),
        ),
        (AccessNews::Refused, true) => (
            format!("لا صلاحية للوصول إلى {asset}"),
            format!("رُفض طلبك للوصول إلى {asset}."),
        ),
    }
}

/// The notice that tells `user` about a request for access to `asset`, in
/// their language.
fn access_notice(
    state: &EngineState,
    user: Uuid,
    asset: &CatalogAssetSummary,
    news: AccessNews<'_>,
) -> attome_notification::dispatch::DispatchRequest {
    let locale: String = state.user_locale(user).chars().take(2).collect();
    let arabic = locale == "ar";
    let (first, second) = if arabic {
        (&asset.name_ar, &asset.name_en)
    } else {
        (&asset.name_en, &asset.name_ar)
    };
    let name = first
        .as_ref()
        .or(second.as_ref())
        .unwrap_or(&asset.asset_ref);
    let (subject, body) = access_text(news, name, arabic);
    attome_notification::dispatch::DispatchRequest {
        template_key: None,
        locale,
        recipient_user_ref: Some(user),
        is_global: false,
        organization_ref: None,
        channels: None,
        subject: Some(subject),
        body_html: None,
        body_text: Some(body),
        route: Some(match news {
            AccessNews::Asked(_) => "/xrm/admin/data/catalog?tab=requests".to_owned(),
            AccessNews::Granted | AccessNews::Refused => {
                format!("/xrm/admin/data/catalog?id={}", asset.id)
            }
        }),
        variables: HashMap::new(),
        priority: "normal".to_owned(),
        escalate_after_minutes: None,
        escalate_channels: None,
    }
}

/// Tells the person who asked how it went. The decision stands when this
/// fails.
async fn tell_requester(
    state: &EngineState,
    request: &CatalogAccessRequest,
    asset: &CatalogAssetSummary,
    news: AccessNews<'_>,
) {
    let notice = access_notice(state, request.requester_id, asset, news);
    if let Err(error) = attome_notification::dispatch::create_dispatch(
        &state.base.db,
        &state.base.config.notification,
        notice,
    )
    .await
    {
        tracing::warn!(request = %request.id, %error, "catalog access: could not tell the requester");
    }
}

/// A request for access as the people who decide it see it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CatalogAccessRequestItem {
    #[serde(flatten)]
    pub request: CatalogAccessRequest,
    pub asset: CatalogAssetSummary,
    /// Whether the caller may give it: it still waits, and it is not a request
    /// of their own.
    pub can_grant: bool,
}

/// The domains whose requests for access a person may decide, binding `$1`:
/// NULL for an administrator of the compliance area (all of them), else those
/// they own, steward or deputise.
const DECIDES: &str = "($1::uuid IS NULL OR EXISTS ( \
     SELECT 1 FROM data_domain d JOIN governance_role g ON g.domain_ref = d.id \
      WHERE d.id = COALESCE(a.domain_ref, (SELECT e.domain_ref FROM entity_info e \
                                            WHERE e.logicalname = COALESCE(a.parent_ref, a.ref))) \
        AND d.is_deleted = false AND g.user_id = $1 \
        AND g.role IN ('owner', 'steward', 'deputy')))";

/// The requests for access in the status `$2`, or in every one.
const REQUESTED: &str = "FROM catalog_access_request r JOIN catalog_asset a ON a.id = r.asset_id \
     WHERE ($2::text IS NULL OR r.status = $2)";

/// A page of the requests for access `ctx` may decide, in `status` or in every
/// one: the longest waiting first, then the latest decided.
pub async fn access_requests(
    state: &EngineState,
    ctx: &SecurityContext,
    status: Option<&str>,
    page_size: i64,
    offset: i64,
) -> Result<(Vec<CatalogAccessRequestItem>, i64), AppError> {
    let db = &state.base.db;
    let decider = (!AdminArea::Compliance.held_by(ctx)).then_some(ctx.user_id);
    let requests: Vec<CatalogAccessRequest> = sqlx::query_as(&format!(
        "SELECT r.id, r.asset_id, r.requester_id, r.reason, r.status, r.role_ref, r.decided_by, \
                r.decided_at, r.approval_request_id, r.created_at {REQUESTED} AND {DECIDES} \
          ORDER BY r.status <> 'pending', r.decided_at DESC, r.created_at, r.id \
          LIMIT $3 OFFSET $4"
    ))
    .bind(decider)
    .bind(status)
    .bind(page_size)
    .bind(offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) {REQUESTED} AND {DECIDES}"))
        .bind(decider)
        .bind(status)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
    let ids: Vec<Uuid> = requests.iter().map(|r| r.asset_id).collect();
    let assets: Vec<CatalogAssetSummary> = sqlx::query_as(&format!(
        "SELECT {ASSET_COLUMNS} FROM catalog_asset a WHERE a.id = ANY($1)"
    ))
    .bind(&ids)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let assets: HashMap<Uuid, CatalogAssetSummary> =
        assets.into_iter().map(|a| (a.id, a)).collect();
    let items = requests
        .into_iter()
        .filter_map(|request| {
            let asset = assets.get(&request.asset_id)?.clone();
            Some(CatalogAccessRequestItem {
                can_grant: request.status == "pending" && !is_own(ctx, &request),
                request,
                asset,
            })
        })
        .collect();
    Ok((items, total))
}

/// Whether `ctx` decides who gets access to `asset`: an administrator of the
/// compliance area, or an owner, steward or deputy of its data domain (its
/// entity's, for an entity or attribute asset).
pub async fn owns_asset(
    state: &EngineState,
    ctx: &SecurityContext,
    asset: &CatalogAssetSummary,
) -> Result<bool, AppError> {
    if AdminArea::Compliance.held_by(ctx) {
        return Ok(true);
    }
    let Some(domain) = domain_of(state, asset).await? else {
        return Ok(false);
    };
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM data_domain d \
                          JOIN governance_role g ON g.domain_ref = d.id \
                         WHERE d.id = $1 AND d.is_deleted = false AND g.user_id = $2 \
                           AND g.role IN ('owner', 'steward', 'deputy'))",
    )
    .bind(domain)
    .bind(ctx.user_id)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// The request `id` and the asset it is about, when `ctx` decides it.
async fn request_to_decide(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
) -> Result<(CatalogAccessRequest, CatalogAssetSummary), AppError> {
    let request: CatalogAccessRequest = sqlx::query_as(&format!(
        "SELECT {REQUEST_COLUMNS} FROM catalog_access_request WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    let asset = any_asset(state, request.asset_id)
        .await?
        .ok_or(AppError::NotFound)?;
    if !owns_asset(state, ctx, &asset).await? {
        return Err(AppError::NotFound);
    }
    Ok((request, asset))
}

/// Whether `ctx` asked for this access themselves, so that somebody else has
/// to grant it. An administrator holds every privilege already.
fn is_own(ctx: &SecurityContext, request: &CatalogAccessRequest) -> bool {
    request.requester_id == ctx.user_id && !ctx.is_admin
}

/// A role that gives what a request for access asks for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct CatalogAccessRole {
    pub id: Uuid,
    pub name: String,
    pub description: Option<String>,
    /// How many privileges it carries: whoever gets the role gets them all.
    pub privileges: usize,
}

/// The most roles a request is offered.
const ROLES_LIMIT: usize = 200;

/// The roles `ctx` can answer the request `id` with, the smallest first. Each
/// lets its holder read the asset's entity, and the attribute itself where
/// that takes a grant of its own; carries nothing `ctx` may not hand out and
/// never full administration; and is new to the person who asked. For an asset
/// that belongs to no entity it is any role within those limits. None for a
/// request of their own, which somebody else grants.
pub async fn roles_for(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
) -> Result<Vec<CatalogAccessRole>, AppError> {
    let (request, asset) = request_to_decide(state, ctx, id).await?;
    if is_own(ctx, &request) {
        return Ok(Vec::new());
    }
    let (entity, field) = asset_entity(&asset);
    let gated = entity.zip(field).filter(|(entity, field)| {
        state.entities.load().get(entity).is_some_and(|meta| {
            meta.attrs
                .iter()
                .any(|a| a.logicalname == *field && a.is_read_gated())
        })
    });
    let roles: Vec<(Uuid, String, Option<String>, Vec<String>)> = sqlx::query_as(
        "SELECT r.id, r.name::text, r.description::text, \
                COALESCE(array_agg(DISTINCT p.key::text) FILTER (WHERE p.key IS NOT NULL), \
                         ARRAY[]::text[]) \
           FROM role r \
           LEFT JOIN role_mm_privilege rp ON rp.role_ref = r.id AND rp.is_deleted = false \
           LEFT JOIN privilege p ON p.id = rp.privilege_ref AND p.is_active = true \
          WHERE r.is_deleted = false AND r.is_active IS NOT FALSE \
            AND NOT EXISTS (SELECT 1 FROM user_account_mm_role h \
                             WHERE h.role_ref = r.id AND h.user_ref = $1 AND h.is_deleted = false \
                               AND (h.valid_until IS NULL OR h.valid_until > now())) \
            AND ($3::text IS NULL OR EXISTS ( \
                 SELECT 1 FROM role_mm_field_security_profile rf \
                   JOIN field_security_profile_field f ON f.profile_ref = rf.profile_ref \
                  WHERE rf.role_ref = r.id AND rf.is_deleted = false AND f.can_read = true \
                    AND f.mask_format IS NULL AND f.read_condition IS NULL \
                    AND f.entity_logicalname = $2 AND f.field_logicalname = $3)) \
          GROUP BY r.id \
         HAVING ($2::text IS NULL OR bool_or(p.key = $2 || '.read')) \
            AND bool_or(p.key = 'system.admin') IS NOT TRUE \
          ORDER BY count(DISTINCT p.key), lower(r.name), r.id",
    )
    .bind(request.requester_id)
    .bind(entity)
    .bind(gated.map(|(_, field)| field))
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(roles
        .into_iter()
        .filter(|(.., privileges)| {
            attome_security::grants::beyond_ceiling(ctx, privileges).is_empty()
        })
        .take(ROLES_LIMIT)
        .map(|(id, name, description, privileges)| CatalogAccessRole {
            id,
            name,
            description,
            privileges: privileges.len(),
        })
        .collect())
}

/// Decides an access request.
#[derive(Debug, Clone, Deserialize, ToSchema)]
pub struct CatalogAccessDecisionBody {
    /// `true` grants the role; `false` refuses.
    pub grant: bool,
    /// The role to grant; the one asked for when omitted.
    #[serde(default)]
    pub role_id: Option<Uuid>,
    /// When the granted role ends (Q10).
    #[serde(default)]
    pub valid_until: Option<DateTime<Utc>>,
}

/// Decides a pending request as the asset's owner, who never grants a request
/// of their own. A grant goes through
/// `attome_security::admin::grant_role_as`, the admin route's own path:
/// step-up, the grant ceiling and the D-195 approval gate, so a gated grant
/// waits (`approval_request_id`) and nothing is skipped. The request is
/// claimed first, so two decisions cannot both act; a grant that is then
/// refused leaves it pending again.
pub async fn decide_access(
    state: &EngineState,
    caller: attome_auth::step_up::Caller,
    ctx: &SecurityContext,
    request_id: Uuid,
    body: &CatalogAccessDecisionBody,
) -> Result<CatalogAccessRequest, AppError> {
    let (request, asset) = request_to_decide(state, ctx, request_id).await?;
    if body.grant && is_own(ctx, &request) {
        return Err(AppError::in_words(
            "You asked for this access yourself. Somebody else has to give it.",
            "أنت من طلب هذه الصلاحية، ويجب أن يمنحها شخص آخر.",
        ));
    }
    let role = body.role_id.or(request.role_ref);
    if body.grant && role.is_none() {
        return Err(AppError::Validation(
            "a grant names role_id (the request asked for none)".into(),
        ));
    }
    let claimed: Option<CatalogAccessRequest> = sqlx::query_as(&format!(
        "UPDATE catalog_access_request SET status = $2, decided_by = $3, decided_at = now(), \
                role_ref = COALESCE($4, role_ref), row_version = row_version + 1 \
          WHERE id = $1 AND status = 'pending' RETURNING {REQUEST_COLUMNS}"
    ))
    .bind(request_id)
    .bind(if body.grant { "granted" } else { "refused" })
    .bind(ctx.user_id)
    .bind(role)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some(claimed) = claimed else {
        return Err(AppError::Conflict("the request is already decided"));
    };
    if !body.grant {
        attome_audit::write_business_event(
            state,
            "catalog_access_request",
            request_id,
            AuditOperation::Rejected,
            "catalog.access_refused",
            ctx.user_id,
            None,
            None,
            String::new(),
        )
        .await;
        tell_requester(state, &claimed, &asset, AccessNews::Refused).await;
        return Ok(claimed);
    }
    let reason = format!("catalog access: {}", request.reason);
    let outcome = attome_security::admin::grant_role_as(
        state,
        caller,
        ctx,
        request.requester_id,
        role.unwrap_or_default(),
        body.valid_until,
        Some(&reason),
    )
    .await;
    match outcome {
        Ok(attome_security::admin::RoleGrantOutcome::Assigned(_)) => {
            tell_requester(state, &claimed, &asset, AccessNews::Granted).await;
            Ok(claimed)
        }
        Ok(attome_security::admin::RoleGrantOutcome::Pending(approval)) => {
            sqlx::query_as(&format!(
                "UPDATE catalog_access_request SET approval_request_id = $2 \
              WHERE id = $1 RETURNING {REQUEST_COLUMNS}"
            ))
            .bind(request_id)
            .bind(approval)
            .fetch_one(&state.base.db)
            .await
            .map_err(AppError::internal)
        }
        Err(error) => {
            // Back to pending: the grant was refused, nothing was given.
            let _ = sqlx::query(
                "UPDATE catalog_access_request SET status = 'pending', decided_by = NULL, \
                        decided_at = NULL WHERE id = $1",
            )
            .bind(request_id)
            .execute(&state.base.db)
            .await
            .inspect_err(
                |e| tracing::warn!(error = %e, "catalog access: could not reopen a request"),
            );
            Err(error)
        }
    }
}

/// An attribute about people, and what uses it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PersonalDataItem {
    /// Its asset in the catalogue.
    pub asset_id: Option<Uuid>,
    pub entity: String,
    pub attribute: String,
    /// In the reader's language.
    pub entity_name: String,
    pub attribute_name: String,
    /// How sensitive its values are: `personal`, `financial`, `health`, or
    /// `secret`.
    pub label: String,
    /// The definitions that use it, or its entity without saying which
    /// attributes.
    pub used_by: Vec<Use>,
}

#[derive(sqlx::FromRow)]
struct PersonalRow {
    asset_id: Option<Uuid>,
    entity: String,
    attribute: String,
    entity_name: String,
    attribute_name: String,
    label: String,
}

/// The attributes in use an [`AssetScope`] lets through (`$1`, `$2`).
const FIELDS_IN_SCOPE: &str = "FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
      LEFT JOIN catalog_asset c \
        ON c.kind = 'attribute' AND c.ref = e.logicalname || '.' || a.logicalname \
     WHERE a.is_active IS NOT FALSE AND e.is_active IS NOT FALSE \
       AND ($1::text[] IS NULL OR e.logicalname = ANY($1)) \
       AND NOT ((e.logicalname || '.' || a.logicalname) = ANY($2))";

/// L4-T5: a page of the attributes about people `scope` may see
/// ([`Sensitivity::FIELD_IS_PERSONAL`]), by entity and attribute, each with
/// what uses it, named in the language of `locale`.
pub async fn personal_data_map(
    state: &EngineState,
    scope: &AssetScope,
    locale: Option<&str>,
    page_size: i64,
    offset: i64,
) -> Result<(Vec<PersonalDataItem>, i64), AppError> {
    let db = &state.base.db;
    let rows: Vec<PersonalRow> = sqlx::query_as(&format!(
        "SELECT c.id AS asset_id, e.logicalname::text AS entity, a.logicalname::text AS attribute, \
                COALESCE(e.name, e.logicalname)::text AS entity_name, \
                COALESCE(a.name, a.logicalname)::text AS attribute_name, {} AS label \
                {FIELDS_IN_SCOPE} AND {} \
          ORDER BY e.logicalname, a.logicalname LIMIT $3 OFFSET $4",
        Sensitivity::OF_FIELD,
        Sensitivity::FIELD_IS_PERSONAL
    ))
    .bind(scope.entities.as_deref())
    .bind(&scope.hidden_attributes)
    .bind(page_size)
    .bind(offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar(&format!(
        "SELECT count(*) {FIELDS_IN_SCOPE} AND {}",
        Sensitivity::FIELD_IS_PERSONAL
    ))
    .bind(scope.entities.as_deref())
    .bind(&scope.hidden_attributes)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    let nodes: Vec<NodeRef> = rows
        .iter()
        .map(|row| NodeRef::Data {
            entity: row.entity.clone(),
            attribute: Some(row.attribute.clone()),
        })
        .collect();
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let used_by = links::uses_of(&mut conn, &nodes, LINEAGE_LIMIT).await?;
    drop(conn);
    let (labels, deployment) = (state.labels.load(), state.deployment_locale());
    let names = ReaderNames::new(&labels, locale, &deployment);
    let items = rows
        .into_iter()
        .zip(used_by)
        .map(|(row, mut used_by)| {
            for user in &mut used_by {
                user.read_by(&names);
            }
            PersonalDataItem {
                asset_id: row.asset_id,
                entity_name: names.entity(&row.entity, row.entity_name),
                attribute_name: names.field(&row.entity, &row.attribute, row.attribute_name),
                entity: row.entity,
                attribute: row.attribute,
                label: row.label,
                used_by,
            }
        })
        .collect();
    Ok((items, total))
}

/// One asset as the export lists it: metadata only, never record values.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct CatalogExportAsset {
    pub kind: String,
    #[serde(rename = "ref")]
    pub asset_ref: String,
    pub parent_ref: Option<String>,
    pub name_en: Option<String>,
    pub name_ar: Option<String>,
    pub description_en: Option<String>,
    pub description_ar: Option<String>,
    pub description_status: String,
    pub domain: Option<String>,
    pub label: Option<String>,
    pub certified: bool,
    pub updated_at: DateTime<Utc>,
}

/// The setting the export answers behind.
pub const EXPORT_SETTING: &str = "catalog.export_enabled";

/// A page of the whole catalogue for a harvester, when the deployment turned
/// the export on (`catalog.export_enabled`); `NotFound` otherwise.
pub async fn export_assets(
    state: &EngineState,
    page_size: i64,
    offset: i64,
) -> Result<(Vec<CatalogExportAsset>, i64), AppError> {
    if !setting_is_on(state, EXPORT_SETTING) {
        return Err(AppError::NotFound);
    }
    let certified = if table_exists(&state.base.db, "governance_certification").await? {
        "EXISTS (SELECT 1 FROM governance_certification c WHERE c.asset_kind = a.kind \
            AND c.asset_ref = a.ref AND c.status = 'certified')"
    } else {
        "false"
    };
    let domain = if table_exists(&state.base.db, "data_domain").await? {
        "(SELECT d.name FROM data_domain d WHERE d.id = a.domain_ref)"
    } else {
        "NULL::text"
    };
    let items: Vec<CatalogExportAsset> = sqlx::query_as(&format!(
        "SELECT a.kind, a.ref AS asset_ref, a.parent_ref, a.name_en, a.name_ar, a.description_en, \
                a.description_ar, a.description_status, {domain} AS domain, a.label, \
                {certified} AS certified, a.updated_at \
           FROM catalog_asset a ORDER BY a.kind, a.ref LIMIT $1 OFFSET $2"
    ))
    .bind(page_size)
    .bind(offset)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar("SELECT count(*) FROM catalog_asset")
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    Ok((items, total))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn row(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn names_come_from_the_first_set_column() {
        let r = row(
            json!({ "name": "contact", "display_name": "Contact", "display_name_ar": "جهة اتصال", "description": " " }),
        );
        let a = asset_from("entity", "contact".into(), None, &r);
        assert_eq!(a.name_en.as_deref(), Some("Contact"));
        assert_eq!(a.name_ar.as_deref(), Some("جهة اتصال"));
        assert_eq!(a.description_en, None, "a blank description is none");
        // regression: no stored query had a name.
        let query = asset_from(
            "saved_query",
            "q".into(),
            None,
            &row(json!({ "record_no": "Open deals" })),
        );
        assert_eq!(query.name_en.as_deref(), Some("Open deals"));
    }

    #[test]
    fn inactive_and_deleted_rows_are_left_out() {
        assert!(live(&row(json!({ "id": "a" }))));
        assert!(live(&row(
            json!({ "is_active": true, "is_deleted": false })
        )));
        assert!(!live(&row(json!({ "is_active": false }))));
        assert!(!live(&row(json!({ "is_deleted": true }))));
    }

    #[test]
    fn an_asset_is_found_by_its_names_reference_and_description() {
        let a = Asset {
            kind: "attribute",
            reference: "invoice.issued_date".into(),
            name_en: Some("Issued".into()),
            name_ar: Some("فاتورة".into()),
            description_ar: Some("إصدار الفواتير".into()),
            ..Asset::default()
        };
        let [names, reference, descriptions] = search_words(&a);
        assert!(names.starts_with("Issued "), "{names}");
        assert_eq!(reference, "invoice issued date", "each of its words");
        assert!(
            !descriptions.contains('إ'),
            "alef forms are folded: {descriptions}"
        );
        let view = Asset {
            reference: Uuid::nil().to_string(),
            ..Asset::default()
        };
        assert_eq!(
            search_words(&view)[1],
            "",
            "nobody looks for a piece of an id"
        );
    }

    // regression: a search found nothing until the last word was typed out.
    #[test]
    fn a_search_answers_while_it_is_typed() {
        assert_eq!(
            words_query(Some(" Invoice iss ")).as_deref(),
            Some("'invoice':* & 'iss':*")
        );
        assert_eq!(
            words_query(Some("account.billing_city'; --")).as_deref(),
            Some("'account':* & 'billing':* & 'city':*"),
            "nothing but letters and digits reaches the query"
        );
        assert_eq!(words_query(Some(" .. ")), None);
        assert_eq!(words_query(None), None);
    }

    #[test]
    fn a_scope_shows_what_the_person_may_read() {
        let scope = AssetScope {
            entities: Some(vec!["contact".into()]),
            hidden_attributes: vec!["contact.iqama_no".into()],
        };
        assert!(scope.shows("contact", None));
        assert!(scope.shows("contact", Some("email")));
        assert!(!scope.shows("contact", Some("iqama_no")));
        assert!(!scope.shows("salary", Some("amount")));
        assert!(AssetScope::default().shows("salary", Some("amount")));
    }

    #[test]
    fn a_profile_names_only_what_is_shown() {
        let profile =
            json!({ "row_count": 3, "fields": [{ "field": "email" }, { "field": "iqama_no" }] });
        let shown = profile_of(profile, |f| f == "email");
        assert_eq!(shown["fields"], json!([{ "field": "email" }]));
        assert_eq!(shown["row_count"], 3);
    }
}
