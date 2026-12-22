//! A platform changeset read back as the definitions it leaves behind: its
//! entities with their fields, queries, views, roles, state models and
//! records, in the shape of a configuration document. Test fixtures and
//! checks read the platform's own definitions this way, so
//! `changesets/platform/*.json` is the one place they are written.

use attome_types::AppError;
use serde_json::{Map, Value, json};

/// The entity a changeset names for a query over several entities; the
/// definition has none.
const NO_ENTITY: &str = "multi_entity_stored_query_with_no_primary_entity_bound";

/// Reads one definition file: a changeset is folded, a configuration
/// document is answered as it is.
pub fn platform_definition(text: &str) -> Result<Value, AppError> {
    let document: Value = serde_json::from_str(text)
        .map_err(|error| AppError::internal(format!("a platform definition: {error}")))?;
    if document["format"] == "attome-changeset/v1" {
        fold(std::slice::from_ref(&document))
    } else {
        Ok(document)
    }
}

/// What `changesets`, applied in order to nothing, leave behind.
pub fn fold(changesets: &[Value]) -> Result<Value, AppError> {
    let mut out = Map::new();
    out.insert("format".into(), json!("attome-bundle/v1"));
    for changeset in changesets {
        out.insert(
            "requires".into(),
            json!({ "platform_version": changeset["requires"]["platform"], "schema_version": 1 }),
        );
        for operation in changeset["operations"].as_array().into_iter().flatten() {
            step(&mut out, operation)?;
        }
    }
    Ok(Value::Object(out))
}

fn section<'a>(out: &'a mut Map<String, Value>, name: &str) -> &'a mut Vec<Value> {
    let value = out
        .entry(name.to_owned())
        .and_modify(|v| {
            if !v.is_array() {
                *v = json!([]);
            }
        })
        .or_insert_with(|| json!([]));
    match value {
        Value::Array(items) => items,
        _ => unreachable!("made an array above"),
    }
}

/// Sets the members of `with` on `item`.
fn merge(item: &mut Value, with: &Value) {
    if let (Some(item), Some(with)) = (item.as_object_mut(), with.as_object()) {
        for (key, value) in with {
            item.insert(key.clone(), value.clone());
        }
    }
}

/// The item of `items` that agrees with `key` on every member, made when
/// there is none.
fn keyed<'a>(items: &'a mut Vec<Value>, key: &Value) -> &'a mut Value {
    let same = |item: &Value| {
        key.as_object()
            .into_iter()
            .flatten()
            .all(|(name, value)| item[name] == *value)
    };
    let at = match items.iter().position(same) {
        Some(at) => at,
        None => {
            items.push(key.clone());
            items.len() - 1
        }
    };
    &mut items[at]
}

fn child<'a>(item: &'a mut Value, name: &str) -> &'a mut Vec<Value> {
    if !item[name].is_array() {
        item[name] = json!([]);
    }
    match &mut item[name] {
        Value::Array(items) => items,
        _ => unreachable!("made an array above"),
    }
}

