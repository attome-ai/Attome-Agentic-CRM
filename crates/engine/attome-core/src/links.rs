//! The web app's addresses, for everything the server links to: notifications,
//! answers, menus and reports. One place, so a link and the page it names
//! cannot drift apart; `web/projects/xrm/core/entity/data/entity-url.utils.ts`
//! is the same rule on the other side.

use std::fmt::Display;

/// Where one record opens. Pure.
pub fn record(entity: &str, id: impl Display) -> String {
    format!("/xrm/entity/{entity}/form?id={id}")
}

/// Where the list of a record type opens. Pure.
pub fn records(entity: &str) -> String {
    format!("/xrm/entity/{entity}/list")
}

/// Where a new record of a type is written. Pure.
pub fn new_record(entity: &str) -> String {
    format!("/xrm/entity/{entity}/form")
}

/// Where a dashboard opens. Pure.
pub fn dashboard(id: impl Display) -> String {
    format!("/xrm/dashboard/view?id={id}")
}

/// Where a custom page opens. Pure.
pub fn page(id: impl Display) -> String {
    format!("/xrm/pages/{id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_and_its_list_have_one_address_each() {
        let id = uuid::Uuid::nil();
        assert_eq!(
            record("lead", id),
            "/xrm/entity/lead/form?id=00000000-0000-0000-0000-000000000000"
        );
        assert_eq!(records("lead"), "/xrm/entity/lead/list");
        assert_eq!(new_record("lead"), "/xrm/entity/lead/form");
    }

    #[test]
    fn a_dashboard_and_a_page_open_where_the_web_app_has_them() {
        assert_eq!(dashboard(7), "/xrm/dashboard/view?id=7");
        assert_eq!(page(7), "/xrm/pages/7");
    }
}
