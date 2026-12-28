-- The records a person or a team is kept from, whatever else lets them in
-- (`record_share.capability` 2). A search reads them for the person who asks
-- (`PolymorphicVisibility::parts`), and there are next to none of them among
-- all the shares, which are otherwise read to find that out.
--
-- A plain CREATE INDEX holds back new shares while it reads the table once.
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS record_share_denied_idx ON record_share (principal_id)
    WHERE capability = 2;
