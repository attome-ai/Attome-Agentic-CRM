//! A changeset from the difference of two configurations: what a deployment
//! has now, and the configuration it should have (a folder in git, another
//! deployment's export, a package). It is how `attome promote` and
//! `attome config push` change a deployment, so every change goes through
//! one engine: the changeset plan, its gates and its ledger.
//!
//! [`difference`] is pure. It compares object by object, on the logical key,
//! in the shape the export writes, and emits an operation only where the two
//! differ. Additions and changes are expand operations. What the wanted
//! configuration no longer holds becomes a contract operation when the caller
//! allows removals; otherwise it is reported in [`Difference::kept`] and
//! stays. A partial configuration never removes anything.

use std::collections::{BTreeMap, BTreeSet};

use attome_core::changeset::Op;
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{Map, Value, json};
use utoipa::ToSchema;
use uuid::Uuid;

use super::jcs;
use super::plan::{MULTI_ENTITY_QUERY_TARGET, condition_key, parse_version};
use crate::bundle::model::*;
use crate::bundle::model_objects::CUSTOMER_APP;

/// The scope (of the project layer) the generated changesets are numbered in.
pub const PROMOTION_SCOPE: &str = "promotion";

/// Something the deployment has and the wanted configuration does not, left
/// as it is.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct KeptObject {
    /// The operation that would remove it.
    pub op: String,
    #[schema(value_type = Object)]
    pub target: Value,
    /// `removal_not_allowed` (the caller did not allow removals) or
    /// `not_removable` (no operation removes it; remove it by hand).
    pub reason: String,
}

/// What [`difference`] found.
#[derive(Debug, Default)]
pub struct Difference {
    /// The operations, numbered, expand before contract.
    pub operations: Vec<Value>,
    pub kept: Vec<KeptObject>,
}

struct Builder {
    expand: Vec<Value>,
    contract: Vec<Value>,
    kept: Vec<KeptObject>,
    /// Removals become operations.
    remove: bool,
    /// Removals are not even reported: the configuration is a selection.
    partial: bool,
}

impl Builder {
    fn add(&mut self, op: Op, target: Value, args: Value) {
        self.expand.push(json!({
            "op": op.as_str(), "phase": "expand", "target": target, "args": args,
        }));
    }

    fn add_plain(&mut self, op: Op, target: Value) {
        self.expand
            .push(json!({ "op": op.as_str(), "phase": "expand", "target": target }));
    }

    fn remove(&mut self, op: Op, target: Value) {
        if self.partial {
            return;
        }
        if self.remove {
            let phase = op.phase().as_str();
            self.contract
                .push(json!({ "op": op.as_str(), "phase": phase, "target": target }));
        } else {
            self.kept.push(KeptObject {
                op: op.as_str().to_owned(),
                target,
                reason: "removal_not_allowed".to_owned(),
            });
        }
    }

    /// `what` was removed from the configuration and no operation removes it.
    fn cannot_remove(&mut self, what: &str, target: Value) {
        if !self.partial {
            self.kept.push(KeptObject {
                op: what.to_owned(),
                target,
                reason: "not_removable".to_owned(),
            });
        }
    }
}

/// Matches two lists on a key: every wanted item with its live counterpart,
/// and the live items nothing wants, both in key order.
struct Matched<'a, T> {
    wanted: Vec<(Option<&'a T>, &'a T)>,
    gone: Vec<&'a T>,
}

fn matched<'a, T, K: Ord>(live: &'a [T], wanted: &'a [T], key: impl Fn(&T) -> K) -> Matched<'a, T> {
    let live_by_key: BTreeMap<K, &T> = live.iter().map(|item| (key(item), item)).collect();
    let wanted_by_key: BTreeMap<K, &T> = wanted.iter().map(|item| (key(item), item)).collect();
    Matched {
        gone: live_by_key
            .iter()
            .filter(|(k, _)| !wanted_by_key.contains_key(k))
            .map(|(_, item)| *item)
            .collect(),
        wanted: wanted_by_key
            .into_iter()
            .map(|(k, item)| (live_by_key.get(&k).copied(), item))
            .collect(),
    }
}

/// `item` as JSON without the members `skip`.
fn part<T: Serialize>(item: &T, skip: &[&str]) -> Map<String, Value> {
    match serde_json::to_value(item) {
        Ok(Value::Object(mut map)) => {
            for key in skip {
                map.remove(*key);
            }
            map
        }
        // Every bundle component is a struct with string keys.
        _ => Map::new(),
    }
}

/// The members that differ; a missing one and `null` are the same.
fn changed(live: &Map<String, Value>, wanted: &Map<String, Value>) -> Vec<String> {
    let keys: BTreeSet<&String> = live.keys().chain(wanted.keys()).collect();
    keys.into_iter()
        .filter(|key| {
            live.get(*key).unwrap_or(&Value::Null) != wanted.get(*key).unwrap_or(&Value::Null)
        })
        .cloned()
        .collect()
}

/// Whether the parts of the two items outside `skip` differ.
fn differs<T: Serialize>(live: Option<&T>, wanted: &T, skip: &[&str]) -> bool {
    live.is_none_or(|live| !changed(&part(live, skip), &part(wanted, skip)).is_empty())
}

