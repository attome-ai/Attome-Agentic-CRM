//! Finding what a deployment holds about one person: the records behind a
//! personal data request.
//!
//! A person is known by a reference: an email address, a phone number, an
//! identity number or a name. [`Reference`] knows the ways a field may hold it
//! (letter case aside, a phone number with and without its country code, an
//! encrypted field through its blind index). [`find_places`] looks for it in
//! every field that may hold one, so nobody has to know the record types by
//! heart; what it finds is a proposal an administrator confirms or adds to.
//! [`scoped_records`] resolves the confirmed scopes to records, one way for a
//! copy, an erasure and a restriction.

use std::fmt::Write as _;

use attome_config::KeyRing;
use attome_core::match_normalize::{calling_code, phone_key};
use attome_core::{AttrInfo, DataClassification, EngineState, FieldType, Sensitivity, quote_ident};
use attome_records::attr_crypto;
use attome_types::AppError;
use serde::Serialize;
use sqlx::{Postgres, QueryBuilder};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::dsr_admin::DsrScope;

/// How many of the records found in one place are named.
const NAMED_RECORDS: usize = 5;

/// Which rows of a record type a request looks at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Rows {
    /// The records in use.
    Live,
    /// Those in the recycle bin too: an erasure leaves nothing behind there.
    WithBin,
}

impl Rows {
    /// What a request of this kind looks at.
    pub(crate) fn of(request_type: &str) -> Self {
        if request_type == "erasure" {
            Self::WithBin
        } else {
            Self::Live
        }
    }

    /// The condition this puts on a row of `alias`; an append-only table has
    /// no recycle bin, so no `is_active` either
    /// (`provision/table.rs::ensure_is_active`).
    fn condition(self, alias: &str, is_append_only: bool) -> String {
        if is_append_only || self == Self::WithBin {
            String::new()
        } else {
            format!(" AND {alias}.is_active = true")
        }
    }
}

/// A field that holds the person's reference, and the records it holds it in.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct SubjectPlace {
    entity_logicalname: String,
    match_attribute: String,
    records: i64,
    /// How many of them a legal hold keeps.
    held: i64,
    /// The newest few, to see whether this is the right person.
    record_ids: Vec<Uuid>,
}

/// What a person is known by, in the ways a field may hold it.
pub(crate) struct Reference {
    spellings: Vec<String>,
}

impl std::fmt::Debug for Reference {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Reference").finish_non_exhaustive()
    }
}

impl Reference {
    pub(crate) fn new(state: &EngineState, given: &str) -> Self {
        let country = attome_core::setting_registry()
            .get("core.country")
            .and_then(|setting| {
                let (value, ..) = state.settings.load().resolve(setting, None, None);
                value.as_str().map(str::to_owned)
            })
            .unwrap_or_default();
        Self {
            spellings: spellings(given, &country),
        }
    }

    /// Every way it may be written, in lower case.
    pub(crate) fn spellings(&self) -> &[String] {
        &self.spellings
    }

    /// Whether both are what one person is known by, written in two ways.
    pub(crate) fn names_the_same(&self, other: &Self) -> bool {
        self.spellings
            .iter()
            .any(|one| other.spellings.contains(one))
    }

    /// How a field is compared with it: the expression on `alias`'s row and
    /// the values that match. `None` for a field whose encryption hides equal
    /// values, in which nothing can be found.
    fn comparison(
        &self,
        ring: &KeyRing,
        alias: &str,
        entity: &str,
        attr: &AttrInfo,
    ) -> Result<Option<(String, Vec<String>)>, AppError> {
        let column = attr.logicalname.as_str();
        match attr_crypto::mode_for(attr) {
            None => Ok(Some((
                format!("lower({alias}.{}::text)", quote_ident(column)),
                self.spellings.clone(),
            ))),
            Some(mode) if mode.equality_search() => {
                let mut hashes = Vec::with_capacity(self.spellings.len());
                for spelling in &self.spellings {
                    hashes.extend(attr_crypto::search_indexes(ring, entity, column, spelling)?);
                }
                let index = attr_crypto::index_column(column);
                Ok(Some((format!("{alias}.{}", quote_ident(&index)), hashes)))
            }
            Some(_) => Ok(None),
        }
    }
}

