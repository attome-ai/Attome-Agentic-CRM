//! L5-T1: the lineage graph's columns and tables on a migrated database: a
//! link says since when it is there, a replaced one until when.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testkit::migrated_pool_or_skip;

#[tokio::test]
async fn lineage_columns_and_tables_exist() {
    let pool = migrated_pool_or_skip!(2);
    let has_column = async |table: &str, column: &str| -> bool {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns \
             WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2)",
        )
        .bind(table)
        .bind(column)
        .fetch_one(&pool)
        .await
        .expect("look up the column")
    };
    for (table, column) in [
        ("metadata_reference", "edge_kind"),
        ("metadata_reference", "confidence"),
        ("metadata_reference", "documented_by"),
        ("metadata_reference", "note"),
        ("metadata_reference", "created_at"),
        ("lineage_edge_history", "written_at"),
        ("lineage_edge_history", "replaced_at"),
    ] {
        assert!(has_column(table, column).await, "{table}.{column} exists");
    }
    // The graph has no version numbers any more, and one word for what a link
    // does.
    for (table, column) in [
        ("metadata_reference", "graph_version"),
        ("metadata_reference", "mode"),
        ("lineage_edge_history", "valid_from"),
        ("lineage_edge_history", "valid_to"),
    ] {
        assert!(!has_column(table, column).await, "{table}.{column} is gone");
    }
    for (table, expected) in [("lineage_system", true), ("lineage_version", false)] {
        let exists: bool = sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL")
            .bind(table)
            .fetch_one(&pool)
            .await
            .expect("look up the table");
        assert_eq!(exists, expected, "{table}");
    }
}
