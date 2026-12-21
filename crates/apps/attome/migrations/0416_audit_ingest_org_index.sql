-- AA2-T1: the audit chainer asks every poll which organizations have rows
-- waiting (chainer::pending_organizations), and the lag check counts each
-- one's rows after its last batch. With no index leading on
-- organization_ref both read the whole of audit_ingest: 1.5 s a poll in
-- scale run 50782913359, alongside the writes it was chaining.
CREATE INDEX IF NOT EXISTS audit_ingest_org_id_idx
    ON audit_ingest USING btree (organization_ref, id);
