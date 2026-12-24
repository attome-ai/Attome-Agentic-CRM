//! A23-T4: validating a staged import (a dry run). [`validate`] reads the
//! job's staged rows in batches of [`VALIDATE_BATCH`] and, for each row:
//!
//! 1. applies the job's mapping (`import_job.mapping`, [`ImportMapping`]):
//!    rename, skip, split, constant;
//! 2. turns each cell's text into the target field's type (numbers and dates
//!    with Western digits, booleans, choice labels through the A6-T3
//!    matcher) and runs the generic create's own validator
//!    ([`crate::entity_mutation::validate_body`]);
//! 3. resolves lookups by id, name, code or external key with one query per
//!    lookup field per batch (`= ANY($1)`), caching every answer for the
//!    whole job; a value that matches no record or several is a row error,
//!    or, with `ignore_missing_links`, a value no record holds leaves an
//!    optional field empty;
//! 4. matches existing records by the job's `match_columns` (or a mapped
//!    `id`) with one query per batch and sets the row's action from the
//!    job's `match_mode`: `create` skips a row that exists, `update` skips one
//!    that does not, `upsert` does both;
//! 5. runs the A15 duplicate check for each row it would create, as the job's
//!    creator, and notes a row whose match key repeats an earlier row of the
//!    file.
//!
//! Each row's mapped values, status (`valid`/`invalid`), action, matched
//! record and errors are written back to `import_stage`; the counts
//! `{create, update, skip, invalid, duplicates}` go to `import_job.counts`
//! and the job becomes `validated`. Nothing here writes an entity table:
//! validation is the dry run. Running it again recomputes every row, and the
//! counts are read back from the stage, so a rerun converges.
//!
//! A file exported with `id` and `row_version` reads back as updates that
//! expect the exported version (A23-T14): a record changed in between is
//! refused when the import applies, never overwritten.
//!
//! Matching existing records reads every live record, whatever the creator
//! may see: an import is an administrator's tool, and the apply step writes
//! with the creator's own security.

use std::collections::{HashMap, HashSet};

use attome_core::{AttrInfo, EngineState, FieldType, quote_ident};
use attome_server::security::SecurityContext;
use attome_types::AppError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::attr_crypto;
use crate::data_mapping::{
    ChoiceMatchers, DataMappingField, load_choice_matchers, match_choice_value,
};

/// The columns an export starts with: they name the record a row updates and
/// the version it was exported at.
pub const RECORD_COLUMNS: [&str; 2] = ["id", "row_version"];

/// Staged rows read, checked and written back per round.
pub const VALIDATE_BATCH: i64 = 2_000;

/// How a staged file's columns become record fields. An empty `columns`
/// list maps every column to the field of the same name.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportMapping {
    #[serde(default)]
    pub columns: Vec<ColumnMap>,
    /// How each lookup field's cell names its record; a lookup without an
    /// entry matches the target's primary name field, else `name`, else
    /// `code`, else its id.
    #[serde(default)]
    pub lookups: HashMap<String, LookupMap>,
    /// A lookup value no record holds leaves the field empty (in a new
    /// record; an existing one keeps its value) instead of refusing the row.
    /// A required lookup still refuses it.
    #[serde(default)]
    pub ignore_missing_links: bool,
}

/// One column rule: `source` to `target` (the source name by default),
/// `skip`, `split` into several fields, or a `constant` for `target`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ColumnMap {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub skip: bool,
    #[serde(default)]
    pub split: Option<SplitMap>,
    #[serde(default)]
    pub constant: Option<Value>,
}

/// Splits a cell at `separator` into `targets`, in order; the last target
/// keeps the rest of the text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SplitMap {
    pub separator: String,
    pub targets: Vec<String>,
}

/// What a lookup cell holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LookupBy {
    /// The record's id.
    Id,
    /// A display name (`field`, `name` by default).
    #[default]
    Name,
    /// A code (`field`, `code` by default); a hierarchy's parent by its code.
    Code,
    /// An external id (`field` must be an external-id attribute, A29).
    Key,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LookupMap {
    #[serde(default)]
    pub by: LookupBy,
    /// The target attribute the cell is matched against.
    #[serde(default)]
    pub field: Option<String>,
}

impl LookupMap {
    fn match_field(&self) -> Option<&str> {
        match (self.by, self.field.as_deref()) {
            (LookupBy::Id, _) => None,
            (_, Some(field)) => Some(field),
            (LookupBy::Name, None) => Some("name"),
            (LookupBy::Code, None) => Some("code"),
            (LookupBy::Key, None) => Some(""),
        }
    }
}

/// One problem with one row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RowError {
    pub field: String,
    pub code: String,
    /// The i18n key the screen shows, `import.error.<code>`.
    pub message_key: String,
}

impl RowError {
    fn new(field: &str, code: &str) -> Self {
        Self {
            field: field.to_owned(),
            code: code.to_owned(),
            message_key: format!("import.error.{code}"),
        }
    }
}

/// What applying a valid row would do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Create,
    Update,
    Skip,
}

impl Action {
    fn as_str(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Update => "update",
            Self::Skip => "skip",
        }
    }

    /// The action for a row under `match_mode`, given whether it matched.
    pub fn for_mode(match_mode: &str, matched: bool) -> Self {
        match (match_mode, matched) {
            ("create", true) | ("update", false) => Self::Skip,
            ("create", false) | ("upsert", false) => Self::Create,
            _ => Self::Update,
        }
    }
}

/// The job's counts after validation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct ValidateCounts {
    pub create: i64,
    pub update: i64,
    pub skip: i64,
    pub invalid: i64,
    pub duplicates: i64,
}