/// A rule a dependency's publish generates. Its name carries the
/// dependency's id on this deployment, and the publish writes it again on
/// every other one.
fn is_generated_rule(name: &str) -> bool {
    name.strip_prefix("dep_")
        .and_then(|rest| rest.split_once('_'))
        .is_some_and(|(id, _)| id.len() >= 8 && id.chars().all(|c| c.is_ascii_hexdigit()))
}

/// The operations that turn `live` into `wanted`.
pub fn difference(live: &Bundle, wanted: &Bundle, allow_removals: bool) -> Difference {
    let mut live = live.clone();
    let mut wanted = wanted.clone();
    for side in [&mut live, &mut wanted] {
        side.rules.retain(|rule| !is_generated_rule(&rule.name));
        for query in &mut side.queries {
            // An omitted column list is stored as the empty one.
            query
                .table_definition
                .get_or_insert_with(|| "[]".to_owned());
        }
        for rule in &mut side.rules {
            *rule = rule.as_stored();
        }
        side.normalize();
    }
    let mut b = Builder {
        expand: Vec::new(),
        contract: Vec::new(),
        kept: Vec::new(),
        remove: allow_removals && !wanted.partial,
        partial: wanted.partial,
    };

    privileges(&mut b, &live, &wanted);
    data_domains(&mut b, &live, &wanted);
    let retired_entities = entities(&mut b, &live, &wanted);
    entity_settings(&mut b, &live, &wanted);
    queries_and_views(&mut b, &live, &wanted);
    calendars(&mut b, &live, &wanted);
    sidebar(&mut b, &live, &wanted);
    field_profiles(&mut b, &live, &wanted);
    roles(&mut b, &live, &wanted);
    role_bulk_fields(&mut b, &live, &wanted);
    permission_sets(&mut b, &live, &wanted);
    state_models(&mut b, &live, &wanted);
    simple(&mut b, &live, &wanted);
    labels(&mut b, &live, &wanted);
    records(&mut b, &wanted);
    model_objects(&mut b, &live, &wanted);
    workflows(&mut b, &live, &wanted);

    // Whatever uses something is removed before it: the lists above were
    // filled from the bottom up (entities first), so the reverse is a safe
    // order, and an entity goes after its fields' users.
    b.contract.reverse();
    b.contract.extend(retired_entities);

    let operations = b
        .expand
        .into_iter()
        .chain(b.contract)
        .enumerate()
        .map(|(index, mut op)| {
            op["seq"] = json!(index + 1);
            op
        })
        .collect();
    Difference {
        operations,
        kept: b.kept,
    }
}

fn privileges(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    // A privilege is never removed: code checks it by name.
    for (old, new) in matched(&live.privileges, &wanted.privileges, |p| p.key.clone()).wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::EnsurePrivilege,
                json!({ "privilege": new.key }),
                json!({ "definition": new }),
            );
        }
    }
}

/// Entity members that are not its own row's: its fields, and the business
/// key, declared once the fields it names exist.
const ENTITY_LATER: [&str; 3] = ["attributes", "business_key", "is_reference_data"];

/// Base entities before the ones that extend them.
fn by_inheritance(entities: &[EntityDef]) -> Vec<&EntityDef> {
    let names: BTreeSet<&str> = entities.iter().map(|e| e.logicalname.as_str()).collect();
    let mut placed: BTreeSet<&str> = BTreeSet::new();
    let mut out = Vec::with_capacity(entities.len());
    let mut waiting: Vec<&EntityDef> = entities.iter().collect();
    while !waiting.is_empty() {
        let (ready, rest): (Vec<&EntityDef>, Vec<&EntityDef>) =
            waiting.into_iter().partition(|e| {
                e.extends
                    .as_deref()
                    .is_none_or(|base| placed.contains(base) || !names.contains(base))
            });
        if ready.is_empty() {
            // A cycle cannot be stored; the planner names what is wrong.
            out.extend(rest);
            break;
        }
        placed.extend(ready.iter().map(|e| e.logicalname.as_str()));
        out.extend(ready);
        waiting = rest;
    }
    out
}

