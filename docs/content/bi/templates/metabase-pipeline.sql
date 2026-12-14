-- Attome pipeline starter (P12-T1) for Metabase, Superset or any SQL tool
-- connected through the SQL gateway (docs/sql-gateway.md).
-- Paste it into a native SQL question. It runs as the gateway user's API
-- key, so it returns only the opportunities and accounts that person may
-- read. One SELECT only: the gateway refuses anything else.
SELECT
    o.stage,
    date_trunc('month', o.close_date)::date AS close_month,
    count(*) AS deals,
    sum(o.amount) AS amount
FROM opportunity o
LEFT JOIN account a ON a.id = o.account_ref
WHERE o.close_date >= date_trunc('year', now()) - interval '1 year'
GROUP BY o.stage, date_trunc('month', o.close_date)::date
ORDER BY close_month, o.stage
