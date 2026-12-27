-- The text that only a picture holds: a scanned page, a photo of a receipt.
--
-- Reading a file's text notes here each page that needs the deployment's
-- reading model (`inference.ocr`). A background job reads them one page at a
-- time, the newest upload first, and puts what it read into the file's
-- `document_text` (`attome_document::picture_text`). A deployment without such
-- a model keeps the pages until it has one.
--
-- `content_text` is what the model read, empty for a page without text and
-- null until it was read. `done_at` is when search got it. `tries` counts how
-- often `model` was asked. `try_after` is when the page may be taken: at first
-- the time of the upload, later once it was taken or failed.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS document_picture_page (
    file_key text NOT NULL,
    page integer NOT NULL CHECK (page > 0),
    format text NOT NULL,
    content_text text,
    done_at timestamp with time zone,
    model text,
    tries smallint NOT NULL DEFAULT 0,
    try_after timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (file_key, page)
);
CREATE INDEX IF NOT EXISTS document_picture_page_waiting_idx
    ON document_picture_page (try_after DESC, page) WHERE done_at IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON document_picture_page TO attome_runtime;
GRANT SELECT ON document_picture_page TO attome_readonly;

-- Which version of the file readers each clean file was read with
-- (`attome_document::text_extract::READER_VERSION`). Files below the current
-- one are read again in the background, so a better reader reaches files that
-- were stored before it. One that could not be read (`text_tries` times so far)
-- waits until `text_try_after`.
ALTER TABLE upload_session
    ADD COLUMN IF NOT EXISTS text_version smallint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS text_tries smallint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS text_try_after timestamp with time zone;
CREATE INDEX IF NOT EXISTS upload_session_text_version_idx
    ON upload_session (text_version, id DESC) WHERE status = 'clean';
