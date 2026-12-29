//! The columns of a file being imported, as the person who matches them to
//! fields sees them: a few values of each, and the field it seems to fill.
//!
//! A heading means what it meant in the last import of this record type that
//! had it. Else it means the field that goes by that name: its API name, the
//! name its definition carries, or what it is called here in any language;
//! case, spaces, punctuation and Arabic spelling variants do not matter. A
//! column of record ids, as an export writes it, names the records to update.
//! No field is proposed twice.

use std::collections::{HashMap, HashSet};

use attome_core::common_labels::common_label;
use attome_core::match_normalize::normalize_ar;
use attome_core::{AttrInfo, EngineState, FieldType};
use attome_server::authz::{Authorized, SelfService};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json,
    extract::{Path, State},
};
use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::import_error_file::{NOTE_COLUMNS, ROW_COLUMN};
use crate::import_routes::{
    admitted, attribute_is_sensitive, column_samples, recent_mappings, visible_job,
};

/// How many values of a column are shown.
const SAMPLES: usize = 3;
/// How many earlier imports a heading is looked up in.
const EARLIER: i64 = 20;

/// The columns an export starts with: the record, and its version then.
const RECORD_ID: &str = "id";
const RECORD_VERSION: &str = "row_version";

/// One column of the file.
#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
pub struct ImportColumn {
    /// Its heading, which a mapping names as `source`. A column without one
    /// is `column_<n>`; a repeated heading gets its column's number.
    pub name: String,
    /// A few of its values.
    pub samples: Vec<String>,
    /// The column names a sensitive field, so its values are not shown.
    pub masked: bool,
    /// What it seems to fill: a field's logical name, or `id` or
    /// `row_version` for the record a row updates and its version.
    pub suggested: Option<String>,
}

/// The columns of an import's file, in the file's order.
#[derive(Debug, Serialize, ToSchema)]
pub struct ImportColumns {
    pub job_id: Uuid,
    pub columns: Vec<ImportColumn>,
}

