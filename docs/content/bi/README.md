# Reporting tools (BI)

Attome's records reach a BI tool through the read-only OData feed (`/api/v1/odata`, see
[the OData feed](../../odata.md)). The feed answers as the person whose API key the report uses:
entities they cannot read are missing, records outside their record-level access never appear,
and sensitive attributes they may not read are neither listed nor returned. A shared report shows
each viewer what its key's person may see, so give a report the key of a person whose access fits
its audience, never an administrator's.

## Power BI and Excel

1. The report's person creates an API key for it (`POST /api/v1/auth/api-keys`); the key acts
   as them, limited to the scopes it is given, and its secret is shown once.
2. In Power BI choose **Get data → Blank query** (Excel: **Data → Get Data → From Other Sources →
   Blank Query**), open **Advanced Editor** and paste
   [`templates/attome-pipeline.pq`](templates/attome-pipeline.pq).
3. Set `BaseUrl` to the deployment's address and `ApiKey` to `<public-key>:<secret>`; in Power BI,
   make both parameters (**Manage parameters**) so the key is not kept in the report file.
4. Load. The starter gives one table of opportunities (CRM pack) with their account's name, typed
   amounts and a `close_month` column, ready for a pipeline-by-stage or a won-by-month chart.

Refreshing re-reads the feed. Pages of 200 records follow `@odata.nextLink`; `$filter` and
`$select` are pushed to the server when Power Query folds them (filter on a column before
expanding, as the starter does). `$expand` and `$apply` are refused, so joins and grouping happen
in Power Query, as in the starter.

Scheduled refresh in the Power BI service needs the deployment's address reachable from it (or an
on-premises data gateway inside the customer's network) and the key stored as the data source's
credential (**Anonymous** authentication with the `Authorization` header from the query).

## Metabase, Superset and other SQL tools

SQL tools connect through the [SQL gateway](../../sql-gateway.md), never to the database itself: a
direct database connection would bypass record-level access. The gateway signs in with an API key
and runs every query as that key's person, with the same access as the API. It is off by default
and is switched on only after the owner's security review, behind a TLS-terminating proxy.

1. The report's person creates an API key for it and holds `attome_report.author_sql` (the
   privilege SQL reports need).
2. In Metabase choose **Admin → Databases → Add database → PostgreSQL**: the host and port of the
   gateway's TLS proxy, any database name, user name = the key's public part, password = its
   secret. In the database's scheduling options, turn the automatic syncs and scans off: the
   gateway does not answer the catalog queries (`pg_catalog`, `information_schema`) a tool uses to
   list tables yet, so the table browser stays empty.
3. Create a **native SQL question** and paste
   [`templates/metabase-pipeline.sql`](templates/metabase-pipeline.sql): deals and amount by
   stage and close month over the last two calendar years, ready for a stacked bar chart.
4. Every value comes back as text: in the question's column settings set `amount` and `deals` to
   numbers and `close_month` to a date before charting.

Each query is one `SELECT`, read only, at most 10 seconds and 1,000 rows, and is audited as
`sql_gateway.query` (the SQL's hash, never its text). Bound parameters (`$1`) are refused, so a
question whose variables (`{{...}}`) Metabase sends as bound parameters fails: write the values
into the SQL instead.
