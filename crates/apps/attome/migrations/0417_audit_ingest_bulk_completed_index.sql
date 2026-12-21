-- AA2-T1: a bulk job writes its BulkCompleted audit event once, and checks
-- first whether one is already waiting in audit_ingest
-- (attome_audit::bulk::write_bulk_completed_once). That check read every
-- ingest row's JSON payload: 2.5 s in scale run 50782913359. This partial
-- index holds only the BulkCompleted rows, keyed the way the check asks.
CREATE INDEX IF NOT EXISTS audit_ingest_bulk_completed_idx
    ON audit_ingest USING btree (((payload -> 'event') ->> 'batch_id'))
    WHERE ((payload -> 'event') ->> 'operation') = 'BulkCompleted';