/// The ways `given` may be written, in lower case: as it is, and a phone
/// number in its international form (`+966…`, `00966…`, `966…`) and in the
/// local one of `country`. Pure.
fn spellings(given: &str, country: &str) -> Vec<String> {
    let given = given.trim();
    let mut out = vec![given.to_lowercase()];
    let number = given
        .chars()
        .all(|c| c.is_numeric() || c.is_whitespace() || "+-.()".contains(c));
    if number && let Some(international) = phone_key(given, country) {
        let digits = international.trim_start_matches('+').to_owned();
        if let Some(local) = calling_code(country).and_then(|code| digits.strip_prefix(code)) {
            out.push(format!("0{local}"));
        }
        out.extend([format!("00{digits}"), digits, international]);
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// Whether a field may hold what a person is known by: text that is marked as
/// personal, or named after an address or a number. Pure.
fn may_identify(attr: &AttrInfo) -> bool {
    const NAMED: [&str; 6] = [
        "email",
        "phone",
        "mobile",
        "national_id",
        "iqama",
        "passport",
    ];
    attr.field_type() == FieldType::Text
        && (attr.sensitivity == Sensitivity::Personal
            || attr.data_classification == DataClassification::Personal
            || NAMED.iter().any(|word| attr.logicalname.contains(word)))
}

/// Counts the records of each `(entity, expression)` whose expression is one
/// of the values in `$1`; `$2` is the entities in the same order. A blind
/// index is bound to its column, so one list of values serves every place.
/// Every name comes from the live metadata and is quoted. Pure.
fn places_sql(places: &[(String, String)], rows: Rows) -> String {
    let mut sql = String::new();
    for (index, (entity, expression)) in places.iter().enumerate() {
        if index > 0 {
            sql.push_str(" UNION ALL ");
        }
        // Writing to a string cannot fail.
        let _ = write!(
            sql,
            "SELECT {at}::int8, count(*), \
                    count(*) FILTER (WHERE EXISTS ( \
                        SELECT 1 FROM legal_hold h \
                         WHERE h.released_at IS NULL AND h.is_deleted = false \
                           AND h.entity_logicalname = ($2::text[])[{at}] \
                           AND (h.record_id IS NULL OR h.record_id = t.id))), \
                    (array_agg(t.id ORDER BY t.id DESC))[1:{NAMED_RECORDS}] \
               FROM {table} t WHERE {expression} = ANY($1::text[]){live} HAVING count(*) > 0",
            at = index + 1,
            table = quote_ident(entity),
            live = rows.condition("t", false),
        );
    }
    sql
}

/// Every field that holds the reference, the record types in the order of
/// their names.
pub(crate) async fn find_places(
    state: &EngineState,
    reference: &Reference,
    rows: Rows,
) -> Result<Vec<SubjectPlace>, AppError> {
    let ring = &state.base.config.storage.attribute_encryption_key;
    // Entity, field, expression; and what any of them may equal.
    let mut candidates: Vec<(String, String, String)> = Vec::new();
    let mut values: Vec<String> = Vec::new();
    {
        let registry = state.entities.load();
        for meta in registry.iter().filter(|meta| !meta.is_append_only) {
            for attr in meta.attrs.iter().filter(|attr| may_identify(attr)) {
                let entity = meta.logicalname.as_str();
                if let Some((expression, found)) = reference.comparison(ring, "t", entity, attr)? {
                    candidates.push((entity.to_owned(), attr.logicalname.clone(), expression));
                    values.extend(found);
                }
            }
        }
    }
    values.sort_unstable();
    values.dedup();
    candidates.sort_unstable();
    // A field without a column of its own (a derived one, a type kept in
    // another system) is left out.
    let stored: std::collections::HashSet<(String, String)> = sqlx::query_as(
        "SELECT c.table_name::text, c.column_name::text FROM information_schema.columns c \
           JOIN information_schema.columns a ON a.table_schema = c.table_schema \
                AND a.table_name = c.table_name AND a.column_name = 'is_active' \
          WHERE c.table_schema = current_schema() AND c.table_name = ANY($1)",
    )
    .bind(
        candidates
            .iter()
            .map(|(entity, ..)| entity.as_str())
            .collect::<Vec<_>>(),
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .into_iter()
    .collect();
    candidates.retain(|(entity, field, _)| stored.contains(&(entity.clone(), field.clone())));
    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let places: Vec<(String, String)> = candidates
        .iter()
        .map(|(entity, _, expression)| (entity.clone(), expression.clone()))
        .collect();
    let entities: Vec<&str> = places.iter().map(|(entity, _)| entity.as_str()).collect();
    let mut found: Vec<(i64, i64, i64, Vec<Uuid>)> = sqlx::query_as(&places_sql(&places, rows))
        .bind(&values)
        .bind(&entities)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    found.sort_unstable_by_key(|(at, ..)| *at);
    Ok(found
        .into_iter()
        .filter_map(|(at, records, held, record_ids)| {
            let (entity, field, _) = candidates.get(usize::try_from(at).ok()?.checked_sub(1)?)?;
            Some(SubjectPlace {
                entity_logicalname: entity.clone(),
                match_attribute: field.clone(),
                records,
                held,
                record_ids,
            })
        })
        .collect())
}

/// Refuses an erasure of records that never change once they are saved: a
/// message, a posted entry, the audit log. What else is kept counts on them
/// staying as they are, and [`find_places`] does not propose them either.
pub(crate) fn refuse_unchanging(state: &EngineState, scopes: &[DsrScope]) -> Result<(), AppError> {
    let registry = state.entities.load();
    let unchanging = scopes.iter().any(|scope| {
        registry
            .get(scope.entity())
            .is_some_and(|meta| meta.is_append_only)
    });
    if unchanging {
        return Err(AppError::in_words(
            "Records of this type never change once they are saved, such as messages and the \
             audit log, so a request cannot erase them. Leave them out.",
            "سجلات هذا النوع لا تتغير بعد حفظها، مثل الرسائل وسجل التدقيق، فلا يمكن محوها بطلب. \
             استبعدها.",
        ));
    }
    Ok(())
}

/// A scope that cannot be looked into, in the reader's words.
fn not_searchable() -> AppError {
    AppError::in_words(
        "This field cannot be searched. Choose another field that names the person.",
        "لا يمكن البحث في هذا الحقل. اختر حقلًا آخر يدل على الشخص.",
    )
}

/// How the field a scope names is compared with the reference: the expression
/// on a row `t`, the values that match, and the rows that are looked at. The
/// scope is checked against the live metadata first, and that the field has a
/// column of its own (a derived one has none, nor has a record type that is
/// kept in another system).
async fn scope_test(
    state: &EngineState,
    scope: &DsrScope,
    reference: &Reference,
    rows: Rows,
) -> Result<(String, Vec<String>, Rows), AppError> {
    let test = metadata_test(state, scope, reference, rows)?;
    let stored: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns \
          WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2)",
    )
    .bind(scope.entity())
    .bind(scope.match_attribute())
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if stored {
        Ok(test)
    } else {
        Err(not_searchable())
    }
}

/// [`scope_test`] as far as the live metadata tells.
fn metadata_test(
    state: &EngineState,
    scope: &DsrScope,
    reference: &Reference,
    rows: Rows,
) -> Result<(String, Vec<String>, Rows), AppError> {
    let (entity, field) = (scope.entity(), scope.match_attribute());
    let registry = state.entities.load();
    let meta = registry
        .get(entity)
        .ok_or_else(|| AppError::Validation(format!("unknown entity: {entity}")))?;
    let attr = meta
        .attrs
        .iter()
        .find(|a| a.logicalname == field)
        .ok_or_else(|| {
            AppError::Validation(format!("{field} is not a registered attribute of {entity}"))
        })?;
    let ring = &state.base.config.storage.attribute_encryption_key;
    let (expression, values) = reference
        .comparison(ring, "t", entity, attr)?
        .ok_or_else(not_searchable)?;
    // Nothing is ever taken off an append-only list, so it has no bin.
    let rows = if meta.is_append_only {
        Rows::WithBin
    } else {
        rows
    };
    Ok((expression, values, rows))
}

/// One scope as a place: how many records it covers, how many of them a legal
/// hold keeps, and the newest few.
pub(crate) async fn place_of(
    state: &EngineState,
    scope: &DsrScope,
    reference: &Reference,
    rows: Rows,
) -> Result<SubjectPlace, AppError> {
    let (expression, values, rows) = scope_test(state, scope, reference, rows).await?;
    let entity = scope.entity();
    let found: Option<(i64, i64, i64, Vec<Uuid>)> =
        sqlx::query_as(&places_sql(&[(entity.to_owned(), expression)], rows))
            .bind(&values)
            .bind(vec![entity])
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    let (_, records, held, record_ids) = found.unwrap_or_default();
    Ok(SubjectPlace {
        entity_logicalname: entity.to_owned(),
        match_attribute: scope.match_attribute().to_owned(),
        records,
        held,
        record_ids,
    })
}

/// The records of one scope.
async fn scope_records(
    state: &EngineState,
    scope: &DsrScope,
    reference: &Reference,
    rows: Rows,
) -> Result<Vec<Uuid>, AppError> {
    let (expression, values, rows) = scope_test(state, scope, reference, rows).await?;
    let mut query: QueryBuilder<Postgres> = QueryBuilder::new(format!(
        "SELECT t.id FROM {} t WHERE ",
        quote_ident(scope.entity())
    ));
    query.push(expression);
    query.push(" = ANY(");
    query.push_bind(values);
    query.push("::text[])");
    query.push(rows.condition("t", false));
    query
        .build_query_scalar()
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)
}