impl ImportMapping {
    /// The file's column that fills `field`: the one a rule sends there, or
    /// with no rules the one named like it. Pure.
    pub fn source_of<'a>(&'a self, field: &'a str) -> Option<&'a str> {
        if self.columns.is_empty() {
            return Some(field);
        }
        self.columns
            .iter()
            .filter(|c| !c.skip)
            .find(|c| match &c.split {
                Some(split) => split.targets.iter().any(|t| t == field),
                None => c.target.as_deref().or(c.source.as_deref()) == Some(field),
            })
            .and_then(|c| c.source.as_deref())
    }

    /// Checks the rules' shape against the entity's fields: every target is
    /// a field, or the `id` or `row_version` an export wrote; a constant and
    /// a split name their targets.
    pub fn check(&self, attrs: &[AttrInfo]) -> Result<(), AppError> {
        let known: HashSet<&str> = attrs.iter().map(|a| a.logicalname.as_str()).collect();
        let field = |name: &str| -> Result<(), AppError> {
            if known.contains(name) {
                Ok(())
            } else {
                Err(AppError::Validation(format!(
                    "mapping: {name} is not a field of this entity"
                )))
            }
        };
        for (i, column) in self.columns.iter().enumerate() {
            if column.skip {
                continue;
            }
            match (&column.constant, &column.split) {
                (Some(_), Some(_)) => {
                    return Err(AppError::Validation(format!(
                        "mapping column {i}: a constant cannot also split"
                    )));
                }
                (Some(_), None) => {
                    field(column.target.as_deref().ok_or_else(|| {
                        AppError::Validation(format!(
                            "mapping column {i}: a constant needs a target"
                        ))
                    })?)?;
                }
                (None, Some(split)) => {
                    if column.source.is_none()
                        || split.targets.is_empty()
                        || split.separator.is_empty()
                    {
                        return Err(AppError::Validation(format!(
                            "mapping column {i}: a split needs a source, a separator and targets"
                        )));
                    }
                    for target in &split.targets {
                        field(target)?;
                    }
                }
                (None, None) => {
                    let source = column.source.as_deref().ok_or_else(|| {
                        AppError::Validation(format!("mapping column {i}: give a source"))
                    })?;
                    let target = column.target.as_deref().unwrap_or(source);
                    if !RECORD_COLUMNS.contains(&target) {
                        field(target)?;
                    }
                }
            }
        }
        for name in self.lookups.keys() {
            let attr = attrs.iter().find(|a| &a.logicalname == name);
            if attr.is_none_or(|a| a.field_type() != FieldType::Lookup) {
                return Err(AppError::Validation(format!(
                    "mapping.lookups: {name} is not a lookup field"
                )));
            }
        }
        Ok(())
    }

    /// The row as field name to cell (or constant) value. Of several columns
    /// into one field the last that says something fills it. Pure.
    pub fn apply(&self, raw: &Map<String, Value>) -> Map<String, Value> {
        if self.columns.is_empty() {
            return raw.clone();
        }
        let mut out = Map::new();
        let fill = |out: &mut Map<String, Value>, target: &str, cell: Value| {
            let empty = cell.is_null() || cell.as_str().is_some_and(|text| text.trim().is_empty());
            if !(empty && out.contains_key(target)) {
                out.insert(target.to_owned(), cell);
            }
        };
        for column in &self.columns {
            if column.skip {
                continue;
            }
            if let Some(constant) = &column.constant {
                if let Some(target) = &column.target {
                    out.insert(target.clone(), constant.clone());
                }
                continue;
            }
            let Some(source) = column.source.as_deref() else {
                continue;
            };
            let Some(cell) = raw.get(source) else {
                continue;
            };
            match &column.split {
                Some(split) => {
                    let text = cell.as_str().unwrap_or_default();
                    let parts = text.splitn(split.targets.len(), split.separator.as_str());
                    for (target, part) in split.targets.iter().zip(parts) {
                        fill(&mut out, target, Value::String(part.trim().to_owned()));
                    }
                }
                None => {
                    let target = column.target.as_deref().unwrap_or(source);
                    fill(&mut out, target, cell.clone());
                }
            }
        }
        out
    }
}

/// An attribute with only a name and a type: the `id` column a match by id
/// compares, and test fixtures.
fn plain_attr(name: &str, field_type: FieldType) -> AttrInfo {
    AttrInfo {
        logicalname: name.to_owned(),
        field_type_int: field_type.to_int(),
        is_required: false,
        max_length: None,
        is_sensitive: false,
        is_write_restricted: false,
        is_sortable: false,
        is_filterable: false,
        lookup_entity_ref: None,
        on_target_delete: Default::default(),
        data_classification: Default::default(),
        sensitivity: Default::default(),
        sensitivity_confirmed: false,
        options: None,
    }
}

/// A boolean cell: English and Arabic yes/no, `1`/`0`. Pure.
fn parse_bool(text: &str) -> Option<bool> {
    match attome_field::western_digits(text)
        .trim()
        .to_lowercase()
        .as_str()
    {
        "true" | "yes" | "y" | "1" | "نعم" => Some(true),
        "false" | "no" | "n" | "0" | "لا" => Some(false),
        _ => None,
    }
}

