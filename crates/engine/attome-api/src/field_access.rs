//! What a caller may do with one attribute of a record, for the screens that
//! draw it. The entity schema and a form's plan give the same answer, and it
//! is the one the record routes enforce.

use attome_core::field_mask::ColumnAccess;
use attome_core::{AttrInfo, EngineState};
use attome_security::SecurityContextExt;
use attome_security::field_gate::{self, Surface};
use attome_server::security::SecurityContext;

/// Whether a caller sees an attribute, sees it masked, and may set it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FieldAccess {
    pub(crate) shown: bool,
    pub(crate) masked: bool,
    writable: bool,
}

impl FieldAccess {
    /// An attribute nothing restricts.
    pub(crate) const OPEN: Self = Self {
        shown: true,
        masked: false,
        writable: true,
    };

    pub(crate) fn of(
        state: &EngineState,
        ctx: &SecurityContext,
        entity: &str,
        attr: &AttrInfo,
        primary_name: Option<&str>,
    ) -> Self {
        // An engine sets it through its own routes (a lifecycle state), and
        // the record routes refuse it from everyone, administrators included;
        // or it works it out from other fields and replaces what is sent.
        let field = (entity.to_owned(), attr.logicalname.clone());
        let managed =
            state.engine_managed_fields.contains(&field) || state.derived_fields.contains(&field);
        Self::decide(ctx, entity, attr, primary_name, managed)
    }

    fn decide(
        ctx: &SecurityContext,
        entity: &str,
        attr: &AttrInfo,
        primary_name: Option<&str>,
        managed: bool,
    ) -> Self {
        let projection =
            field_gate::projection(ctx, entity, attr, primary_name, Surface::Interactive);
        Self {
            shown: !matches!(projection, ColumnAccess::Hidden),
            masked: matches!(projection, ColumnAccess::Masked(_)),
            writable: !managed
                && (!attr.requires_field_write_grant()
                    || ctx.has_field_write_grant(entity, &attr.logicalname)),
        }
    }

    /// A form shows the value and offers no box for it. A masked value counts:
    /// saving the form would write the mask over the real one.
    pub(crate) fn read_only(self) -> bool {
        self.masked || !self.writable
    }
}

#[cfg(test)]
#[allow(
    clippy::expect_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]
mod tests {
    use serde_json::json;
    use uuid::Uuid;

    use super::*;

    fn attr(sensitive: bool, write_restricted: bool) -> AttrInfo {
        serde_json::from_value(json!({
            "logicalname": "salary", "field_type_int": 16, "is_sensitive": sensitive,
            "is_write_restricted": write_restricted, "is_sortable": false, "is_filterable": false,
        }))
        .expect("an attribute")
    }

    fn person() -> SecurityContext {
        let mut ctx = SecurityContext::human(Uuid::now_v7(), Default::default());
        ctx.is_admin = false;
        ctx
    }

    fn access(ctx: &SecurityContext, attr: &AttrInfo, managed: bool) -> FieldAccess {
        FieldAccess::decide(ctx, "employee", attr, Some("name"), managed)
    }

    // regression: a form offered a box for a field its save was refused for.
    #[test]
    fn a_field_the_caller_may_not_change_is_read_only() {
        let mut ctx = person();
        assert_eq!(access(&ctx, &attr(false, false), false), FieldAccess::OPEN);
        let restricted = access(&ctx, &attr(false, true), false);
        assert!(restricted.shown && restricted.read_only());

        ctx.field_write_grants.insert("employee.salary".to_owned());
        assert!(!access(&ctx, &attr(false, true), false).read_only());
    }

    #[test]
    fn a_masked_value_is_never_offered_for_editing() {
        let mut ctx = person();
        ctx.field_write_grants.insert("employee.salary".to_owned());
        ctx.field_masks
            .insert("employee.salary".to_owned(), "full".to_owned());
        let masked = access(&ctx, &attr(true, false), false);
        assert!(masked.shown && masked.masked && masked.read_only());
    }

    #[test]
    fn what_an_engine_sets_is_read_only_for_administrators_too() {
        let mut ctx = person();
        ctx.is_admin = true;
        assert!(!access(&ctx, &attr(true, true), false).read_only());
        assert!(access(&ctx, &attr(false, false), true).read_only());
    }
}