/// Entities and their fields. Answers the entity removals, which run last.
fn entities(b: &mut Builder, live: &Bundle, wanted: &Bundle) -> Vec<Value> {
    let found = matched(&live.entities, &wanted.entities, |e| e.logicalname.clone());
    let old_of: BTreeMap<&str, &EntityDef> = live
        .entities
        .iter()
        .map(|e| (e.logicalname.as_str(), e))
        .collect();

    // Entity removals leave through their own list, so they stay after
    // everything the entity owns.
    let before = b.contract.len();
    for entity in by_inheritance(&live.entities) {
        if found
            .gone
            .iter()
            .any(|g| g.logicalname == entity.logicalname)
        {
            b.remove(Op::RetireEntity, json!({ "entity": entity.logicalname }));
        }
    }
    let mut retired = b.contract.split_off(before);
    retired.reverse();

    for new in by_inheritance(&wanted.entities) {
        let target = json!({ "entity": new.logicalname });
        let definition = part(new, &ENTITY_LATER);
        match old_of.get(new.logicalname.as_str()) {
            None => b.add(
                Op::CreateEntity,
                target,
                json!({ "definition": definition, "list_views": false }),
            ),
            Some(old) => {
                let changed = changed(&part(*old, &ENTITY_LATER), &definition);
                if !changed.is_empty() {
                    b.add(
                        Op::UpdateEntity,
                        target,
                        json!({ "definition": definition, "changed": changed }),
                    );
                }
            }
        }
    }

    let patches: Vec<(&str, &AttributeDef)> = wanted
        .attribute_patches
        .iter()
        .map(|p| (p.entity.as_str(), &p.attribute))
        .collect();
    let fields: Vec<(&str, &AttributeDef)> = wanted
        .entities
        .iter()
        .flat_map(|e| e.attributes.iter().map(|a| (e.logicalname.as_str(), a)))
        .chain(patches)
        .collect();
    // A lookup's target and the fields a formula reads come first.
    let pass = |field_type: &str| match field_type {
        "lookup" => 1,
        "formula" => 2,
        _ => 0,
    };
    for wave in 0..=2 {
        for (entity, new) in fields.iter().filter(|(_, a)| pass(&a.field_type) == wave) {
            let old = old_of.get(entity).and_then(|e| {
                e.attributes
                    .iter()
                    .find(|a| a.logicalname == new.logicalname)
            });
            let target = json!({ "entity": entity, "field": new.logicalname });
            match old {
                None => b.add(Op::AddField, target, json!({ "definition": new })),
                Some(old) => {
                    let changed = changed(&part(old, &[]), &part(*new, &[]));
                    if !changed.is_empty() {
                        b.add(
                            Op::UpdateField,
                            target,
                            json!({ "definition": new, "changed": changed }),
                        );
                    }
                }
            }
        }
    }

    for (old, new) in &found.wanted {
        // Business keys, once the fields are there. A configuration that
        // says nothing about one leaves it alone.
        let mut keys = Map::new();
        if new.business_key.is_some()
            && old.and_then(|o| o.business_key.as_ref()) != new.business_key.as_ref()
        {
            keys.insert("business_key".into(), json!(new.business_key));
        }
        if new.is_reference_data.is_some()
            && old.and_then(|o| o.is_reference_data) != new.is_reference_data
        {
            keys.insert("is_reference_data".into(), json!(new.is_reference_data));
        }
        if !keys.is_empty() {
            let names: Vec<String> = keys.keys().cloned().collect();
            let mut definition = part(*new, &ENTITY_LATER);
            definition.extend(keys);
            b.add(
                Op::UpdateEntity,
                json!({ "entity": new.logicalname }),
                json!({ "definition": definition, "changed": names }),
            );
        }
        // Fields nothing wants any more. The fields of a removed entity go
        // with it.
        let Some(old) = old else { continue };
        for field in matched(&old.attributes, &new.attributes, |a| a.logicalname.clone()).gone {
            b.remove(
                Op::RetireField,
                json!({ "entity": new.logicalname, "field": field.logicalname }),
            );
        }
    }
    retired
}

fn queries_and_views(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let target = |q: &QueryDef| {
        json!({
            "entity": q.entity.as_deref().unwrap_or(MULTI_ENTITY_QUERY_TARGET),
            "query": q.name,
        })
    };
    let found = matched(&live.queries, &wanted.queries, QueryDef::key);
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(Op::UpsertQuery, target(new), json!({ "definition": new }));
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireQuery, target(gone));
    }

    let target = |v: &ViewDef| json!({ "entity": v.entity, "view": v.name });
    let found = matched(&live.views, &wanted.views, |v| {
        (v.entity.clone(), v.name.clone())
    });
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(Op::UpsertView, target(new), json!({ "definition": new }));
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireView, target(gone));
    }
}

/// A calendar's lists, each kept by its own operations.
const CALENDAR_PARTS: [&str; 4] = ["holidays", "exceptions", "rules", "seasons"];

fn calendars(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    // A parent calendar before the ones that inherit from it.
    let mut found = matched(&live.calendars, &wanted.calendars, |c| c.name.clone());
    found.wanted.sort_by_key(|(_, c)| c.parent.is_some());
    for gone in &found.gone {
        b.remove(Op::RetireCalendar, json!({ "calendar": gone.name }));
    }
    for (old, new) in found.wanted {
        let name = &new.name;
        if differs(old, new, &CALENDAR_PARTS) {
            b.add(
                Op::UpsertCalendar,
                json!({ "calendar": name }),
                json!({ "definition": part(new, &CALENDAR_PARTS) }),
            );
        }
        let none = Vec::new();
        let days = matched(old.map_or(&none, |o| &o.holidays), &new.holidays, |h| {
            h.holiday_date
        });
        for (old, new) in days.wanted {
            if differs(old, new, &[]) {
                b.add(
                    Op::AddCalendarHoliday,
                    json!({ "calendar": name, "date": new.holiday_date }),
                    json!({ "definition": new }),
                );
            }
        }
        for gone in days.gone {
            b.remove(
                Op::RemoveCalendarHoliday,
                json!({ "calendar": name, "date": gone.holiday_date }),
            );
        }
        // An absent list says nothing about it.
        if let Some(wanted) = &new.exceptions {
            let none = Vec::new();
            let live = old.and_then(|o| o.exceptions.as_ref()).unwrap_or(&none);
            let found = matched(live, wanted, |x| x.exception_date);
            for (old, new) in found.wanted {
                if differs(old, new, &[]) {
                    b.add(
                        Op::AddCalendarException,
                        json!({ "calendar": name, "exception": new.exception_date }),
                        json!({ "definition": new }),
                    );
                }
            }
            for gone in found.gone {
                b.remove(
                    Op::RemoveCalendarException,
                    json!({ "calendar": name, "exception": gone.exception_date }),
                );
            }
        }
        if let Some(wanted) = &new.rules {
            let none = Vec::new();
            let live = old.and_then(|o| o.rules.as_ref()).unwrap_or(&none);
            let found = matched(live, wanted, |r| r.name.clone());
            for (old, new) in found.wanted {
                if differs(old, new, &[]) {
                    b.add(
                        Op::UpsertCalendarRule,
                        json!({ "calendar": name, "rule": new.name }),
                        json!({ "definition": new }),
                    );
                }
            }
            for gone in found.gone {
                b.remove(
                    Op::RetireCalendarRule,
                    json!({ "calendar": name, "rule": gone.name }),
                );
            }
        }
        if let Some(wanted) = &new.seasons {
            let none = Vec::new();
            let live = old.and_then(|o| o.seasons.as_ref()).unwrap_or(&none);
            let found = matched(live, wanted, |s| s.name.clone());
            for (old, new) in found.wanted {
                if differs(old, new, &[]) {
                    b.add(
                        Op::UpsertCalendarSeason,
                        json!({ "calendar": name, "season": new.name }),
                        json!({ "definition": new }),
                    );
                }
            }
            for gone in found.gone {
                b.remove(
                    Op::RetireCalendarSeason,
                    json!({ "calendar": name, "season": gone.name }),
                );
            }
        }
    }
}