/// The records of all scopes, by entity. Two fields of one record may both
/// hold the reference; it is named once.
pub(crate) async fn scoped_records(
    state: &EngineState,
    scopes: &[DsrScope],
    reference: &Reference,
    rows: Rows,
) -> Result<Vec<(String, Vec<Uuid>)>, AppError> {
    let mut found: Vec<(String, Vec<Uuid>)> = Vec::with_capacity(scopes.len());
    for scope in scopes {
        let ids = scope_records(state, scope, reference, rows).await?;
        match found
            .iter_mut()
            .find(|(entity, _)| entity == scope.entity())
        {
            Some((_, known)) => {
                for id in ids {
                    if !known.contains(&id) {
                        known.push(id);
                    }
                }
            }
            None => found.push((scope.entity().to_owned(), ids)),
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attr(logicalname: &str, field_type: FieldType, sensitivity: Sensitivity) -> AttrInfo {
        AttrInfo {
            logicalname: logicalname.into(),
            field_type_int: field_type.to_int(),
            is_required: false,
            max_length: None,
            is_sensitive: false,
            is_write_restricted: false,
            is_sortable: false,
            is_filterable: false,
            lookup_entity_ref: None,
            on_target_delete: Default::default(),
            data_classification: DataClassification::General,
            sensitivity,
            sensitivity_confirmed: false,
            options: None,
        }
    }

    #[test]
    fn an_address_is_compared_without_letter_case() {
        assert_eq!(spellings(" Sara@Example.com ", "SA"), ["sara@example.com"]);
        assert_eq!(spellings("Sara Ali", "SA"), ["sara ali"]);
    }

    #[test]
    fn a_phone_number_is_found_however_it_was_typed() {
        let expected = [
            "+966501234567",
            "00966501234567",
            "0501234567",
            "966501234567",
        ];
        for typed in ["0501234567", "+966501234567", "00966501234567"] {
            assert_eq!(spellings(typed, "SA"), expected, "{typed}");
        }
        // With its separators it is still that number.
        let spaced = spellings("+966 50 123-4567", "SA");
        assert!(expected.iter().all(|way| spaced.iter().any(|s| s == way)));
        // Without a country a local number stays as it is.
        assert_eq!(spellings("0501234567", ""), ["0501234567"]);
        // A foreign number has no local form here.
        assert!(!spellings("+201001234567", "SA").contains(&"01001234567".to_owned()));
    }

    #[test]
    fn a_person_is_looked_for_in_personal_text_and_in_addresses_and_numbers() {
        let text = |name: &str, label| may_identify(&attr(name, FieldType::Text, label));
        assert!(text("work_email", Sensitivity::Internal));
        assert!(text("mobile_no", Sensitivity::Internal));
        assert!(text("nickname", Sensitivity::Personal));
        assert!(!text("notes", Sensitivity::Internal));
        // A link to a person holds an id, not what the person is known by.
        assert!(!may_identify(&attr(
            "email_owner",
            FieldType::Lookup,
            Sensitivity::Personal
        )));
    }

    #[test]
    fn every_place_is_counted_on_its_own_with_names_quoted() {
        let places = [
            ("contact".to_owned(), "lower(t.\"email\"::text)".to_owned()),
            ("le\"ad".to_owned(), "t.\"phone__bidx\"".to_owned()),
        ];
        let live = places_sql(&places, Rows::Live);
        assert_eq!(live.matches(" UNION ALL ").count(), 1);
        assert!(live.starts_with("SELECT 1::int8, "));
        assert!(live.contains(
            "FROM \"contact\" t WHERE lower(t.\"email\"::text) = ANY($1::text[]) \
             AND t.is_active = true"
        ));
        assert!(live.contains("SELECT 2::int8, ") && live.contains("($2::text[])[2]"));
        assert!(live.contains("FROM \"le\"\"ad\" t"));
        // An erasure looks into the recycle bin as well.
        assert!(!places_sql(&places, Rows::WithBin).contains("is_active"));
        assert_eq!(Rows::of("erasure"), Rows::WithBin);
        assert_eq!(Rows::of("access"), Rows::Live);
    }
}