/// A non-lookup cell as its field's value: `None` for an empty cell. The
/// value still goes through the create validator after this. Pure.
pub fn convert_cell(
    attr: &AttrInfo,
    cell: &Value,
    choices: &ChoiceMatchers,
) -> Result<Option<Value>, RowError> {
    let text = match cell {
        Value::Null => return Ok(None),
        Value::String(s) => s.trim().to_owned(),
        // A mapping constant may already be typed.
        other => return Ok(Some(other.clone())),
    };
    if text.is_empty() {
        return Ok(None);
    }
    let name = attr.logicalname.as_str();
    let ft = attr.field_type();
    let options = attr.options.as_ref();
    let value = match ft {
        FieldType::Bool => {
            Value::Bool(parse_bool(&text).ok_or_else(|| RowError::new(name, "invalid_bool"))?)
        }
        FieldType::Number | FieldType::Currency => {
            attome_field::normalize(&ft, &Value::String(text), options)
                .ok_or_else(|| RowError::new(name, "invalid_number"))?
        }
        FieldType::Choice => match choices.get(name) {
            Some((matcher, multi)) => {
                match_choice_value(matcher, *multi, name, Value::String(text))
                    .map_err(|_| RowError::new(name, "invalid_choice"))?
            }
            None => Value::String(text),
        },
        FieldType::Date | FieldType::DateTime | FieldType::Time => {
            Value::String(attome_field::western_digits(&text))
        }
        FieldType::File | FieldType::Image | FieldType::Formula | FieldType::Rollup => {
            return Err(RowError::new(name, "not_importable"));
        }
        // A2-T3: a json cell is JSON text; a point is `lat,lng` (normalised below).
        FieldType::Json => {
            serde_json::from_str(&text).map_err(|_| RowError::new(name, "invalid_json"))?
        }
        _ => {
            let value = Value::String(text);
            attome_field::normalize(&ft, &value, options).unwrap_or(value)
        }
    };
    Ok(Some(value))
}

/// A mapped value as the text a match or lookup compares. Pure.
fn key_text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// The match key of `values` over `columns`, when every column has a value.
/// Pure.
pub fn match_key(columns: &[String], values: &Map<String, Value>) -> Option<String> {
    let parts: Option<Vec<String>> = columns
        .iter()
        .map(|c| values.get(c).and_then(key_text))
        .collect();
    parts.map(|p| p.join("\u{1f}"))
}

/// What a lookup cell resolved to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Resolved {
    Found(Uuid),
    Missing,
    Ambiguous,
}

/// One lookup field of the job: where it points and how its cells match.
struct LookupTarget {
    field: String,
    required: bool,
    table: String,
    /// `None` matches by id.
    column: Option<AttrInfo>,
}

/// The field a lookup with no mapping rule matches on: the target's
/// primary name field, else `name`, else `code`; `None` matches by id. Pure.
fn implicit_match_field<'a>(
    primary_name: Option<&'a str>,
    fields: impl Iterator<Item = &'a str> + Clone,
) -> Option<&'a str> {
    let has = |name: &str| fields.clone().any(|f| f == name);
    primary_name
        .filter(|p| has(p))
        .or_else(|| ["name", "code"].into_iter().find(|c| has(c)))
}

/// The job, as validation reads it.
#[derive(sqlx::FromRow)]
struct JobRow {
    entity_logicalname: String,
    mapping: Value,
    /// The stage step's counts; `columns` is the file's header.
    counts: Value,
    match_mode: String,
    match_columns: Vec<String>,
    status: String,
    created_by: Uuid,
}

/// Prepares one lookup field: its target table and the column its cells
/// match. `rule` is the mapping's own rule for the field; without one the
/// cells match the target's `name`, else its `code`, else its id, so a
/// lookup to an entity with neither field (`isic_code_ref`) does not fail
/// every import of its entity, mapped or not (found installing v0.1.0).
async fn lookup_target(
    state: &EngineState,
    attr: &AttrInfo,
    rule: Option<&LookupMap>,
) -> Result<LookupTarget, AppError> {
    let target_ref = attr.lookup_entity_ref.ok_or_else(|| {
        AppError::Validation(format!(
            "{}: the lookup has no target entity",
            attr.logicalname
        ))
    })?;
    let (target, primary_name): (String, Option<String>) = sqlx::query_as(
        "SELECT logicalname, primary_name_attribute FROM entity_info \
          WHERE id = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(target_ref)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or_else(|| {
        AppError::Validation(format!(
            "{}: the lookup's target entity is gone",
            attr.logicalname
        ))
    })?;
    let (_, table, target_attrs, _) = crate::entity_crud::resolve_entity(state, &target).await?;
    let Some(rule) = rule else {
        let column = implicit_match_field(
            primary_name.as_deref(),
            target_attrs.iter().map(|a| a.logicalname.as_str()),
        )
        .map(str::to_owned)
        .and_then(|field| target_attrs.into_iter().find(|a| a.logicalname == field));
        return Ok(LookupTarget {
            field: attr.logicalname.clone(),
            required: attr.is_required,
            table,
            column,
        });
    };
    let column = match rule.match_field() {
        None => None,
        Some(field) => {
            let found = target_attrs
                .into_iter()
                .find(|a| a.logicalname == field)
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "mapping.lookups.{}: {table} has no field {field:?}",
                        attr.logicalname
                    ))
                })?;
            if rule.by == LookupBy::Key
                && attome_field::external_id_system(found.options.as_ref()).is_none()
            {
                return Err(AppError::Validation(format!(
                    "mapping.lookups.{}: {field} is not an external id of {table}",
                    attr.logicalname
                )));
            }
            Some(found)
        }
    };
    Ok(LookupTarget {
        field: attr.logicalname.clone(),
        required: attr.is_required,
        table,
        column,
    })
}