fn sidebar(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    // By depth, so a group exists before its items; the removals are
    // reversed at the end, so items go before their group.
    let found = matched(&live.sidebar, &wanted.sidebar, |s| {
        (s.path.len(), s.path.clone())
    });
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::UpsertSidebarItem,
                json!({ "path": new.path_display() }),
                json!({ "definition": new }),
            );
        }
    }
    for gone in found.gone {
        b.remove(
            Op::RetireSidebarItem,
            json!({ "path": gone.path_display() }),
        );
    }
}

fn field_profiles(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(
        &live.field_security_profiles,
        &wanted.field_security_profiles,
        |p| p.name.clone(),
    );
    for gone in &found.gone {
        b.cannot_remove("field_profile", json!({ "profile": gone.name }));
    }
    for (old, new) in found.wanted {
        if differs(old, new, &["fields"]) {
            b.add(
                Op::UpsertFieldProfile,
                json!({ "profile": new.name }),
                json!({ "definition": part(new, &["fields"]) }),
            );
        }
        let none = Vec::new();
        let fields = matched(old.map_or(&none, |o| &o.fields), &new.fields, |f| {
            (f.entity.clone(), f.field.clone())
        });
        let set = |field: &ProfileField, can_read: bool, can_update: bool| {
            (
                json!({ "profile": new.name, "entity": field.entity, "field": field.field }),
                json!({ "permissions": { "can_read": can_read, "can_update": can_update } }),
            )
        };
        for (old, field) in fields.wanted {
            if differs(old, field, &[]) {
                let (target, args) = set(field, field.can_read, field.can_update);
                b.add(Op::SetFieldProfileField, target, args);
            }
        }
        for gone in fields.gone {
            // No operation drops the line; one that grants nothing is the
            // same to every check.
            if gone.can_read || gone.can_update {
                let (target, args) = set(gone, false, false);
                if b.remove {
                    b.add(Op::SetFieldProfileField, target, args);
                } else if !b.partial {
                    b.kept.push(KeptObject {
                        op: Op::SetFieldProfileField.as_str().to_owned(),
                        target,
                        reason: "removal_not_allowed".to_owned(),
                    });
                }
            }
        }
    }
}

const ROLE_PARTS: [&str; 3] = ["privileges", "entity_access", "field_security_profiles"];

fn roles(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.roles, &wanted.roles, |r| r.name.clone());
    for gone in &found.gone {
        b.cannot_remove("role", json!({ "role": gone.name }));
    }
    for (old, new) in found.wanted {
        let role = &new.name;
        if differs(old, new, &ROLE_PARTS) {
            b.add(
                Op::UpsertRole,
                json!({ "role": role }),
                json!({ "definition": part(new, &ROLE_PARTS) }),
            );
        }
        let none = Vec::new();
        let grants = matched(old.map_or(&none, |o| &o.privileges), &new.privileges, |g| {
            g.privilege.clone()
        });
        for (old, grant) in grants.wanted {
            let target = json!({ "role": role, "privilege": grant.privilege });
            if old.is_none() {
                b.add(Op::GrantRolePrivilege, target, json!({ "depth": null }));
            }
            let none = Vec::new();
            let conditions = matched(
                old.map_or(&none, |o| &o.conditions),
                &grant.conditions,
                condition_key,
            );
            let target = |key: String| json!({ "role": role, "privilege": grant.privilege, "condition": key });
            for (old, condition) in conditions.wanted {
                if old.is_none() {
                    b.add(
                        Op::AddRoleGrantCondition,
                        target(condition_key(condition)),
                        json!({ "definition": condition }),
                    );
                }
            }
            for gone in conditions.gone {
                b.remove(Op::RemoveRoleGrantCondition, target(condition_key(gone)));
            }
        }
        for gone in grants.gone {
            b.remove(
                Op::RevokeRolePrivilege,
                json!({ "role": role, "privilege": gone.privilege }),
            );
        }
        let none = Vec::new();
        let access = matched(
            old.map_or(&none, |o| &o.entity_access),
            &new.entity_access,
            |a| a.entity.clone(),
        );
        for (old, level) in access.wanted {
            if differs(old, level, &[]) {
                b.add(
                    Op::SetRoleEntityAccess,
                    json!({ "role": role, "entity": level.entity }),
                    json!({ "access": part(level, &["entity"]) }),
                );
            }
        }
        for gone in access.gone {
            b.remove(
                Op::ClearRoleEntityAccess,
                json!({ "role": role, "entity": gone.entity }),
            );
        }
        let none = Vec::new();
        let profiles = matched(
            old.map_or(&none, |o| &o.field_security_profiles),
            &new.field_security_profiles,
            String::clone,
        );
        for (old, profile) in profiles.wanted {
            if old.is_none() {
                b.add_plain(
                    Op::AssignFieldProfile,
                    json!({ "profile": profile, "role": role }),
                );
            }
        }
        for gone in profiles.gone {
            b.remove(
                Op::UnassignFieldProfile,
                json!({ "profile": gone, "role": role }),
            );
        }
    }
}

