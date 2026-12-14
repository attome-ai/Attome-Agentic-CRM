//! A12-T5: a pack's metadata form (`packs/<pack>/model/form/<pack>/<entity>.json`)
//! replaces the entity's hand-written form: the web app opens it in the plan
//! form when no hand-written form is registered. A hand-written form
//! (`web/projects/xrm/verticals/<pack>/forms/<entity>-form/`) stays only for
//! an entity in `KEPT`, whose form shows what a form document cannot (a
//! panel component); its pack form still shows every field it shows (the
//! `@for (field of fieldsIn([...]))` lists of its template), so a deployment
//! that switches it (`forms.runtime_entities`) loses no field. A pack form
//! may show more (D24-T11's enrichment sections); the fields it may leave out
//! are listed in `ALLOWED_GAPS` with the reason. No database needed.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::path::{Path, PathBuf};

use serde_json::Value;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// Fields a hand-written form shows that a pack form cannot name, by field.
const ALLOWED_GAPS: &[(&str, &str)] = &[
    // The record's owner is a system column, not a metadata attribute
    // (`refuse_system_column`), so no form document can name it; the
    // metadata form shows the owner through the header's assign and share
    // controls.
    ("owner_ref", "system column"),
    // The marketing pack's deliverability fields: the crm forms show them
    // only when marketing is installed (`fieldsIn` skips a field the schema
    // lacks), and a crm pack form cannot name another pack's attribute.
    ("email_status", "marketing pack"),
    ("email_status_reason", "marketing pack"),
];

/// The hand-written forms kept beside their pack form, as (pack/entity, why).
const KEPT: &[(&str, &str)] = &[
    ("crm/account", "the customer 360 panel (G15-T1)"),
    ("crm/contact", "the customer 360 panel (G15-T1)"),
    (
        "crm/opportunity",
        "the sales plays, commission estimate and battle card panels (D26-T2, F10-T15, D25-T9)",
    ),
];

fn kept(pack: &str, entity: &str) -> bool {
    KEPT.iter()
        .any(|(name, _)| *name == format!("{pack}/{entity}"))
}

/// Every pack form file, as (pack, entity, document).
fn pack_forms() -> Vec<(String, String, Value)> {
    let mut out = Vec::new();
    for pack in std::fs::read_dir(root().join("packs"))
        .expect("packs/")
        .flatten()
    {
        let name = pack.file_name().to_string_lossy().into_owned();
        let dir = pack.path().join("model").join("form").join(&name);
        let Ok(files) = std::fs::read_dir(&dir) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let doc: Value =
                serde_json::from_str(&std::fs::read_to_string(&path).expect("read a pack form"))
                    .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            let entity = doc["name"].as_str().expect("a form name").to_owned();
            out.push((name.clone(), entity, doc));
        }
    }
    out.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    out
}

/// The attribute names a pack form's sections show, in order.
fn pack_fields(doc: &Value) -> Vec<String> {
    let mut fields = Vec::new();
    for tab in doc["doc"]["tabs"].as_array().into_iter().flatten() {
        for section in tab["sections"].as_array().into_iter().flatten() {
            for field in section["fields"].as_array().into_iter().flatten() {
                let reference = field.as_str().expect("a field reference");
                let name = reference.rsplit('.').next().unwrap_or(reference);
                fields.push(name.to_owned());
            }
        }
    }
    fields
}

/// The entity's hand-written template under the pack's folder.
fn template(pack: &str, entity: &str) -> Option<PathBuf> {
    let dash = entity.replace('_', "-");
    let path = root()
        .join("web/projects/xrm/verticals")
        .join(pack)
        .join("forms")
        .join(format!("{dash}-form"))
        .join(format!("{dash}-form.component.html"));
    path.is_file().then_some(path)
}

/// The fields a template's `@for (field of fieldsIn([...]))` lists show, in order.
fn template_fields(html: &str) -> Vec<String> {
    const OPEN: &str = "@for (field of fieldsIn([";
    let mut fields = Vec::new();
    let mut rest = html;
    while let Some(at) = rest.find(OPEN) {
        rest = &rest[at + OPEN.len()..];
        let end = rest.find("])").unwrap_or(rest.len());
        for part in rest[..end].split(',') {
            let name = part.trim().trim_matches('\'').trim_matches('"');
            if !name.is_empty() {
                fields.push(name.to_owned());
            }
        }
        rest = &rest[end..];
    }
    fields
}

fn allowed_gap(field: &str) -> bool {
    ALLOWED_GAPS.iter().any(|(name, _)| *name == field)
}

// feature: A12
#[test]
fn pack_forms_replace_their_hand_written_forms() {
    let forms = pack_forms();
    assert!(forms.len() >= 30, "found only {} pack forms", forms.len());
    let mut problems = Vec::new();
    for (pack, entity, _) in &forms {
        let hand = template(pack, entity);
        if hand.is_some() && !kept(pack, entity) {
            problems.push(format!(
                "{pack}/{entity}: the pack form replaces web/projects/xrm/verticals/{pack}/forms/; \
                 delete the hand-written form and its registration, or add it to KEPT with the reason"
            ));
        }
    }
    for (name, _) in KEPT {
        let (pack, entity) = name.split_once('/').expect("pack/entity");
        if template(pack, entity).is_none() {
            problems.push(format!("{name}: in KEPT but has no hand-written form"));
        }
        if !forms.iter().any(|(p, e, _)| p == pack && e == entity) {
            problems.push(format!("{name}: in KEPT but its pack ships no form"));
        }
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

// feature: A12
#[test]
fn kept_forms_pack_forms_show_every_field_they_show() {
    let mut compared = 0;
    let mut problems = Vec::new();
    for (pack, entity, doc) in pack_forms() {
        if !kept(&pack, &entity) {
            continue;
        }
        let Some(path) = template(&pack, &entity) else {
            continue;
        };
        let html = std::fs::read_to_string(&path).expect("read a template");
        let shown = template_fields(&html);
        assert!(!shown.is_empty(), "{}: no fieldsIn lists", display(&path));
        let metadata = pack_fields(&doc);
        let missing: Vec<&String> = shown
            .iter()
            .filter(|f| !metadata.contains(f) && !allowed_gap(f))
            .collect();
        if !missing.is_empty() {
            problems.push(format!(
                "{pack}/{entity}: the pack form lacks {missing:?}, which {} shows",
                display(&path)
            ));
        }
        compared += 1;
    }
    assert_eq!(compared, KEPT.len(), "compared {compared} kept forms");
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}

// feature: A12
#[test]
fn template_fields_reads_each_fields_in_list() {
    let html = "<x>@for (field of fieldsIn(['a', 'b_c']); track field.id) {}</x>\n\
                @if (fieldsIn(['skip']).length) {\n\
                @for (field of fieldsIn([\n  'd',\n  'e'\n]); track field.id) {}";
    assert_eq!(template_fields(html), ["a", "b_c", "d", "e"]);
}

fn display(path: &Path) -> String {
    path.strip_prefix(root())
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}