/// Resolves every not-yet-cached text of one lookup field with one query.
async fn resolve_lookup_batch(
    state: &EngineState,
    target: &LookupTarget,
    texts: Vec<String>,
    cache: &mut HashMap<(String, String), Resolved>,
) -> Result<(), AppError> {
    let wanted: Vec<String> = texts
        .into_iter()
        .filter(|t| !cache.contains_key(&(target.field.clone(), t.clone())))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if wanted.is_empty() {
        return Ok(());
    }
    let rows: Vec<(String, Uuid)> = match &target.column {
        None => {
            let ids: Vec<Uuid> = wanted
                .iter()
                .filter_map(|t| Uuid::parse_str(t).ok())
                .collect();
            sqlx::query_as(&format!(
                "SELECT id::text, id FROM {} WHERE is_active = TRUE AND id = ANY($1::uuid[])",
                quote_ident(&target.table)
            ))
            .bind(&ids)
            .fetch_all(&state.base.db)
            .await
            .map_err(AppError::internal)?
        }
        Some(column) => {
            // A text column compares as is, so its index serves the lookup.
            let sql = if column.field_type() == FieldType::Text {
                format!(
                    "SELECT {col}, id FROM {} WHERE is_active = TRUE AND {col} = ANY($1::text[])",
                    quote_ident(&target.table),
                    col = quote_ident(&column.logicalname)
                )
            } else {
                format!(
                    "SELECT {col}::text, id FROM {} WHERE is_active = TRUE AND {col}::text = ANY($1::text[])",
                    quote_ident(&target.table),
                    col = quote_ident(&column.logicalname)
                )
            };
            sqlx::query_as(&sql)
                .bind(&wanted)
                .fetch_all(&state.base.db)
                .await
                .map_err(AppError::internal)?
        }
    };
    let mut hits: HashMap<String, Vec<Uuid>> = HashMap::new();
    for (text, id) in rows {
        hits.entry(text).or_default().push(id);
    }
    for text in wanted {
        let resolved = match hits.get(&text).map(Vec::as_slice) {
            Some([id]) => Resolved::Found(*id),
            Some([]) | None => Resolved::Missing,
            Some(_) => Resolved::Ambiguous,
        };
        cache.insert((target.field.clone(), text), resolved);
    }
    Ok(())
}

/// The fields `columns` names, which records are recognised by. A field stored
/// encrypted without a search index cannot be one of them.
pub fn match_fields(columns: &[String], attrs: &[AttrInfo]) -> Result<Vec<AttrInfo>, AppError> {
    columns
        .iter()
        .map(|name| {
            let attr = attrs
                .iter()
                .find(|a| &a.logicalname == name)
                .ok_or_else(|| {
                    AppError::Validation(format!(
                        "match_columns: {name} is not a field of this entity"
                    ))
                })?;
            if attr_crypto::mode_for(attr).is_some_and(|mode| !mode.equality_search()) {
                return Err(AppError::Translated {
                    message: format!(
                        "The field “{name}” is stored encrypted and cannot be searched, so records \
                         cannot be recognised by it."
                    ),
                    translations: [(
                        "ar".to_owned(),
                        format!(
                            "الحقل «{name}» مخزّن مشفّرًا ولا يمكن البحث فيه، فلا يمكن التعرّف على السجلات به."
                        ),
                    )]
                    .into(),
                });
            }
            Ok(attr.clone())
        })
        .collect()
}

/// The existing live records matching each key, by key, in one query. An
/// encrypted field is compared by its blind index, one for each key in the
/// ring, so that a record a key rotation has not reached is found too.
async fn match_existing(
    state: &EngineState,
    table: &str,
    columns: &[AttrInfo],
    keys: &[Vec<String>],
) -> Result<HashMap<usize, Vec<(Uuid, i64)>>, AppError> {
    if keys.is_empty() || columns.is_empty() {
        return Ok(HashMap::new());
    }
    let arrays: Vec<String> = (1..=columns.len())
        .map(|i| format!("${i}::text[]"))
        .collect();
    let names: Vec<String> = (0..columns.len()).map(|i| format!("k{i}")).collect();
    let encrypted = |c: &AttrInfo| attr_crypto::mode_for(c).is_some();
    let on: Vec<String> = columns
        .iter()
        .enumerate()
        .map(|(i, c)| {
            if encrypted(c) {
                return format!(
                    "t.{} = ANY(string_to_array(u.k{i}, E'\\n'))",
                    quote_ident(&attr_crypto::index_column(&c.logicalname))
                );
            }
            format!(
                "t.{} = u.k{i}{}",
                quote_ident(&c.logicalname),
                crate::entity_mutation::sql_cast(c)
            )
        })
        .collect();
    let sql = format!(
        "SELECT u.ord, t.id, t.row_version \
           FROM unnest({}) WITH ORDINALITY AS u({}, ord) \
           JOIN {} t ON t.is_active = TRUE AND {}",
        arrays.join(", "),
        names.join(", "),
        quote_ident(table),
        on.join(" AND ")
    );
    let mut query = sqlx::query_as::<_, (i64, Uuid, i64)>(&sql);
    let ring = &state.base.config.storage.attribute_encryption_key;
    for (i, c) in columns.iter().enumerate() {
        let column: Vec<String> = keys
            .iter()
            .map(|k| {
                if encrypted(c) {
                    attr_crypto::search_indexes(ring, table, &c.logicalname, &k[i])
                        .map(|indexes| indexes.join("\n"))
                } else {
                    Ok(k[i].clone())
                }
            })
            .collect::<Result<_, AppError>>()?;
        query = query.bind(column);
    }
    let rows = query
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let mut out: HashMap<usize, Vec<(Uuid, i64)>> = HashMap::new();
    for (ord, id, row_version) in rows {
        let index = usize::try_from(ord - 1).map_err(AppError::internal)?;
        out.entry(index).or_default().push((id, row_version));
    }
    Ok(out)
}