const SET_PARTS: [&str; 2] = ["privileges", "entity_access"];

fn permission_sets(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.permission_sets, &wanted.permission_sets, |s| {
        s.name.clone()
    });
    for gone in &found.gone {
        b.remove(
            Op::RetirePermissionSet,
            json!({ "permission_set": gone.name }),
        );
    }
    for (old, new) in found.wanted {
        let set = &new.name;
        if differs(old, new, &SET_PARTS) {
            b.add(
                Op::UpsertPermissionSet,
                json!({ "permission_set": set }),
                json!({ "definition": part(new, &SET_PARTS) }),
            );
        }
        let none = Vec::new();
        let grants = matched(
            old.map_or(&none, |o| &o.privileges),
            &new.privileges,
            String::clone,
        );
        for (old, privilege) in grants.wanted {
            if old.is_none() {
                b.add_plain(
                    Op::GrantPermissionSetPrivilege,
                    json!({ "permission_set": set, "privilege": privilege }),
                );
            }
        }
        for gone in grants.gone {
            b.remove(
                Op::RevokePermissionSetPrivilege,
                json!({ "permission_set": set, "privilege": gone }),
            );
        }
        let none = Vec::new();
        let access = matched(
            old.map_or(&none, |o| &o.entity_access),
            &new.entity_access,
            |a| a.entity.clone(),
        );
        for (old, level) in access.wanted {
            if differs(old, level, &[]) {
                b.add(
                    Op::SetPermissionSetEntityAccess,
                    json!({ "permission_set": set, "entity": level.entity }),
                    json!({ "access": part(level, &["entity"]) }),
                );
            }
        }
        for gone in access.gone {
            b.remove(
                Op::ClearPermissionSetEntityAccess,
                json!({ "permission_set": set, "entity": gone.entity }),
            );
        }
    }
}

fn state_models(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.state_models, &wanted.state_models, |m| {
        m.entity_logicalname.clone()
    });
    for gone in &found.gone {
        b.remove(
            Op::RetireStateModel,
            json!({ "entity": gone.entity_logicalname }),
        );
    }
    for (old, new) in found.wanted {
        let entity = &new.entity_logicalname;
        if differs(old, new, &["transitions"]) {
            b.add(
                Op::UpsertStateModel,
                json!({ "entity": entity }),
                json!({ "definition": part(new, &["transitions"]) }),
            );
        }
        let target = |t: &StateTransitionDef| {
            json!({
                "entity": entity,
                "transition": format!("{}->{}", t.from_state, t.to_state),
            })
        };
        let none = Vec::new();
        let moves = matched(
            old.map_or(&none, |o| &o.transitions),
            &new.transitions,
            |t| (t.from_state.clone(), t.to_state.clone()),
        );
        for (old, transition) in moves.wanted {
            if differs(old, transition, &[]) {
                b.add(
                    Op::UpsertStateTransition,
                    target(transition),
                    json!({ "definition": transition }),
                );
            }
        }
        for gone in moves.gone {
            b.remove(Op::RetireStateTransition, target(gone));
        }
    }
}

/// Relationships, apps and rules: whole objects with nothing inside them.
fn simple(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.relationships, &wanted.relationships, |r| {
        r.name.clone()
    });
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::UpsertRelationship,
                json!({ "relationship": new.name }),
                json!({ "definition": new }),
            );
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireRelationship, json!({ "relationship": gone.name }));
    }

    let found = matched(&live.apps, &wanted.apps, |a| a.name.clone());
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::UpsertApp,
                json!({ "app": new.name }),
                json!({ "definition": new }),
            );
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireApp, json!({ "app": gone.name }));
    }

    let target = |r: &RuleDef| json!({ "entity": r.entity_logicalname, "rule": r.name });
    let found = matched(&live.rules, &wanted.rules, RuleDef::key);
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(Op::UpsertRule, target(new), json!({ "definition": new }));
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireRule, target(gone));
    }
}