/// What a heading is compared by: its letters and digits alone. Pure.
fn heading_key(text: &str) -> String {
    normalize_ar(text)
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// The fields of a record type, by every name they go by.
#[derive(Debug, Default)]
pub struct FieldHeadings {
    by_key: HashMap<String, String>,
}

impl FieldHeadings {
    /// `fields` in the type's order, each with its other names. An API name
    /// comes before any other name, and a name two fields share is the first
    /// one's. Pages call a yes/no field by what it says, so "Is Orderable" is
    /// also found as "Orderable". Pure.
    pub fn new(fields: &[(String, Vec<String>)]) -> Self {
        let api = fields.iter().map(|(field, _)| (field.as_str(), field));
        let names = fields
            .iter()
            .flat_map(|(field, names)| names.iter().map(move |name| (name.as_str(), field)));
        let said = names
            .clone()
            .filter_map(|(name, field)| Some((name.strip_prefix("Is ")?, field)));
        let mut by_key = HashMap::new();
        for (name, field) in api.chain(names).chain(said) {
            let key = heading_key(name);
            if !key.is_empty() {
                by_key.entry(key).or_insert_with(|| field.clone());
            }
        }
        Self { by_key }
    }

    /// The names the fields of `entity` go by here: as defined, and as called
    /// in each language.
    pub async fn of(state: &EngineState, entity: &str) -> Result<Self, AppError> {
        let (entity_id, known) = {
            let registry = state.entities.load();
            let meta = registry.get(entity).ok_or(AppError::NotFound)?;
            (meta.entity_id, registry.schema(meta.entity_id).cloned())
        };
        let facts = match known {
            Some(facts) => facts,
            None => attome_core::fetch_schema_facts(&state.base.db, Some(&[entity_id]))
                .await?
                .remove(&entity_id)
                .ok_or(AppError::NotFound)?,
        };
        let labels = state.labels.load();
        let fields: Vec<(String, Vec<String>)> = facts
            .fields
            .into_iter()
            .filter_map(|field| {
                let name = field.logicalname?;
                let mut names: Vec<String> = labels
                    .rows_for("attribute", &format!("{entity}.{name}"))
                    .iter()
                    .map(|row| row.display_name.clone())
                    .collect();
                if let Some(given) = field.display_name {
                    names.extend(common_label(&given, Some("ar")));
                    names.push(given);
                }
                Some((name, names))
            })
            .collect();
        Ok(Self::new(&fields))
    }

    /// The field `heading` names. Pure.
    pub fn field(&self, heading: &str) -> Option<&str> {
        self.by_key.get(&heading_key(heading)).map(String::as_str)
    }

    /// Whether `heading` names a field whose values are sensitive. Pure.
    pub fn names_sensitive(&self, heading: &str, attrs: &[AttrInfo]) -> bool {
        self.field(heading).is_some_and(|field| {
            attrs
                .iter()
                .any(|a| a.logicalname == field && attribute_is_sensitive(a))
        })
    }
}

/// Whether a column's values are record ids. Pure.
fn are_record_ids(samples: &[String]) -> bool {
    !samples.is_empty() && samples.iter().all(|s| Uuid::parse_str(s).is_ok())
}

/// Whether a cell can fill the field. Pure.
fn takes_cells(attr: &AttrInfo) -> bool {
    !attr.is_computed() && !matches!(attr.field_type(), FieldType::File | FieldType::Image)
}

/// What each heading meant in the newest of `mappings` (newest first) that
/// names it: a field, or `None` when it was left out. Pure.
fn earlier_choices(mappings: &[Value]) -> HashMap<&str, Option<&str>> {
    let mut choices = HashMap::new();
    let rules = mappings
        .iter()
        .filter_map(|m| m.get("columns").and_then(Value::as_array))
        .flatten();
    for rule in rules {
        let Some(source) = rule.get("source").and_then(Value::as_str) else {
            continue;
        };
        // A column cut into several fields is not one field's.
        if rule.get("split").is_some_and(|s| !s.is_null()) {
            continue;
        }
        let skipped = rule.get("skip").and_then(Value::as_bool).unwrap_or(false);
        let target = rule.get("target").and_then(Value::as_str);
        choices
            .entry(source)
            .or_insert(target.or(Some(source)).filter(|_| !skipped));
    }
    choices
}

/// The columns without those an error file (`import_error_file`) adds to the
/// file's own. Pure.
fn own_columns(mut columns: Vec<(String, Vec<String>)>) -> Vec<(String, Vec<String>)> {
    if columns.iter().any(|(name, _)| name == ROW_COLUMN) {
        columns.retain(|(name, _)| name != ROW_COLUMN && !NOTE_COLUMNS.contains(&name.as_str()));
    }
    columns
}

/// The columns with the field each seems to fill. Pure.
fn propose(
    columns: Vec<(String, Vec<String>)>,
    mappings: &[Value],
    headings: &FieldHeadings,
    attrs: &[AttrInfo],
) -> Vec<ImportColumn> {
    let earlier = earlier_choices(mappings);
    let from_export = columns
        .iter()
        .any(|(name, samples)| name == RECORD_ID && are_record_ids(samples));
    let mut taken: HashSet<String> = HashSet::new();
    let mut take = |field: &str, samples: &[String]| {
        let fits = match field {
            RECORD_ID => are_record_ids(samples),
            RECORD_VERSION => from_export,
            _ => attrs
                .iter()
                .any(|a| a.logicalname == field && takes_cells(a)),
        };
        (fits && taken.insert(field.to_owned())).then(|| field.to_owned())
    };
    // What somebody decided before comes first, for every column.
    let mut suggested: Vec<Option<String>> = columns
        .iter()
        .map(|(name, samples)| {
            let field = earlier.get(name.as_str()).copied().flatten()?;
            take(field, samples)
        })
        .collect();
    for (field, (name, samples)) in suggested.iter_mut().zip(&columns) {
        let left_out = matches!(earlier.get(name.as_str()), Some(None));
        if field.is_none() && !left_out {
            *field = match name.as_str() {
                RECORD_ID | RECORD_VERSION => take(name, samples),
                _ => headings.field(name).and_then(|f| take(f, samples)),
            };
        }
    }
    columns
        .into_iter()
        .zip(suggested)
        .map(|((name, samples), suggested)| {
            let masked = headings.names_sensitive(&name, attrs)
                || attrs.iter().any(|a| {
                    suggested.as_deref() == Some(a.logicalname.as_str())
                        && attribute_is_sensitive(a)
                });
            ImportColumn {
                samples: if masked { Vec::new() } else { samples },
                name,
                masked,
                suggested,
            }
        })
        .collect()
}

/// The columns of import `job_id` into `entity`, matched to its fields
/// `attrs`: up to `per_column` values of each, none of a sensitive one.
pub async fn columns_of(
    state: &EngineState,
    job_id: Uuid,
    entity: &str,
    attrs: &[AttrInfo],
    per_column: usize,
) -> Result<Vec<ImportColumn>, AppError> {
    let columns = own_columns(column_samples(state, job_id, per_column).await?);
    let mappings = recent_mappings(state, entity, EARLIER).await?;
    let headings = FieldHeadings::of(state, entity).await?;
    Ok(propose(columns, &mappings, &headings, attrs))
}

/// The columns of an import's file
///
/// Each column with a few of its values and the field it seems to fill, for
/// matching them (`PATCH .../imports/{id}`) before the rows are checked. A
/// column that names a sensitive field shows no values.
#[utoipa::path(
    get,
    path = "/api/v1/{entity}/imports/{id}/columns",
    tag = "import",
    operation_id = "import_columns",
    params(
        ("entity" = String, Path, description = "The entity"),
        ("id" = Uuid, Path, description = "The import job"),
    ),
    responses(
        (status = 200, description = "The columns; none before the file is read", body = ImportColumns),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not import this entity's records", body = ErrorResponse),
        (status = 404, description = "No such import the caller may see", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn import_columns(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path((entity, id)): Path<(String, Uuid)>,
) -> Result<Json<ImportColumns>, AppError> {
    let (entity, attrs) = admitted(&state, &ctx, &entity).await?;
    visible_job(&state, &ctx, &entity, id).await?;
    let columns = columns_of(&state, id, &entity, &attrs, SAMPLES).await?;
    Ok(Json(ImportColumns {
        job_id: id,
        columns,
    }))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn attr(logicalname: &str, field_type: FieldType) -> AttrInfo {
        AttrInfo {
            logicalname: logicalname.to_owned(),
            field_type_int: field_type.to_int(),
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

    fn headings() -> FieldHeadings {
        FieldHeadings::new(&[
            (
                "name".into(),
                vec!["Company name".into(), "اسم الشركة".into()],
            ),
            ("phone".into(), vec!["Main phone".into()]),
            ("mobile".into(), vec!["Phone".into(), "Main phone".into()]),
            ("logo".into(), vec!["Logo".into()]),
            ("is_partner".into(), vec!["Is Partner".into()]),
        ])
    }

    fn attrs() -> Vec<AttrInfo> {
        vec![
            attr("name", FieldType::Text),
            attr("phone", FieldType::Text),
            attr("mobile", FieldType::Text),
            attr("logo", FieldType::Image),
        ]
    }

    fn column(name: &str, samples: &[&str]) -> (String, Vec<String>) {
        (
            name.to_owned(),
            samples.iter().map(|s| (*s).to_owned()).collect(),
        )
    }

    fn matched(columns: Vec<(String, Vec<String>)>, mappings: &[Value]) -> Vec<Option<String>> {
        propose(columns, mappings, &headings(), &attrs())
            .into_iter()
            .map(|c| c.suggested)
            .collect()
    }

    fn some(field: &str) -> Option<String> {
        Some(field.to_owned())
    }

    #[test]
    fn a_heading_names_a_field_in_any_language_and_spelling() {
        let found = matched(
            vec![
                column("إسم الشركه", &["نجد"]),
                column("MAIN-PHONE", &["050"]),
                column("Logo", &["x.png"]),
                column("Remarks", &["hello"]),
            ],
            &[],
        );
        // A picture cannot come from a cell, and nothing is called remarks.
        assert_eq!(found, [some("name"), some("phone"), None, None]);
        // The API name wins over another field's label.
        assert_eq!(headings().field("Phone"), Some("phone"));
        // A page calls a yes/no field by what it says.
        assert_eq!(headings().field("Partner"), Some("is_partner"));
        assert_eq!(headings().field("Is partner"), Some("is_partner"));
    }

    #[test]
    fn what_a_heading_meant_last_time_wins_and_no_field_is_taken_twice() {
        let newest = json!({"columns": [
            {"source": "Company name", "skip": true},
            {"source": "Contact no", "target": "phone"},
        ]});
        let older = json!({"columns": [
            {"source": "Company name", "target": "name"},
            {"source": "Tel", "target": "mobile"},
            {"source": "Both", "split": {"separator": " ", "targets": ["name", "phone"]}},
        ]});
        let found = matched(
            vec![
                column("Company name", &["Najd"]),
                column("Main phone", &["011"]),
                column("Contact no", &["050"]),
                column("Tel", &["055"]),
                column("Both", &["a b"]),
            ],
            &[newest, older],
        );
        assert_eq!(found, [None, None, some("phone"), some("mobile"), None]);
        // A field that has gone since is no longer what the heading means.
        let gone = json!({"columns": [{"source": "Main phone", "target": "fax"}]});
        assert_eq!(
            matched(vec![column("Main phone", &["011"])], &[gone]),
            [some("phone")]
        );
    }

    #[test]
    fn only_an_export_names_its_records() {
        let id = Uuid::nil().to_string();
        let export = vec![column("id", &[&id]), column("row_version", &["3"])];
        assert_eq!(matched(export, &[]), [some("id"), some("row_version")]);
        // Another system's numbers are not record ids.
        let foreign = vec![column("id", &["1042"]), column("row_version", &["3"])];
        assert_eq!(matched(foreign, &[]), [None, None]);
    }

    #[test]
    fn a_corrected_file_has_its_own_columns_only() {
        let names = |columns: Vec<(String, Vec<String>)>| {
            own_columns(columns)
                .into_iter()
                .map(|(name, _)| name)
                .collect::<Vec<_>>()
        };
        let plain = vec![column("Tel", &[]), column("error", &[])];
        assert_eq!(names(plain.clone()), ["Tel", "error"]);
        let mut corrected = vec![column(ROW_COLUMN, &["7"])];
        corrected.extend(plain);
        corrected.push(column("fix", &[]));
        assert_eq!(names(corrected), ["Tel"]);
    }

    #[test]
    fn a_sensitive_column_shows_no_values() {
        let mut attrs = attrs();
        attrs[2].is_sensitive = true;
        let mappings = [json!({"columns": [{"source": "Tel", "target": "mobile"}]})];
        let found = propose(
            vec![column("Tel", &["055"]), column("Main phone", &["011"])],
            &mappings,
            &headings(),
            &attrs,
        );
        assert_eq!(
            found
                .iter()
                .map(|c| (c.masked, c.samples.len()))
                .collect::<Vec<_>>(),
            [(true, 0), (false, 1)]
        );
        // Whatever the mapping says, the heading itself names it.
        assert!(headings().names_sensitive("mobile", &attrs));
        assert!(!headings().names_sensitive("Main phone", &attrs));
    }
}