fn step(out: &mut Map<String, Value>, operation: &Value) -> Result<(), AppError> {
    let (target, args) = (&operation["target"], &operation["args"]);
    let definition = &args["definition"];
    let op = operation["op"].as_str().unwrap_or_default();
    match op {
        "create_entity" | "update_entity" => {
            let entity = keyed(
                section(out, "entities"),
                &json!({ "logicalname": target["entity"] }),
            );
            child(entity, "attributes");
            merge(entity, definition);
        }
        "add_field" | "update_field" => {
            let field = json!({ "logicalname": target["field"] });
            let own = section(out, "entities")
                .iter()
                .position(|entity| entity["logicalname"] == target["entity"]);
            match own {
                Some(at) => {
                    let entity = &mut section(out, "entities")[at];
                    merge(keyed(child(entity, "attributes"), &field), definition);
                }
                None => {
                    let patches = section(out, "attribute_patches");
                    let same = patches.iter().position(|patch| {
                        patch["entity"] == target["entity"]
                            && patch["attribute"]["logicalname"] == target["field"]
                    });
                    let at = same.unwrap_or_else(|| {
                        patches.push(json!({ "entity": target["entity"], "attribute": field }));
                        patches.len() - 1
                    });
                    merge(&mut patches[at]["attribute"], definition);
                }
            }
        }
        "change_field_type" => {
            for entity in section(out, "entities") {
                if entity["logicalname"] == target["entity"] {
                    let field = keyed(
                        child(entity, "attributes"),
                        &json!({ "logicalname": target["field"] }),
                    );
                    field["field_type"] = args["field_type"].clone();
                }
            }
        }
        "upsert_query" => {
            let entity = if target["entity"] == NO_ENTITY {
                Value::Null
            } else {
                target["entity"].clone()
            };
            let query = keyed(
                section(out, "queries"),
                &json!({ "entity": entity, "name": target["query"] }),
            );
            merge(query, definition);
            query["entity"] = entity;
        }
        "upsert_view" => merge(
            keyed(
                section(out, "views"),
                &json!({ "entity": target["entity"], "name": target["view"] }),
            ),
            definition,
        ),
        "ensure_privilege" => merge(
            keyed(
                section(out, "privileges"),
                &json!({ "key": target["privilege"] }),
            ),
            definition,
        ),
        "upsert_role" => merge(
            keyed(section(out, "roles"), &json!({ "name": target["role"] })),
            definition,
        ),
        "grant_role_privilege" => {
            let role = keyed(section(out, "roles"), &json!({ "name": target["role"] }));
            keyed(
                child(role, "privileges"),
                &json!({ "privilege": target["privilege"] }),
            );
        }
        "upsert_state_model" => merge(
            keyed(
                section(out, "state_models"),
                &json!({ "entity_logicalname": target["entity"] }),
            ),
            definition,
        ),
        "upsert_state_transition" => {
            let model = keyed(
                section(out, "state_models"),
                &json!({ "entity_logicalname": target["entity"] }),
            );
            let transition = keyed(
                child(model, "transitions"),
                &json!({
                    "from_state": definition["from_state"], "to_state": definition["to_state"],
                }),
            );
            merge(transition, definition);
        }
        "upsert_relationship" => merge(
            keyed(
                section(out, "relationships"),
                &json!({ "name": target["relationship"] }),
            ),
            definition,
        ),
        "set_label" => merge(
            keyed(
                section(out, "labels"),
                &json!({
                    "object_kind": target["object_kind"], "object_ref": target["object_key"],
                    "locale": target["locale"],
                }),
            ),
            args,
        ),
        "upsert_record" => {
            let key_fields = match &args["key_fields"] {
                Value::Null => target["key"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .map(|(name, _)| json!(name))
                    .collect(),
                named => named.clone(),
            };
            let set = keyed(
                section(out, "record_sets"),
                &json!({ "entity": target["entity"], "key_fields": key_fields }),
            );
            merge(keyed(child(set, "rows"), &target["key"]), &args["values"]);
        }
        other => {
            return Err(AppError::internal(format!(
                "a platform definition has a `{other}` operation, which this reader does not know"
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_changeset_folds_into_what_it_defines() {
        let changeset = json!({
            "format": "attome-changeset/v1", "requires": { "platform": ">=0.1.0" },
            "operations": [
                { "op": "create_entity", "target": { "entity": "a" },
                  "args": { "definition": { "display_name": "A" } } },
                { "op": "add_field", "target": { "entity": "a", "field": "x" },
                  "args": { "definition": { "field_type": "text" } } },
                { "op": "update_field", "target": { "entity": "a", "field": "x" },
                  "args": { "definition": { "is_required": true } } },
                { "op": "add_field", "target": { "entity": "other", "field": "y" },
                  "args": { "definition": { "field_type": "bool" } } },
                { "op": "upsert_query", "target": { "entity": NO_ENTITY, "query": "All" },
                  "args": { "definition": { "entity": NO_ENTITY, "sql": "SELECT 1" } } },
                { "op": "upsert_record", "target": { "entity": "a", "key": { "x": "1" } },
                  "args": { "key_fields": ["x"], "values": { "z": 2 } } },
            ],
        });
        let folded = platform_definition(&changeset.to_string()).expect("folds");
        assert_eq!(
            folded["entities"],
            json!([{ "logicalname": "a", "display_name": "A", "attributes": [
                { "logicalname": "x", "field_type": "text", "is_required": true }
            ] }])
        );
        assert_eq!(folded["attribute_patches"][0]["entity"], "other");
        assert_eq!(folded["queries"][0]["entity"], Value::Null);
        assert_eq!(
            folded["record_sets"][0]["rows"],
            json!([{ "x": "1", "z": 2 }])
        );
        let unknown = json!({ "format": "attome-changeset/v1", "requires": {},
                              "operations": [{ "op": "retire_view", "target": {} }] });
        assert!(platform_definition(&unknown.to_string()).is_err());
    }
}