fn labels(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let target = |l: &LabelDef| {
        json!({
            "object_kind": l.object_kind, "object_key": l.object_ref, "locale": l.locale,
        })
    };
    let found = matched(&live.labels, &wanted.labels, |l| {
        (
            l.object_kind.clone(),
            l.object_ref.clone(),
            l.locale.clone(),
        )
    });
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::SetLabel,
                target(new),
                json!({ "display_name": new.display_name, "description": new.description }),
            );
        }
    }
    for gone in found.gone {
        b.remove(Op::ClearLabel, target(gone));
    }
}

/// Reference records. The export carries none, so they cannot be compared
/// here: each is an upsert the apply finds unchanged when it is.
fn records(b: &mut Builder, wanted: &Bundle) {
    for set in &wanted.record_sets {
        for row in &set.rows {
            let key: Map<String, Value> = set
                .key_fields
                .iter()
                .map(|f| (f.clone(), row.get(f).cloned().unwrap_or(Value::Null)))
                .collect();
            b.add(
                Op::UpsertRecord,
                json!({ "entity": set.entity, "key": key }),
                json!({ "values": row, "key_fields": set.key_fields }),
            );
        }
    }
}

/// The data domains, each after the one it sits under: applying a domain
/// looks its parent up by name.
fn data_domains(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.data_domains, &wanted.data_domains, |d| d.name.clone());
    let depth = |of: &DataDomainDef| {
        let above = |d: &DataDomainDef| {
            let parent = d.parent.as_ref()?;
            wanted.data_domains.iter().find(|p| p.name == *parent)
        };
        // No walk up is longer than the list, even where parents form a loop.
        std::iter::successors(above(of), |d| above(d))
            .take(wanted.data_domains.len())
            .count()
    };
    let mut domains = found.wanted;
    domains.sort_by_key(|(_, new)| depth(new));
    for (old, new) in domains {
        if differs(old, new, &[]) {
            b.add(
                Op::UpsertDataDomain,
                json!({ "domain": new.name }),
                json!({ "definition": new }),
            );
        }
    }
    for gone in found.gone {
        b.cannot_remove("data_domain", json!({ "domain": gone.name }));
    }
}

/// An entity's data domain and master-data settings. One the wanted
/// configuration has and sets nothing on goes back to neither.
fn entity_settings(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.entity_settings, &wanted.entity_settings, |s| {
        s.entity.clone()
    });
    let unset = |entity: &str| EntitySettingsDef {
        entity: entity.to_owned(),
        domain: None,
        is_master: false,
        hub_style: None,
    };
    let cleared: Vec<(&EntitySettingsDef, EntitySettingsDef)> = found
        .gone
        .iter()
        .filter(|old| wanted.entities.iter().any(|e| e.logicalname == old.entity))
        .map(|old| (*old, unset(&old.entity)))
        .collect();
    if !b.remove {
        for (old, _) in &cleared {
            if !b.partial {
                b.kept.push(KeptObject {
                    op: Op::SetEntityDomain.as_str().to_owned(),
                    target: json!({ "entity": old.entity }),
                    reason: "removal_not_allowed".to_owned(),
                });
            }
        }
    }
    let changes: Vec<(EntitySettingsDef, &EntitySettingsDef)> = found
        .wanted
        .iter()
        .map(|(old, new)| (old.cloned().unwrap_or_else(|| unset(&new.entity)), *new))
        .chain(
            cleared
                .iter()
                .filter(|_| b.remove)
                .map(|(old, new)| ((*old).clone(), new)),
        )
        .collect();
    for (old, new) in changes {
        let target = json!({ "entity": new.entity });
        let master = (old.is_master, &old.hub_style) != (new.is_master, &new.hub_style);
        let set_master = |b: &mut Builder| {
            b.add(
                Op::SetEntityMasterData,
                target.clone(),
                json!({ "is_master": new.is_master, "hub_style": new.hub_style }),
            );
        };
        // A master entity needs a domain, so it stops being one first and
        // becomes one last.
        if master && !new.is_master {
            set_master(b);
        }
        if old.domain != new.domain {
            b.add(
                Op::SetEntityDomain,
                target.clone(),
                json!({ "domain": new.domain }),
            );
        }
        if master && new.is_master {
            set_master(b);
        }
    }
}

fn role_bulk_fields(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.role_bulk_fields, &wanted.role_bulk_fields, |r| {
        r.role.clone()
    });
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::SetRoleBulkFields,
                json!({ "role": new.role }),
                json!({ "fields": new.fields, "mode": new.mode }),
            );
        }
    }
    for gone in found.gone {
        // Back to what a role starts with. That opens every field that is
        // not sensitive, so it is a removal the caller must allow.
        if !wanted.roles.iter().any(|r| r.name == gone.role) {
            continue;
        }
        let target = json!({ "role": gone.role });
        if b.remove {
            b.add(
                Op::SetRoleBulkFields,
                target,
                json!({ "fields": [], "mode": "legacy" }),
            );
        } else if !b.partial {
            b.kept.push(KeptObject {
                op: Op::SetRoleBulkFields.as_str().to_owned(),
                target,
                reason: "removal_not_allowed".to_owned(),
            });
        }
    }
}