/// Runs the generic create's validator over a row's values and records its
/// failures as row errors: every failure, or with `required_only` (the
/// second pass, for a row that would create) only the missing required
/// fields.
fn check_body(
    attrs: &[AttrInfo],
    outcome: &mut RowOutcome,
    required_only: bool,
) -> Result<(), AppError> {
    let mut body = outcome.mapped.clone();
    body.remove("id");
    body.remove("row_version");
    match crate::entity_mutation::validate_body(attrs, &body, required_only) {
        Ok(()) => Ok(()),
        Err(AppError::FieldValidation(failures)) => {
            for f in failures {
                if !required_only || f.code == "required" {
                    outcome.errors.push(RowError::new(&f.field, &f.code));
                }
            }
            Ok(())
        }
        Err(other) => Err(other),
    }
}

/// One row's outcome, as written back to the stage.
struct RowOutcome {
    row_no: i32,
    mapped: Map<String, Value>,
    errors: Vec<RowError>,
    action: Option<Action>,
    record: Option<(Uuid, i64)>,
    duplicates: Vec<Uuid>,
    in_file_row: Option<i32>,
    /// The links left empty: no record holds their value.
    left_empty: Vec<String>,
}

impl RowOutcome {
    fn error_json(&self) -> Option<String> {
        if self.errors.is_empty()
            && self.duplicates.is_empty()
            && self.in_file_row.is_none()
            && self.left_empty.is_empty()
        {
            return None;
        }
        Some(
            serde_json::json!({
                "errors": self.errors,
                "duplicates": self.duplicates,
                "duplicate_of_row": self.in_file_row,
                "left_empty": self.left_empty,
            })
            .to_string(),
        )
    }
}

async fn write_back(
    state: &EngineState,
    job_id: Uuid,
    rows: &[RowOutcome],
) -> Result<(), AppError> {
    let row_nos: Vec<i32> = rows.iter().map(|r| r.row_no).collect();
    let mapped: Vec<String> = rows
        .iter()
        .map(|r| Value::Object(r.mapped.clone()).to_string())
        .collect();
    let status: Vec<&str> = rows
        .iter()
        .map(|r| {
            if r.errors.is_empty() {
                "valid"
            } else {
                "invalid"
            }
        })
        .collect();
    let action: Vec<Option<&str>> = rows
        .iter()
        .map(|r| r.action.filter(|_| r.errors.is_empty()).map(Action::as_str))
        .collect();
    let record_id: Vec<Option<Uuid>> = rows.iter().map(|r| r.record.map(|(id, _)| id)).collect();
    let record_rv: Vec<Option<i64>> = rows.iter().map(|r| r.record.map(|(_, rv)| rv)).collect();
    let error: Vec<Option<String>> = rows.iter().map(RowOutcome::error_json).collect();
    sqlx::query(
        "UPDATE import_stage s \
            SET mapped = u.mapped::jsonb, status = u.status, action = u.action, \
                record_id = u.record_id, record_row_version = u.record_rv, \
                error = u.error::jsonb \
           FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::uuid[], \
                       $7::int8[], $8::text[]) \
                AS u(row_no, mapped, status, action, record_id, record_rv, error) \
          WHERE s.job_id = $1 AND s.row_no = u.row_no",
    )
    .bind(job_id)
    .bind(&row_nos)
    .bind(&mapped)
    .bind(&status)
    .bind(&action)
    .bind(&record_id)
    .bind(&record_rv)
    .bind(&error)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// The counts the stage now holds.
async fn read_counts(state: &EngineState, job_id: Uuid) -> Result<ValidateCounts, AppError> {
    let row: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT COUNT(*) FILTER (WHERE status = 'valid' AND action = 'create'), \
                COUNT(*) FILTER (WHERE status = 'valid' AND action = 'update'), \
                COUNT(*) FILTER (WHERE status = 'valid' AND action = 'skip'), \
                COUNT(*) FILTER (WHERE status = 'invalid'), \
                COUNT(*) FILTER (WHERE error IS NOT NULL AND \
                    (jsonb_array_length(COALESCE(error->'duplicates', '[]'::jsonb)) > 0 \
                     OR error->'duplicate_of_row' <> 'null'::jsonb)) \
           FROM import_stage WHERE job_id = $1",
    )
    .bind(job_id)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(ValidateCounts {
        create: row.0,
        update: row.1,
        skip: row.2,
        invalid: row.3,
        duplicates: row.4,
    })
}

