//! What a record type, its fields and their choices are called for one
//! reader. Every answer that carries such a name goes through here, so a
//! field has one name wherever a person meets it.

use serde_json::{Map, Value};

use crate::common_labels::{common_choice_label, common_label};
use crate::label_store::LabelSnapshot;
use crate::meta_registry::choice_name;

/// The names one reader sees: what somebody wrote in the reader's language or
/// in the deployment's (D-426), else the platform's own Arabic for a common
/// word, else the name the definition carries.
#[derive(Debug, Clone, Copy)]
pub struct ReaderNames<'a> {
    labels: &'a LabelSnapshot,
    locale: Option<&'a str>,
    deployment: &'a str,
}

impl<'a> ReaderNames<'a> {
    /// Names for a reader of `locale` (none: the deployment's language).
    pub fn new(labels: &'a LabelSnapshot, locale: Option<&'a str>, deployment: &'a str) -> Self {
        Self {
            labels,
            locale,
            deployment,
        }
    }

    fn written(&self, kind: &str, object: &str) -> Option<String> {
        self.labels
            .resolve(kind, object, self.locale, self.deployment)
            .map(|row| row.display_name.clone())
    }

    fn name(&self, kind: &str, object: &str, given: String) -> String {
        self.written(kind, object)
            .or_else(|| common_label(&given, self.locale))
            .unwrap_or(given)
    }

    /// The record type `entity`, whose definition calls it `given`.
    pub fn entity(&self, entity: &str, given: String) -> String {
        self.name("entity", entity, given)
    }

    /// The field `field` of `entity`, whose definition calls it `given`.
    pub fn field(&self, entity: &str, field: &str, given: String) -> String {
        self.name("attribute", &format!("{entity}.{field}"), given)
    }

    /// One value of a choice field; `None` when it has no name but its code.
    pub fn choice(&self, entity: &str, field: &str, options: &Value, code: &str) -> Option<String> {
        self.written("choice_option", &format!("{entity}.{field}.{code}"))
            .or_else(|| {
                choice_name(Some(options), code, self.locale.unwrap_or(self.deployment))
                    .map(str::to_owned)
            })
            .or_else(|| common_choice_label(code, self.locale).map(str::to_owned))
    }

    /// Every value of a choice field that has a name, by its code. A retired
    /// value is not offered any more, but a record may still hold it.
    pub fn choices(&self, entity: &str, field: &str, options: &Value) -> Map<String, Value> {
        let offered = options.get("choices").and_then(Value::as_array);
        let retired = options.get("choice_names").and_then(Value::as_object);
        offered
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .chain(
                retired
                    .into_iter()
                    .flat_map(|names| names.keys().map(String::as_str)),
            )
            .filter_map(|code| {
                let name = self.choice(entity, field, options, code)?;
                Some((code.to_owned(), Value::String(name)))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_name_nobody_wrote_is_the_platforms_arabic_or_the_given_one() {
        let labels = LabelSnapshot::default();
        let arabic = ReaderNames::new(&labels, Some("ar-SA"), "en");
        assert_eq!(arabic.field("account", "name", "Name".into()), "الاسم");
        assert_eq!(arabic.entity("flux", "Flux".into()), "Flux");
        let english = ReaderNames::new(&labels, Some("en"), "ar");
        assert_eq!(english.field("account", "name", "Name".into()), "Name");
    }

    #[test]
    fn a_choice_is_named_by_its_list_and_a_code_without_a_name_is_left_out() {
        let labels = LabelSnapshot::default();
        let options = json!({
            "choices": ["on_track", "our_own"],
            "choice_names": { "gone": { "en": "Gone", "ar": "ذهب" } }
        });
        let arabic = ReaderNames::new(&labels, Some("ar"), "en");
        assert_eq!(
            Value::Object(arabic.choices("task", "health", &options)),
            json!({ "on_track": "على المسار", "gone": "ذهب" })
        );
        let english = ReaderNames::new(&labels, None, "en");
        assert_eq!(
            Value::Object(english.choices("task", "health", &options)),
            json!({ "gone": "Gone" })
        );
    }
}