fn workflows(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let found = matched(&live.workflows, &wanted.workflows, |w| {
        w.logicalname.clone()
    });
    for (old, new) in found.wanted {
        let target = json!({ "workflow": new.logicalname });
        if differs(old, new, &["graph"]) {
            b.add(
                Op::UpsertWorkflow,
                target.clone(),
                json!({ "definition": part(new, &["graph"]) }),
            );
        }
        if let Some(graph) = &new.graph
            && old.and_then(|o| o.graph.as_ref()) != Some(graph)
        {
            b.add(
                Op::SetWorkflowDraft,
                target.clone(),
                json!({ "graph": graph }),
            );
            b.add_plain(Op::PublishWorkflow, target);
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireWorkflow, json!({ "workflow": gone.logicalname }));
    }

    let found = matched(&live.case_defs, &wanted.case_defs, |c| c.name.clone());
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::UpsertCaseDef,
                json!({ "case_def": new.name }),
                json!({ "definition": new }),
            );
        }
    }
    for gone in found.gone {
        b.remove(Op::RetireCaseDef, json!({ "case_def": gone.name }));
    }
}

fn model_objects(b: &mut Builder, live: &Bundle, wanted: &Bundle) {
    let target = |o: &ModelObjectDef| json!({ "kind": o.kind, "app": o.app, "name": o.name });
    let found = matched(
        &live.model_objects,
        &wanted.model_objects,
        ModelObjectDef::key,
    );
    for (old, new) in found.wanted {
        if differs(old, new, &[]) {
            b.add(
                Op::UpsertModelObject,
                target(new),
                json!({ "definition": new }),
            );
        }
    }
    for gone in found.gone {
        // An app's own object belongs to its pack: here it is one this
        // deployment changed, which is not this configuration's to remove.
        if gone.app == CUSTOMER_APP {
            b.remove(Op::RetireModelObject, target(gone));
        }
    }
}

/// What a generated changeset says about itself.
#[derive(Debug, Clone)]
pub struct Envelope<'a> {
    pub scope: &'a str,
    pub seq: i32,
    pub name: String,
    pub title: String,
    pub author: String,
    pub at: DateTime<Utc>,
}