/// Validates job `job_id` (see the module doc). The job must be `staged` or
/// already `validated`; it ends `validated` with its counts.
pub async fn validate(state: &EngineState, job_id: Uuid) -> Result<ValidateCounts, AppError> {
    let job: JobRow = sqlx::query_as(
        "SELECT entity_logicalname, mapping, counts, match_mode, match_columns, status, created_by \
           FROM import_job WHERE id = $1",
    )
    .bind(job_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    if job.status != "staged" && job.status != "validated" {
        return Err(AppError::Conflict("only a staged import can be validated"));
    }
    let mapping: ImportMapping = serde_json::from_value(job.mapping.clone())
        .map_err(|e| AppError::Validation(format!("mapping: {e}")))?;
    let (entity_id, table, attrs, _) =
        crate::entity_crud::resolve_entity(state, &job.entity_logicalname).await?;
    mapping.check(&attrs)?;
    let attr_of = |name: &str| attrs.iter().find(|a| a.logicalname == name);

    let match_attrs = match_fields(&job.match_columns, &attrs)?;

    // Choice matchers for every choice field a row can reach.
    let choice_fields: Vec<DataMappingField> = attrs
        .iter()
        .filter(|a| a.field_type() == FieldType::Choice)
        .map(|a| DataMappingField {
            source: a.logicalname.clone(),
            target: a.logicalname.clone(),
            transform: None,
            lookup_resolution: "by_id".into(),
            lookup_match_field: None,
            code_map: None,
        })
        .collect();
    let choices = load_choice_matchers(&state.base.db, &table, &attrs, &choice_fields).await?;

    let mut targets = Vec::new();
    for attr in attrs.iter().filter(|a| a.field_type() == FieldType::Lookup) {
        targets.push(lookup_target(state, attr, mapping.lookups.get(&attr.logicalname)).await?);
    }

    let ctx: SecurityContext =
        attome_security::resolve_uncached(&state.base.db, job.created_by).await?;
    let mut lookup_cache: HashMap<(String, String), Resolved> = HashMap::new();
    let mut seen_keys: HashMap<String, i32> = HashMap::new();
    let key_columns: Vec<String> = if job.match_columns.is_empty() {
        vec!["id".to_owned()]
    } else {
        job.match_columns.clone()
    };

    let mut after = 0_i32;
    loop {
        let batch: Vec<(i32, Value)> = sqlx::query_as(
            "SELECT row_no, raw FROM import_stage \
              WHERE job_id = $1 AND row_no > $2 ORDER BY row_no LIMIT $3",
        )
        .bind(job_id)
        .bind(after)
        .bind(VALIDATE_BATCH)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        let Some((last, _)) = batch.last() else {
            break;
        };
        after = *last;

        // Map and convert.
        let mut outcomes: Vec<RowOutcome> = Vec::with_capacity(batch.len());
        for (row_no, raw) in batch {
            let raw = raw.as_object().cloned().unwrap_or_default();
            let cells = mapping.apply(&raw);
            let mut mapped = Map::new();
            let mut errors = Vec::new();
            for (name, cell) in &cells {
                // A mapped `id` names the record to update; a mapped
                // `row_version` (an exported file read back, A23-T14) is the
                // version that update expects.
                if RECORD_COLUMNS.contains(&name.as_str()) {
                    if let Some(id) = key_text(cell) {
                        mapped.insert(name.clone(), Value::String(id));
                    }
                    continue;
                }
                let Some(attr) = attr_of(name) else {
                    continue;
                };
                if attr.field_type() == FieldType::Lookup {
                    mapped.insert(name.clone(), cell.clone());
                    continue;
                }
                match convert_cell(attr, cell, &choices) {
                    Ok(Some(value)) => {
                        mapped.insert(name.clone(), value);
                    }
                    Ok(None) => {}
                    Err(e) => errors.push(e),
                }
            }
            outcomes.push(RowOutcome {
                row_no,
                mapped,
                errors,
                action: None,
                record: None,
                duplicates: Vec::new(),
                in_file_row: None,
                left_empty: Vec::new(),
            });
        }

        // Lookups: one query per lookup field for the whole batch.
        for target in &targets {
            let texts: Vec<String> = outcomes
                .iter()
                .filter_map(|o| o.mapped.get(&target.field).and_then(key_text))
                .collect();
            resolve_lookup_batch(state, target, texts, &mut lookup_cache).await?;
            for outcome in &mut outcomes {
                let Some(text) = outcome.mapped.get(&target.field).and_then(key_text) else {
                    outcome.mapped.remove(&target.field);
                    continue;
                };
                match lookup_cache.get(&(target.field.clone(), text)) {
                    Some(Resolved::Found(id)) => {
                        outcome
                            .mapped
                            .insert(target.field.clone(), Value::String(id.to_string()));
                    }
                    Some(Resolved::Ambiguous) => {
                        outcome.mapped.remove(&target.field);
                        outcome
                            .errors
                            .push(RowError::new(&target.field, "ambiguous_lookup"));
                    }
                    Some(Resolved::Missing) | None => {
                        outcome.mapped.remove(&target.field);
                        if mapping.ignore_missing_links && !target.required {
                            outcome.left_empty.push(target.field.clone());
                        } else {
                            outcome
                                .errors
                                .push(RowError::new(&target.field, "missing_lookup"));
                        }
                    }
                }
            }
        }

        // Match existing records.
        let mut keyed: Vec<(usize, Vec<String>)> = Vec::new();
        for (i, outcome) in outcomes.iter_mut().enumerate() {
            // The create validator's type checks first: a match compares
            // typed values, so a bad one never reaches the SQL.
            if outcome.errors.is_empty() {
                check_body(&attrs, outcome, false)?;
            }
            if !outcome.errors.is_empty() {
                continue;
            }
            if job.match_columns.is_empty()
                && let Some(id) = outcome.mapped.get("id").and_then(key_text)
                && Uuid::parse_str(&id).is_err()
            {
                outcome.errors.push(RowError::new("id", "invalid_id"));
                continue;
            }
            let values: Option<Vec<String>> = if job.match_columns.is_empty() {
                outcome
                    .mapped
                    .get("id")
                    .and_then(key_text)
                    .map(|id| vec![id])
            } else {
                job.match_columns
                    .iter()
                    .map(|c| outcome.mapped.get(c).and_then(key_text))
                    .collect()
            };
            if let Some(values) = values {
                keyed.push((i, values));
            }
        }
        let id_attr;
        let columns: &[AttrInfo] = if job.match_columns.is_empty() {
            id_attr = [plain_attr("id", FieldType::Lookup)];
            &id_attr
        } else {
            &match_attrs
        };
        let keys: Vec<Vec<String>> = keyed.iter().map(|(_, k)| k.clone()).collect();
        let matches = match_existing(state, &table, columns, &keys).await?;
        let mut matched_rows: HashMap<usize, Vec<(Uuid, i64)>> = HashMap::new();
        for (key_index, found) in matches {
            if let Some((row_index, _)) = keyed.get(key_index) {
                matched_rows.insert(*row_index, found);
            }
        }

        for (i, outcome) in outcomes.iter_mut().enumerate() {
            if !outcome.errors.is_empty() {
                continue;
            }
            let found = matched_rows.get(&i);
            if found.is_some_and(|f| f.len() > 1) {
                outcome
                    .errors
                    .push(RowError::new(&key_columns.join(","), "ambiguous_match"));
                continue;
            }
            outcome.record = found.and_then(|f| f.first().copied());
            // A23-T14: a file that carries the row version it was exported
            // at updates only a record still at that version.
            if let (Some((id, _)), Some(version)) = (
                outcome.record,
                outcome
                    .mapped
                    .get("row_version")
                    .and_then(key_text)
                    .and_then(|v| v.parse::<i64>().ok()),
            ) {
                outcome.record = Some((id, version));
            }
            let action = Action::for_mode(&job.match_mode, outcome.record.is_some());
            outcome.action = Some(action);

            // A created record needs every required field.
            if action == Action::Create {
                check_body(&attrs, outcome, true)?;
                if !outcome.errors.is_empty() {
                    continue;
                }
            }

            // The same key twice in the file.
            if let Some(key) = match_key(&key_columns, &outcome.mapped) {
                match seen_keys.get(&key) {
                    Some(first) => outcome.in_file_row = Some(*first),
                    None => {
                        seen_keys.insert(key, outcome.row_no);
                    }
                }
            }

            if action == Action::Create {
                let found = crate::duplicate_check::check(
                    state,
                    &ctx,
                    entity_id,
                    &table,
                    None,
                    &outcome.mapped,
                )
                .await?;
                outcome.duplicates = found.visible.iter().map(|m| m.record_id).collect();
            }
        }

        write_back(state, job_id, &outcomes).await?;
    }

    let counts = read_counts(state, job_id).await?;
    let file_columns: Vec<String> = job
        .counts
        .get("columns")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let mut merged = serde_json::to_value(counts).map_err(AppError::internal)?;
    merged["ignored_columns"] = serde_json::json!(ignored_columns(&mapping, &file_columns, &attrs));
    let checked = sqlx::query(
        "UPDATE import_job SET status = 'validated', \
                counts = counts || $2::jsonb, row_version = row_version + 1 \
          WHERE id = $1 AND status IN ('staged', 'validated')",
    )
    .bind(job_id)
    .bind(merged)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if checked.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "the import went on while it was checked",
        ));
    }
    Ok(counts)
}

