//! L5-T1: the lineage graph's columns and tables on a migrated database: a
//! link says since when it is there, a replaced one until when. And what
//! nothing fills any more, there and in two other places: it stays for a return
//! to the release before, until the contract step takes it away.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testkit::migrated_pool_or_skip;
use sqlx::PgConnection;

/// The columns the graph is written to and read from.
const GRAPH: [(&str, &str); 7] = [
    ("metadata_reference", "edge_kind"),
    ("metadata_reference", "confidence"),
    ("metadata_reference", "documented_by"),
    ("metadata_reference", "note"),
    ("metadata_reference", "created_at"),
    ("lineage_edge_history", "written_at"),
    ("lineage_edge_history", "replaced_at"),
];

/// The columns nothing fills: the graph's version numbers and its second word
/// for what a link does, the two people of a data domain, and a crawled
/// source's chosen pages, audience and counters.
const UNFILLED: [(&str, &str); 10] = [
    ("metadata_reference", "graph_version"),
    ("metadata_reference", "mode"),
    ("lineage_edge_history", "valid_from"),
    ("lineage_edge_history", "valid_to"),
    ("data_domain", "steward_ref"),
    ("data_domain", "deputy_ref"),
    ("webcrawl_page", "is_selected"),
    ("webcrawl_target", "audience"),
    ("webcrawl_target", "pages_found"),
    ("webcrawl_target", "pages_imported"),
];

/// Whether a row may leave `column` out; `None` when the table has none of
/// that name.
async fn may_be_left_out(conn: &mut PgConnection, table: &str, column: &str) -> Option<bool> {
    sqlx::query_scalar(
        "SELECT is_nullable = 'YES' OR column_default IS NOT NULL \
           FROM information_schema.columns \
          WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2",
    )
    .bind(table)
    .bind(column)
    .fetch_optional(conn)
    .await
    .expect("look up the column")
}

async fn has_table(conn: &mut PgConnection, table: &str) -> bool {
    sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL")
        .bind(table)
        .fetch_one(conn)
        .await
        .expect("look up the table")
}

#[tokio::test]
async fn lineage_columns_and_tables_exist() {
    let pool = migrated_pool_or_skip!(2);
    let mut conn = pool.acquire().await.expect("a connection");
    for (table, column) in GRAPH {
        let found = may_be_left_out(&mut conn, table, column).await;
        assert!(found.is_some(), "{table}.{column} exists");
    }
    assert!(has_table(&mut conn, "lineage_system").await);
}

#[tokio::test]
async fn the_contract_step_takes_away_what_nothing_fills() {
    let pool = migrated_pool_or_skip!(2);
    let mut tx = attome_db::tx::begin(&pool).await.expect("begin");
    for (table, column) in UNFILLED {
        let found = may_be_left_out(&mut tx, table, column).await;
        assert_eq!(found, Some(true), "a row may leave {table}.{column} out");
    }
    assert!(has_table(&mut tx, "lineage_version").await);

    sqlx::raw_sql(include_str!(
        "../contract/0436_contract_drop_unfilled_columns.sql"
    ))
    .execute(&mut *tx)
    .await
    .expect("run the contract step");

    for (table, column) in UNFILLED {
        let found = may_be_left_out(&mut tx, table, column).await;
        assert_eq!(found, None, "{table}.{column} is gone");
    }
    assert!(!has_table(&mut tx, "lineage_version").await);
    for (table, column) in GRAPH {
        let found = may_be_left_out(&mut tx, table, column).await;
        assert!(found.is_some(), "{table}.{column} stays");
    }
    tx.rollback().await.expect("roll back");
}