/// The sealed `attome-changeset/v1` document of `operations` on the project
/// layer, needing what `wanted` needs.
pub fn seal(
    envelope: &Envelope<'_>,
    wanted: &Requires,
    operations: Vec<Value>,
) -> Result<Value, String> {
    let (major, minor, patch) = parse_version(&wanted.platform_version).ok_or_else(|| {
        format!(
            "requires.platform_version: \"{}\" is not >=MAJOR.MINOR.PATCH",
            wanted.platform_version
        )
    })?;
    let mut requires = json!({ "platform": format!(">={major}.{minor}.{patch}") });
    if !wanted.modules.is_empty() {
        requires["modules"] = json!(wanted.modules);
    }
    let at = envelope.at.to_rfc3339_opts(SecondsFormat::Secs, true);
    let mut document = json!({
        "format": super::FORMAT,
        "id": Uuid::now_v7().to_string(),
        "layer": "project",
        "scope": envelope.scope,
        "seq": envelope.seq,
        "name": envelope.name,
        "title": envelope.title,
        "requires": requires,
        "author": envelope.author,
        "opened_at": at,
        "closed_at": at,
        "operations": operations,
    });
    document["checksum"] = json!(jcs::document_checksum(&document)?);
    Ok(document)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::changeset::plan::parse_document;

    fn bundle(value: Value) -> Bundle {
        let mut whole = json!({
            "format": BUNDLE_FORMAT,
            "requires": { "platform_version": ">=0.1.0", "schema_version": 1, "modules": ["core"] },
        });
        for (key, part) in value.as_object().expect("an object") {
            whole[key] = part.clone();
        }
        parse_bundle(whole.to_string().as_bytes()).expect("a bundle")
    }

    fn entity(name: &str, fields: &Value) -> Value {
        json!({ "logicalname": name, "display_name": name, "attributes": fields })
    }

    fn field(name: &str, kind: &str) -> Value {
        json!({ "logicalname": name, "display_name": name, "field_type": kind })
    }

    fn names(difference: &Difference) -> Vec<&str> {
        difference
            .operations
            .iter()
            .filter_map(|op| op["op"].as_str())
            .collect()
    }

    #[test]
    fn equal_configurations_have_no_difference() {
        let one = bundle(json!({
            "entities": [entity("deal", &json!([field("title", "text")]))],
            "queries": [{ "entity": "deal", "name": "All", "sql": "SELECT 1" }],
        }));
        let mut other = one.clone();
        // The stored form of the omitted column list.
        other.queries[0].table_definition = Some("[]".into());
        let found = difference(&one, &other, true);
        assert!(found.operations.is_empty(), "{:?}", found.operations);
        assert!(found.kept.is_empty());
    }

    #[test]
    fn a_data_domain_comes_after_the_one_it_sits_under() {
        let wanted = bundle(json!({ "data_domains": [
            { "name": "Accounts", "parent": "Customer" },
            { "name": "Customer", "parent": "People" },
            { "name": "Loop", "parent": "Loop" },
            { "name": "People" },
        ] }));
        let found = difference(&bundle(json!({})), &wanted, true);
        let order: Vec<&str> = found
            .operations
            .iter()
            .filter_map(|op| op["target"]["domain"].as_str())
            .collect();
        assert_eq!(order, ["People", "Customer", "Accounts", "Loop"]);
        assert!(difference(&wanted, &wanted, true).operations.is_empty());
    }

    #[test]
    fn additions_come_in_the_order_they_need_each_other() {
        let mut deal = entity(
            "deal",
            &json!([
                { "logicalname": "account", "display_name": "Account", "field_type": "lookup",
                  "lookup_entity": "account" },
                field("code", "text"),
            ]),
        );
        deal["business_key"] = json!(["code"]);
        let wanted = bundle(json!({
            "entities": [deal, entity("account", &json!([]))],
            "sidebar": [{ "path": ["Sales", "Deals"] }, { "path": ["Sales"], "is_container": true }],
            "roles": [{ "name": "Seller", "privileges": [{ "privilege": "deal.read" }] }],
            "privileges": [{ "key": "deal.read", "name": "Read deals" }],
            "model_objects": [{ "kind": "form", "app": "customer", "name": "Deal",
                                 "schema_version": 1, "doc": { "entity": "@entity:deal" } }],
        }));
        let found = difference(&bundle(json!({})), &wanted, false);
        assert_eq!(
            names(&found),
            [
                "ensure_privilege",
                "create_entity",
                "create_entity",
                "add_field",
                "add_field",
                "update_entity",
                "upsert_sidebar_item",
                "upsert_sidebar_item",
                "upsert_role",
                "grant_role_privilege",
                "upsert_model_object",
            ]
        );
        assert_eq!(found.operations[3]["target"]["field"], "code");
        assert_eq!(
            found.operations[5]["args"]["changed"],
            json!(["business_key"])
        );
        assert_eq!(found.operations[6]["target"]["path"], "Sales");
        assert!(found.kept.is_empty());
    }

    #[test]
    fn only_what_changed_is_named() {
        let live = bundle(json!({
            "entities": [entity("deal", &json!([field("title", "text"), field("note", "text")]))],
        }));
        let mut wanted = live.clone();
        wanted.entities[0].attributes[0].display_name = "Notes".into();
        let found = difference(&live, &wanted, false);
        assert_eq!(names(&found), ["update_field"]);
        assert_eq!(
            found.operations[0]["target"],
            json!({ "entity": "deal", "field": "note" })
        );
        assert_eq!(
            found.operations[0]["args"]["changed"],
            json!(["display_name"])
        );
    }

    #[test]
    fn removals_need_permission_and_run_from_the_top_down() {
        let live = bundle(json!({
            "entities": [entity("deal", &json!([field("title", "text")])),
                         entity("old", &json!([field("x", "text")]))],
            "queries": [{ "entity": "old", "name": "All", "sql": "SELECT 1" }],
            "views": [{ "entity": "old", "name": "All", "query": { "entity": "old", "name": "All" } }],
            "sidebar": [{ "path": ["Old"], "is_container": true }, { "path": ["Old", "List"] }],
            "roles": [{ "name": "Gone" }],
            "model_objects": [
                { "kind": "form", "app": "customer", "name": "Old", "schema_version": 1, "doc": {} },
                { "kind": "form", "app": "sales", "name": "Theirs", "schema_version": 1, "doc": {} },
            ],
        }));
        let wanted = bundle(json!({ "entities": [entity("deal", &json!([]))] }));

        let kept = difference(&live, &wanted, false);
        assert!(kept.operations.is_empty());
        assert!(kept.kept.iter().any(|k| k.op == "retire_entity"));
        assert!(
            kept.kept
                .iter()
                .any(|k| k.op == "role" && k.reason == "not_removable")
        );

        let removed = difference(&live, &wanted, true);
        assert_eq!(
            names(&removed),
            [
                "retire_model_object",
                "retire_sidebar_item",
                "retire_sidebar_item",
                "retire_view",
                "retire_query",
                "retire_field",
                "retire_entity",
            ]
        );
        assert_eq!(removed.operations[1]["target"]["path"], "Old/List");
        assert_eq!(removed.kept.len(), 1, "a role has no removal");
    }

    #[test]
    fn a_partial_configuration_removes_nothing() {
        let live = bundle(json!({ "entities": [entity("deal", &json!([field("a", "text")]))] }));
        let wanted = bundle(json!({ "partial": true }));
        let found = difference(&live, &wanted, true);
        assert!(found.operations.is_empty() && found.kept.is_empty());
    }

    #[test]
    fn generated_dependency_rules_stay_out() {
        assert!(is_generated_rule("dep_019a2b3c_default"));
        assert!(!is_generated_rule("dep_total_check"));
        assert!(!is_generated_rule("deposit_required"));
    }

    #[test]
    fn a_sealed_document_passes_the_document_check() {
        let wanted = bundle(json!({
            "entities": [entity("deal", &json!([field("title", "text")]))],
        }));
        let found = difference(&bundle(json!({})), &wanted, false);
        let document = seal(
            &Envelope {
                scope: PROMOTION_SCOPE,
                seq: 1,
                name: "config-20261222-101500".into(),
                title: "Configuration".into(),
                author: "admin".into(),
                at: Utc::now(),
            },
            &wanted.requires,
            found.operations,
        )
        .expect("sealed");
        let parsed = parse_document(&document).expect("a valid document");
        assert_eq!(parsed.operations.len(), 2);
    }
}