/// The file's columns whose values go nowhere: with no column rules, those
/// that name no field of the entity; with rules, those no rule reads and
/// none skips. A dry run lists them, so a misnamed column (`telephone1` for
/// `phone`) is seen before the import, not found missing after it (found
/// installing v0.1.0). Pure.
fn ignored_columns(
    mapping: &ImportMapping,
    file_columns: &[String],
    attrs: &[AttrInfo],
) -> Vec<String> {
    file_columns
        .iter()
        .filter(|c| {
            if mapping.columns.is_empty() {
                !RECORD_COLUMNS.contains(&c.as_str())
                    && !attrs.iter().any(|a| a.logicalname == c.as_str())
            } else {
                !mapping
                    .columns
                    .iter()
                    .any(|rule| rule.source.as_deref() == Some(c.as_str()))
            }
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn field(logicalname: &str) -> AttrInfo {
        AttrInfo {
            logicalname: logicalname.to_owned(),
            field_type_int: 0,
            is_required: false,
            max_length: None,
            is_sensitive: false,
            is_write_restricted: false,
            is_sortable: true,
            is_filterable: true,
            lookup_entity_ref: None,
            on_target_delete: Default::default(),
            data_classification: Default::default(),
            sensitivity: Default::default(),
            sensitivity_confirmed: false,
            options: None,
        }
    }

    // regression: an exported file brought back through column rules lost its
    // record ids, so every row became a new record.
    #[test]
    fn a_rule_may_name_the_record_a_row_updates() {
        let rule = |target: &str| ImportMapping {
            columns: vec![ColumnMap {
                source: Some("Record".into()),
                target: Some(target.into()),
                ..ColumnMap::default()
            }],
            ..ImportMapping::default()
        };
        let attrs = [field("name")];
        for target in ["id", "row_version", "name"] {
            assert!(rule(target).check(&attrs).is_ok(), "{target}");
        }
        assert!(rule("nickname").check(&attrs).is_err());
        // Never one record for every row.
        let constant = ImportMapping {
            columns: vec![ColumnMap {
                target: Some("id".into()),
                constant: Some(json!("x")),
                ..ColumnMap::default()
            }],
            ..ImportMapping::default()
        };
        assert!(constant.check(&attrs).is_err());
    }

    // regression: of two columns into one field an empty second one wiped
    // what the first had filled.
    #[test]
    fn an_empty_column_never_wipes_what_another_filled() {
        let both: ImportMapping = serde_json::from_value(json!({"columns": [
            {"source": "Phone", "target": "phone"},
            {"source": "Mobile", "target": "phone"},
        ]}))
        .unwrap();
        let of = |phone: Value, mobile: Value| {
            let raw = json!({ "Phone": phone, "Mobile": mobile });
            both.apply(raw.as_object().unwrap())["phone"].clone()
        };
        assert_eq!(of(json!("11"), json!(" ")), "11");
        assert_eq!(of(json!("11"), Value::Null), "11");
        assert_eq!(of(json!("11"), json!("22")), "22");
        assert_eq!(of(json!(""), json!("22")), "22");
        // A field nothing fills is still named, so an update can empty it.
        assert_eq!(of(json!(""), json!("")), "");
    }

    #[test]
    fn a_field_knows_the_column_that_fills_it() {
        let plain = ImportMapping::default();
        assert_eq!(plain.source_of("name"), Some("name"));
        let ruled: ImportMapping = serde_json::from_value(json!({"columns": [
            {"source": "Old", "target": "name", "skip": true},
            {"source": "Company", "target": "name"},
            {"source": "city"},
            {"source": "Person", "split": {"separator": " ", "targets": ["first", "last"]}},
            {"target": "country", "constant": "SA"},
        ]}))
        .unwrap();
        let of = |field: &str| ruled.source_of(field).map(str::to_owned);
        assert_eq!(of("name").as_deref(), Some("Company"));
        assert_eq!(of("city").as_deref(), Some("city"));
        assert_eq!(of("last").as_deref(), Some("Person"));
        // A constant comes from no column, and nothing fills the phone.
        assert_eq!((of("country"), of("phone")), (None, None));
    }

    #[test]
    fn a_dry_run_names_the_columns_that_go_nowhere() {
        let attrs = [field("name"), field("phone")];
        let file: Vec<String> = ["id", "name", "telephone1", "notes"]
            .map(str::to_owned)
            .to_vec();
        assert_eq!(
            ignored_columns(&ImportMapping::default(), &file, &attrs),
            ["telephone1", "notes"]
        );
        let mapping: ImportMapping = serde_json::from_value(json!({"columns": [
            {"source": "name"},
            {"source": "telephone1", "target": "phone"},
            {"source": "notes", "skip": true},
        ]}))
        .unwrap();
        assert_eq!(ignored_columns(&mapping, &file, &attrs), ["id"]);
    }

    #[test]
    fn an_unmapped_lookup_matches_its_primary_name_then_name_then_code_then_id() {
        assert_eq!(
            implicit_match_field(Some("title_en"), ["code", "name", "title_en"].into_iter()),
            Some("title_en")
        );
        assert_eq!(
            implicit_match_field(Some("missing"), ["code", "name"].into_iter()),
            Some("name"),
            "a primary name the entity lacks is skipped"
        );
        assert_eq!(
            implicit_match_field(None, ["code", "name"].into_iter()),
            Some("name")
        );
        assert_eq!(
            implicit_match_field(None, ["code", "title_en"].into_iter()),
            Some("code")
        );
        assert_eq!(implicit_match_field(None, ["title_en"].into_iter()), None);
    }

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn mapping_renames_skips_splits_and_sets_constants() {
        let mapping: ImportMapping = serde_json::from_value(json!({"columns": [
            {"source": "Company", "target": "name"},
            {"source": "Notes", "skip": true},
            {"source": "Contact", "split": {"separator": " ", "targets": ["first", "last"]}},
            {"constant": "web", "target": "source"},
        ]}))
        .unwrap();
        let out = mapping.apply(&obj(json!({
            "Company": "Acme", "Notes": "x", "Contact": "Sara Al Harbi"
        })));
        assert_eq!(
            Value::Object(out),
            json!({"name": "Acme", "first": "Sara", "last": "Al Harbi", "source": "web"})
        );
        let identity = ImportMapping::default().apply(&obj(json!({"name": "a"})));
        assert_eq!(Value::Object(identity), json!({"name": "a"}));
    }

    #[test]
    fn the_action_follows_the_match_mode() {
        assert_eq!(Action::for_mode("create", false), Action::Create);
        assert_eq!(Action::for_mode("create", true), Action::Skip);
        assert_eq!(Action::for_mode("update", true), Action::Update);
        assert_eq!(Action::for_mode("update", false), Action::Skip);
        assert_eq!(Action::for_mode("upsert", true), Action::Update);
        assert_eq!(Action::for_mode("upsert", false), Action::Create);
    }

    #[test]
    fn cells_become_typed_values() {
        let choices = ChoiceMatchers::new();
        let number = plain_attr("level", FieldType::Number);
        assert_eq!(
            convert_cell(&number, &json!("١٢"), &choices).unwrap(),
            Some(json!(12.0))
        );
        assert_eq!(
            convert_cell(&number, &json!("twelve"), &choices)
                .unwrap_err()
                .code,
            "invalid_number"
        );
        let flag = plain_attr("active", FieldType::Bool);
        assert_eq!(
            convert_cell(&flag, &json!("نعم"), &choices).unwrap(),
            Some(json!(true))
        );
        assert_eq!(convert_cell(&flag, &json!(" "), &choices).unwrap(), None);
        assert_eq!(
            match_key(&["a".into(), "b".into()], &obj(json!({"a": "x", "b": 2}))),
            Some("x\u{1f}2".into())
        );
        assert_eq!(match_key(&["a".into()], &obj(json!({"a": ""}))), None);
    }
}
