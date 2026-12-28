//! K1-T4: the text of stored files, for global search and for whatever else
//! reads what a file says.
//!
//! Once an upload's scan clears it (K2), `EngineJob::DocumentTextExtract`
//! reads the stored file into `document_text`, keyed by the file's storage
//! key. The search projection of an `attome_document`
//! (`attome_search::corpus::project_record`) appends the text of the file it
//! names, so a document is found by its contents with exactly the
//! permissions of the document record itself; nothing here decides who may
//! see it.
//!
//! **Formats.** Plain text; CSV, Word and Excel ([`crate::office_text`]); PDF
//! ([`crate::pdf`]); email (`.eml`: its subject, people, date, attachment
//! names and body, read with `mail-parser`). All of it is pure Rust. What
//! only a picture shows (a scanned page, a photo of a receipt) is read by the
//! deployment's own model, later and a page at a time
//! ([`crate::picture_text`]); [`process`] notes which pages need it.
//!
//! **Shape.** Pages are separated by [`PAGE_BREAK`] (a form feed), so search
//! can open a passage at its page ([`pages`]); every sheet of a workbook is
//! one. Paragraphs have an empty line between them. A table keeps each row on
//! a line, its cells separated by [`crate::pdf::CELL`].
//!
//! **Ordering.** The text is committed first, then every live document
//! naming the file is re-announced on the change feed. A document created
//! before that announcement is re-indexed by it; one created after is
//! projected with the text already present. Either way it ends up indexed.
//!
//! **Limits.** Files over [`MAX_FILE_BYTES`] are skipped, a ZIP member
//! inflates to at most [`MAX_INFLATED_BYTES`], and the stored text is cut at
//! [`MAX_TEXT_CHARS`]. What a PDF may cost is limited in [`crate::pdf`].
//!
//! **Reading again.** [`READER_VERSION`] rises when files are read
//! differently. [`read_again`] then reads the stored ones again in the
//! background, and any file whose own job was lost.

use std::io::Read;
use std::time::{Duration, Instant};

use attome_core::EngineState;
use attome_db::DbPool;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use object_store::{ObjectStoreExt, path::Path as ObjectPath};
use uuid::Uuid;

use crate::import_reader::decode_text;
use crate::office_text::{csv_text, docx_text, xlsx_text};
use crate::pdf::{self, CELL};

/// The largest file whose text is extracted.
pub const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;
/// The most one ZIP member may inflate to.
pub const MAX_INFLATED_BYTES: u64 = 64 * 1024 * 1024;
/// The most text kept per file.
pub const MAX_TEXT_CHARS: usize = 1_000_000;
/// A25-T6: separates the pages of extracted text.
pub const PAGE_BREAK: char = '\u{c}';
/// Which reader a file was read with (`upload_session.text_version`).
pub const READER_VERSION: i16 = 1;
/// How long one run of [`read_again`] starts new files.
const RUN_TIME: Duration = Duration::from_secs(45);
/// How often a file is tried with one version of the readers.
const MAX_TRIES: i16 = 5;
/// How many files, or pages of them, may fail one after the other before a run
/// ends.
pub(crate) const MAX_FAILURES: u32 = 3;

/// The formats text is extracted from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextFormat {
    Plain,
    Csv,
    Docx,
    Pdf,
    /// A25-T6.
    Xlsx,
    /// A25-T6: an RFC 822 message (`.eml`).
    Email,
    /// A PNG, JPEG or WebP: a scan or a photo of a page.
    Picture,
}

impl TextFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Plain => "text",
            Self::Csv => "csv",
            Self::Docx => "docx",
            Self::Pdf => "pdf",
            Self::Xlsx => "xlsx",
            Self::Email => "email",
            Self::Picture => "picture",
        }
    }
}

/// What a file says.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileText {
    /// Its text, pages separated by [`PAGE_BREAK`].
    pub text: String,
    /// The pages, from 1, with text that only their picture holds.
    pub pictures: Vec<i32>,
}

/// The pages of extracted text, first page first; text without page breaks
/// is one page. Pure.
pub fn pages(text: &str) -> Vec<&str> {
    text.split(PAGE_BREAK).collect()
}

/// The format of a file, from its sniffed content type first and its name
/// second; `None` for anything else. Pure.
pub fn format_of(content_type: &str, filename: &str) -> Option<TextFormat> {
    let content_type = content_type.split(';').next().unwrap_or_default().trim();
    let extension = filename
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    // Both sniff as plain text. Read raw, the encoded parts of a message are
    // noise and the rows of a table lose their columns.
    match (content_type, extension.as_str()) {
        (_, "eml") => return Some(TextFormat::Email),
        ("text/plain", "csv" | "tsv") => return Some(TextFormat::Csv),
        _ => {}
    }
    match content_type {
        "application/pdf" => return Some(TextFormat::Pdf),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
            return Some(TextFormat::Docx);
        }
        "text/plain" | "text/markdown" => return Some(TextFormat::Plain),
        "text/csv" | "text/tab-separated-values" => return Some(TextFormat::Csv),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => {
            return Some(TextFormat::Xlsx);
        }
        "message/rfc822" => return Some(TextFormat::Email),
        "image/png" | "image/jpeg" | "image/webp" => return Some(TextFormat::Picture),
        _ => {}
    }
    match extension.as_str() {
        "pdf" => Some(TextFormat::Pdf),
        "docx" => Some(TextFormat::Docx),
        "xlsx" => Some(TextFormat::Xlsx),
        "txt" | "md" => Some(TextFormat::Plain),
        "csv" | "tsv" => Some(TextFormat::Csv),
        "png" | "jpg" | "jpeg" | "webp" => Some(TextFormat::Picture),
        _ => None,
    }
}

/// Reads a file. Blocks its thread, for a PDF up to a minute: call it from
/// `spawn_blocking`. Pure.
pub fn read(format: TextFormat, bytes: Vec<u8>) -> FileText {
    let mut pictures = Vec::new();
    let text = match format {
        TextFormat::Plain => decode_text(&bytes, None),
        TextFormat::Csv => csv_text(&bytes),
        TextFormat::Docx => docx_text(&bytes).unwrap_or_default(),
        TextFormat::Xlsx => xlsx_text(&bytes).unwrap_or_default(),
        TextFormat::Email => email_text(&bytes).unwrap_or_default(),
        TextFormat::Pdf => match pdf::read(bytes) {
            Ok(pages) => {
                for (number, page) in (1..).zip(&pages) {
                    if page.needs_ocr {
                        pictures.push(number);
                    }
                }
                let pages: Vec<&str> = pages.iter().map(|p| p.text.as_str()).collect();
                pages.join(&PAGE_BREAK.to_string())
            }
            Err(e) => {
                tracing::info!(reason = %e, "document text: a PDF could not be read");
                String::new()
            }
        },
        TextFormat::Picture => {
            pictures.push(1);
            String::new()
        }
    };
    FileText {
        text: truncate_chars(&tidy_pages(&text), MAX_TEXT_CHARS),
        pictures,
    }
}

/// The text of a file, or `None` when it holds none that can be read without
/// the model. Blocks like [`read`]. Pure.
pub fn extract(format: TextFormat, bytes: Vec<u8>) -> Option<String> {
    Some(read(format, bytes).text).filter(|text| !text.is_empty())
}

/// [`tidy`] on each page, keeping empty pages inside the text (so later
/// page numbers stay right) and dropping the empty ones at its end; empty
/// when no page holds text.
fn tidy_pages(text: &str) -> String {
    let pages: Vec<String> = text.split(PAGE_BREAK).map(tidy).collect();
    let joined = pages.join(&PAGE_BREAK.to_string());
    joined.trim_end_matches(PAGE_BREAK).to_owned()
}

/// Lines with single spaces and no control characters (a NUL cannot be
/// stored), and one empty line where there were any: between paragraphs.
pub(crate) fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut paragraph = false;
    for line in text.lines() {
        let mut started = false;
        for word in line.split_whitespace() {
            let word: String = word.chars().filter(|c| !c.is_control()).collect();
            if word.is_empty() {
                continue;
            }
            if started {
                out.push(' ');
            } else if !out.is_empty() {
                out.push_str(if paragraph { "\n\n" } else { "\n" });
            }
            started = true;
            out.push_str(&word);
        }
        paragraph = !started;
    }
    out
}

/// The text of a file with the pages read from their picture in their places.
/// A page keeps the file's own text when the model read far less: a stamp on
/// a page of text, say. Pure.
pub(crate) fn with_pictures(text: &str, read: &[(i32, String)]) -> String {
    let letters = |text: &str| text.chars().filter(|c| c.is_alphanumeric()).count();
    let mut all = pages(text);
    for (page, picture) in read {
        let Some(at) = usize::try_from(*page).ok().and_then(|p| p.checked_sub(1)) else {
            continue;
        };
        if all.len() <= at {
            all.resize(at + 1, "");
        }
        if letters(picture) * 3 >= letters(all[at]) {
            all[at] = picture;
        }
    }
    let joined = all.join(&PAGE_BREAK.to_string());
    truncate_chars(joined.trim_end_matches(PAGE_BREAK), MAX_TEXT_CHARS)
}

fn truncate_chars(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => text[..end].to_owned(),
        None => text.to_owned(),
    }
}

pub(crate) fn u16_at(b: &[u8], at: usize) -> Option<usize> {
    b.get(at..at + 2)
        .map(|s| usize::from(u16::from_le_bytes([s[0], s[1]])))
}

pub(crate) fn u32_at(b: &[u8], at: usize) -> Option<usize> {
    b.get(at..at + 4)
        .and_then(|s| usize::try_from(u32::from_le_bytes([s[0], s[1], s[2], s[3]])).ok())
}

/// One member of a ZIP archive, inflated. Stored and deflated members only;
/// anything else (encrypted, ZIP64, other methods) is `None`. Pure.
pub fn zip_member(archive: &[u8], name: &str) -> Option<Vec<u8>> {
    // End of central directory: the last `PK\x05\x06` within the final
    // 64 KiB (its comment is at most 65,535 bytes).
    let floor = archive.len().saturating_sub(22 + 65_535);
    let eocd = (floor..=archive.len().saturating_sub(22))
        .rev()
        .find(|&i| archive.get(i..i + 4) == Some(b"PK\x05\x06"))?;
    let entries = u16_at(archive, eocd + 10)?;
    let mut at = u32_at(archive, eocd + 16)?;
    for _ in 0..entries {
        if archive.get(at..at + 4) != Some(b"PK\x01\x02") {
            return None;
        }
        let method = u16_at(archive, at + 10)?;
        let compressed = u32_at(archive, at + 20)?;
        let name_len = u16_at(archive, at + 28)?;
        let extra_len = u16_at(archive, at + 30)?;
        let comment_len = u16_at(archive, at + 32)?;
        let local = u32_at(archive, at + 42)?;
        let member = archive.get(at + 46..at + 46 + name_len)?;
        if member == name.as_bytes() {
            if archive.get(local..local + 4) != Some(b"PK\x03\x04") {
                return None;
            }
            let data_at = local + 30 + u16_at(archive, local + 26)? + u16_at(archive, local + 28)?;
            let data = archive.get(data_at..data_at.checked_add(compressed)?)?;
            return match method {
                0 => Some(data.to_vec()),
                8 => inflate(flate2::read::DeflateDecoder::new(data)),
                _ => None,
            };
        }
        at += 46 + name_len + extra_len + comment_len;
    }
    None
}

fn inflate(reader: impl Read) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    reader.take(MAX_INFLATED_BYTES).read_to_end(&mut out).ok()?;
    Some(out)
}

/// A25-T6: the text of an email: its subject, sender, recipients, date and
/// attachment names, a line each, then its body (an HTML-only body read as
/// text). `None` when it does not parse. Pure.
pub fn email_text(bytes: &[u8]) -> Option<String> {
    use mail_parser::MimeHeaders;
    let message = mail_parser::MessageParser::default().parse(bytes)?;
    let people = |list: Option<&mail_parser::Address>| -> String {
        list.map(|a| {
            a.iter()
                .map(|p| match (p.name(), p.address()) {
                    (Some(name), Some(address)) => format!("{name} <{address}>"),
                    (None, Some(address)) => address.to_owned(),
                    (Some(name), None) => name.to_owned(),
                    (None, None) => String::new(),
                })
                .filter(|p| !p.is_empty())
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
    };
    let attachments: Vec<String> = message
        .attachments()
        .filter_map(|part| part.attachment_name().map(str::to_owned))
        .collect();
    let mut lines: Vec<String> = Vec::new();
    for (label, value) in [
        ("Subject", message.subject().unwrap_or_default().to_owned()),
        ("From", people(message.from())),
        ("To", people(message.to())),
        ("Cc", people(message.cc())),
        (
            "Date",
            message.date().map(|d| d.to_rfc3339()).unwrap_or_default(),
        ),
        ("Attachments", attachments.join(", ")),
    ] {
        if !value.trim().is_empty() {
            lines.push(format!("{label}: {value}"));
        }
    }
    if let Some(body) = message.body_text(0) {
        lines.push(String::new());
        lines.push(body.into_owned());
    }
    Some(lines.join("\n"))
}

/// HTML with its tags dropped and the common entities read; a block tag
/// (paragraph, heading, list item, row, line break, division) ends a line,
/// and the cells of a row stay on one line. Pure.
pub fn strip_tags(html: &str) -> String {
    const BLOCKS: &[&str] = &[
        "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "br", "table", "section",
    ];
    let mut out = String::with_capacity(html.len());
    let mut tag: Option<String> = None;
    // The cells of the row being read, and whether one of them is open.
    let (mut cells, mut in_cell) = (0usize, false);
    for c in html.chars() {
        match (&mut tag, c) {
            (None, '<') => tag = Some(String::new()),
            (Some(name), '>') => {
                let opens = !name.starts_with('/');
                let lower = name.trim_start_matches('/').to_ascii_lowercase();
                let word = lower
                    .split(|c: char| c.is_whitespace() || c == '/')
                    .next()
                    .unwrap_or_default();
                match word {
                    "td" | "th" => {
                        if opens && cells > 0 {
                            out.push_str(CELL);
                        }
                        cells += usize::from(opens);
                        in_cell = opens;
                    }
                    "tr" => {
                        if opens {
                            out.push('\n');
                        }
                        (cells, in_cell) = (0, false);
                    }
                    _ if BLOCKS.contains(&word) && !in_cell => out.push('\n'),
                    _ => out.push(' '),
                }
                tag = None;
            }
            (Some(name), c) => name.push(c),
            // The line breaks of the source are not those of the page.
            (None, '\n' | '\r') => out.push(' '),
            (None, c) => out.push(c),
        }
    }
    let out = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    tidy(&out)
}

/// The stored file at `key`: `None` when it is gone or larger than
/// [`MAX_FILE_BYTES`].
pub(crate) async fn stored_file(
    state: &EngineState,
    key: &str,
) -> Result<Option<Vec<u8>>, AppError> {
    let path = ObjectPath::parse(key)
        .map_err(|e| AppError::internal(format!("invalid stored file key: {e}")))?;
    let object = match state.base.storage.store().get(&path).await {
        Ok(object) => object,
        Err(object_store::Error::NotFound { .. }) => return Ok(None),
        Err(e) => return Err(AppError::internal(e)),
    };
    if object.meta.size > MAX_FILE_BYTES {
        tracing::info!(
            key,
            size = object.meta.size,
            "document text: file too large; not read"
        );
        return Ok(None);
    }
    let bytes = object.bytes().await.map_err(AppError::internal)?;
    Ok(Some(bytes.into()))
}

/// W1-T7: the text of a stored file: what the upload scan already extracted
/// into `document_text`, else the file read and extracted now, its format
/// from the key's extension (`.docx`, `.pdf`, `.txt`, or `.html`/`.htm`
/// with the tags dropped). `None` when the file is missing, too large or
/// holds no readable text. Reads no permission: the caller has checked that
/// the record naming the file is readable.
pub async fn stored_file_text(
    state: &EngineState,
    file_key: &str,
) -> Result<Option<String>, AppError> {
    let stored: Option<String> =
        sqlx::query_scalar("SELECT content_text FROM document_text WHERE file_key = $1")
            .bind(file_key)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    if stored.is_some() {
        return Ok(stored);
    }
    let lower = file_key.to_ascii_lowercase();
    let html = lower.ends_with(".html") || lower.ends_with(".htm");
    let format = if html {
        Some(TextFormat::Plain)
    } else {
        format_of("", &lower)
    };
    let Some(format) = format else {
        return Ok(None);
    };
    let Some(bytes) = stored_file(state, file_key).await? else {
        return Ok(None);
    };
    tokio::task::spawn_blocking(move || {
        let text = extract(format, bytes)?;
        Some(if html { strip_tags(&text) } else { text })
    })
    .await
    .map_err(AppError::internal)
}

/// Worker for `EngineJob::DocumentTextExtract`: reads a clean upload's file
/// into `document_text` and re-announces the documents that name it.
/// Idempotent; a file with no readable text, or too large, is skipped.
pub async fn process(state: &EngineState, session_id: Uuid) -> Result<(), AppError> {
    let db = &state.base.db;
    let upload: Option<Upload> = sqlx::query_as(
        "SELECT final_key, actual_content_type, declared_filename, entity_logicalname, \
                field_logicalname, created_at \
           FROM upload_session \
          WHERE id = $1 AND status = 'clean' AND final_key IS NOT NULL",
    )
    .bind(session_id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let Some(upload) = upload else {
        return Ok(());
    };
    let content_type = upload.actual_content_type.as_deref().unwrap_or_default();
    let reads_pictures = reads_pictures(state, &upload);
    let format = format_of(content_type, &upload.declared_filename)
        .filter(|format| *format != TextFormat::Picture || reads_pictures);
    if let Some(format) = format
        && let Some(bytes) = stored_file(state, &upload.final_key).await?
    {
        match tokio::task::spawn_blocking(move || read(format, bytes)).await {
            Ok(mut file) => {
                if !reads_pictures {
                    file.pictures.clear();
                }
                let pictures = file.pictures.len();
                let documents = store(db, &upload, format, file).await?;
                tracing::info!(%session_id, format = format.as_str(), pictures, documents, "document text read");
            }
            // It would break the reader again.
            Err(e) => {
                tracing::error!(%session_id, error = %e, "document text: a file broke the reader")
            }
        }
    }
    sqlx::query(
        "UPDATE upload_session SET text_version = $2, text_tries = 0, text_try_after = NULL \
          WHERE id = $1",
    )
    .bind(session_id)
    .bind(READER_VERSION)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Upload {
    final_key: String,
    actual_content_type: Option<String>,
    declared_filename: String,
    entity_logicalname: String,
    field_logicalname: String,
    created_at: DateTime<Utc>,
}

/// Whether a model is asked what the pictures of a file say. Not for the photo
/// of a person or of a product (a field for images), which is no page to read,
/// and not where search may never show the answer.
fn reads_pictures(state: &EngineState, upload: &Upload) -> bool {
    let (entity, field) = (&upload.entity_logicalname, &upload.field_logicalname);
    let registry = state.entities.load();
    let allows = |entity: &str, field: &str| {
        let attrs = registry.get(entity).map(|meta| &meta.attrs);
        let attr = attrs.and_then(|attrs| attrs.iter().find(|a| a.logicalname == field));
        attr.is_none_or(|attr| attr.allows_file_text())
    };
    !crate::files::is_image_field(state, entity, field)
        && allows(entity, field)
        && allows("attome_document", "file")
}

/// Stores what a file says, with what was read from its pictures before, and
/// announces it. Gives how many documents name it.
async fn store(
    db: &DbPool,
    upload: &Upload,
    format: TextFormat,
    file: FileText,
) -> Result<usize, AppError> {
    let key = &upload.final_key;
    let mut tx = attome_db::tx::begin(db).await?;
    sqlx::query("DELETE FROM document_picture_page WHERE file_key = $1 AND NOT page = ANY($2)")
        .bind(key)
        .bind(&file.pictures)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    sqlx::query(
        "INSERT INTO document_picture_page (file_key, page, format, try_after) \
         SELECT $1, page, $3, $4 FROM unnest($2::integer[]) AS page ON CONFLICT DO NOTHING",
    )
    .bind(key)
    .bind(&file.pictures)
    .bind(format.as_str())
    .bind(upload.created_at)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let read = lock_pictures(&mut tx, key).await?;
    let text = with_pictures(&file.text, &read);
    save_text(&mut tx, key, format.as_str(), &text).await?;
    attome_db::tx::commit(tx).await?;

    // After the text is committed (see the module doc's ordering).
    let mut tx = attome_db::tx::begin(db).await?;
    let documents = announce(&mut tx, key).await?;
    attome_db::tx::commit(tx).await?;
    Ok(documents)
}

/// The text read so far from the pictures of a file. Holds them until the
/// transaction ends: whoever changes the file's text takes them first, so two
/// changes at once cannot lose one.
pub(crate) async fn lock_pictures(
    tx: &mut attome_db::Tx<'_>,
    key: &str,
) -> Result<Vec<(i32, String)>, AppError> {
    let pages: Vec<(i32, Option<String>)> = sqlx::query_as(
        "SELECT page, content_text FROM document_picture_page \
          WHERE file_key = $1 ORDER BY page FOR UPDATE",
    )
    .bind(key)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let read = pages
        .into_iter()
        .filter_map(|(page, text)| Some((page, text?)));
    Ok(read.collect())
}

/// Stores the text of a file; without any text, no row.
pub(crate) async fn save_text(
    tx: &mut attome_db::Tx<'_>,
    key: &str,
    format: &str,
    text: &str,
) -> Result<(), AppError> {
    let query = if text.is_empty() {
        sqlx::query("DELETE FROM document_text WHERE file_key = $1").bind(key)
    } else {
        sqlx::query(
            "INSERT INTO document_text (file_key, format, content_text) VALUES ($1, $2, $3) \
             ON CONFLICT (file_key) DO UPDATE \
                SET format = EXCLUDED.format, content_text = EXCLUDED.content_text, \
                    extracted_at = NOW()",
        )
        .bind(key)
        .bind(format)
        .bind(text)
    };
    query.execute(&mut **tx).await.map_err(AppError::internal)?;
    Ok(())
}

/// Announces the documents that name a file, so that search takes its text
/// again. Gives how many there are.
pub(crate) async fn announce(tx: &mut attome_db::Tx<'_>, key: &str) -> Result<usize, AppError> {
    let documents: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM attome_document WHERE file = $1 AND is_active = true")
            .bind(key)
            .fetch_all(&mut **tx)
            .await
            .map_err(AppError::internal)?;
    for id in &documents {
        attome_core::change_feed::emit_tx(
            tx,
            "attome_document",
            *id,
            attome_core::ChangeOperation::Update,
        )
        .await?;
    }
    Ok(documents.len())
}

/// Worker for the repeating job `document_text_read_again`: reads, the newest
/// first, the clean files that no reader of this version has read. Gives how
/// many it read; what is left waits for the next run.
///
/// A file that cannot be read does not hold up the others: it waits longer and
/// longer for its next try ([`claim`]). One that takes the server down with it
/// runs out of them; one the store does not give never does.
pub async fn read_again(state: &EngineState) -> Result<u32, AppError> {
    let until = Instant::now() + RUN_TIME;
    let (mut read, mut failures) = (0, 0);
    while Instant::now() < until && failures < MAX_FAILURES {
        let Some(session_id) = claim(&state.base.db).await? else {
            break;
        };
        match process(state, session_id).await {
            Ok(()) => {
                read += 1;
                failures = 0;
            }
            Err(error) => {
                tracing::warn!(%session_id, ?error, "document text: a stored file was not read");
                keep_waiting(&state.base.db, session_id).await?;
                failures += 1;
            }
        }
    }
    Ok(read)
}

/// Takes the next file and counts a try before it starts. The next one is due
/// after ten minutes, then after four times as long each time; the
/// [`MAX_TRIES`]th, half a day after the first, is the last with this version of
/// the readers. A file promoted less than ten minutes ago still has its own job.
///
/// The next file is looked for in the `WHERE`, once. In a `FROM`, PostgreSQL may
/// look for it again at every row of a small table, and take them all.
async fn claim(db: &DbPool) -> Result<Option<Uuid>, AppError> {
    sqlx::query_scalar(
        "UPDATE upload_session u \
            SET text_version = CASE WHEN u.text_tries + 1 < $2 THEN u.text_version ELSE $1 END, \
                text_tries = CASE WHEN u.text_tries + 1 < $2 THEN u.text_tries + 1 ELSE 0 END, \
                text_try_after = NOW() + INTERVAL '10 minutes' * power(4, u.text_tries) \
          WHERE u.id = (SELECT id FROM upload_session \
                         WHERE status = 'clean' AND text_version < $1 \
                           AND updated_at < NOW() - INTERVAL '10 minutes' \
                           AND (text_try_after IS NULL OR text_try_after <= NOW()) \
                         ORDER BY text_version, id DESC LIMIT 1 FOR UPDATE SKIP LOCKED) \
          RETURNING u.id",
    )
    .bind(READER_VERSION)
    .bind(MAX_TRIES)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)
}

/// After a failure that says nothing about the file, the next try is never its
/// last.
async fn keep_waiting(db: &DbPool, session_id: Uuid) -> Result<(), AppError> {
    sqlx::query("UPDATE upload_session SET text_tries = LEAST(text_tries, $2) WHERE id = $1")
        .bind(session_id)
        .bind(MAX_TRIES - 2)
        .execute(db)
        .await
        .map_err(AppError::internal)?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// A ZIP of `members` (name, data), stored or deflated.
    pub(crate) fn zip(members: &[(&str, &[u8])], deflate: bool) -> Vec<u8> {
        let mut out = Vec::new();
        let mut directory = Vec::new();
        for (name, data) in members {
            let (method, body) = if deflate {
                let mut e =
                    flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(data).unwrap();
                (8u16, e.finish().unwrap())
            } else {
                (0u16, data.to_vec())
            };
            // Method, time, date, CRC, sizes and name length, the same in both.
            let mut fields = Vec::new();
            fields.extend_from_slice(&method.to_le_bytes());
            fields.extend_from_slice(&[0; 8]);
            fields.extend_from_slice(&u32::try_from(body.len()).unwrap().to_le_bytes());
            fields.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
            fields.extend_from_slice(&u16::try_from(name.len()).unwrap().to_le_bytes());
            let at = u32::try_from(out.len()).unwrap();
            out.extend_from_slice(b"PK\x03\x04\x14\0\0\0");
            out.extend_from_slice(&fields);
            out.extend_from_slice(&[0, 0]);
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&body);
            directory.extend_from_slice(b"PK\x01\x02\x14\0\x14\0\0\0");
            directory.extend_from_slice(&fields);
            directory.extend_from_slice(&[0; 12]);
            directory.extend_from_slice(&at.to_le_bytes());
            directory.extend_from_slice(name.as_bytes());
        }
        let count = u16::try_from(members.len()).unwrap().to_le_bytes();
        let at = u32::try_from(out.len()).unwrap();
        out.extend_from_slice(&directory);
        out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
        out.extend_from_slice(&count);
        out.extend_from_slice(&count);
        out.extend_from_slice(&u32::try_from(directory.len()).unwrap().to_le_bytes());
        out.extend_from_slice(&at.to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out
    }

    #[test]
    fn document_text_reads_docx_paragraphs_stored_or_deflated() {
        let xml = r#"<?xml version="1.0"?><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Service</w:t></w:r><w:r><w:t xml:space="preserve"> agreement</w:t></w:r></w:p><w:p><w:r><w:t>Term &amp; renewal</w:t></w:r></w:p></w:body></w:document>"#;
        for deflate in [false, true] {
            let docx = zip(&[("word/document.xml", xml.as_bytes())], deflate);
            assert_eq!(
                extract(TextFormat::Docx, docx).as_deref(),
                Some("Service agreement\n\nTerm & renewal"),
                "deflate {deflate}"
            );
        }
        let other = zip(&[("word/other.xml", xml.as_bytes())], false);
        assert_eq!(extract(TextFormat::Docx, other), None);
        assert_eq!(extract(TextFormat::Docx, b"not a zip".to_vec()), None);
        assert_eq!(extract(TextFormat::Xlsx, b"not a zip".to_vec()), None);
    }

    #[test]
    fn document_text_keeps_pdf_pages_and_names_the_scanned_ones() {
        use crate::pdf::tests::{picture_page, simple_pdf, text_page};
        // A page with nothing on it keeps the next page's number.
        let file = read(
            TextFormat::Pdf,
            simple_pdf(&[
                text_page("Service agreement"),
                text_page(""),
                picture_page(),
                text_page("Renewal terms"),
            ]),
        );
        assert_eq!(
            pages(&file.text),
            ["Service agreement", "", "", "Renewal terms"]
        );
        assert_eq!(file.pictures, [3]);
        assert_eq!(
            read(TextFormat::Pdf, b"%PDF-1.4\n%%EOF".to_vec()),
            FileText::default()
        );
        // A picture is one page that only the model can read.
        assert_eq!(read(TextFormat::Picture, vec![1]).pictures, [1]);
    }

    #[test]
    fn what_was_read_from_a_picture_takes_the_place_of_its_page() {
        let read = |pages: &[(i32, &str)]| -> Vec<(i32, String)> {
            pages.iter().map(|(n, t)| (*n, (*t).to_owned())).collect()
        };
        assert_eq!(with_pictures("", &read(&[(1, "عقد إيجار")])), "عقد إيجار");
        assert_eq!(
            with_pictures("One\u{c}\u{c}Three", &read(&[(2, "Two"), (5, "Five")])),
            "One\u{c}Two\u{c}Three\u{c}\u{c}Five"
        );
        // The file says more than the model saw.
        let page = "All the terms of the agreement, as the file itself has them.";
        assert_eq!(with_pictures(page, &read(&[(1, "PAID")])), page);
        assert_eq!(with_pictures("Terms", &read(&[(1, "")])), "Terms");
        assert_eq!(with_pictures("One", &read(&[(0, "None")])), "One");
        assert_eq!(with_pictures("One", &[]), "One");
    }

    #[test]
    fn document_text_reads_email() {
        let eml = "From: Sara Ali <sara@example.com>\r\n\
            To: ops@example.com\r\n\
            Subject: Renewal quote\r\n\
            Date: Thu, 29 Oct 2026 10:00:00 +0300\r\n\
            Content-Type: text/plain; charset=utf-8\r\n\
            \r\n\
            Please find the revised price attached.\r\n";
        let text = extract(TextFormat::Email, eml.as_bytes().to_vec()).expect("text");
        assert!(text.starts_with("Subject: Renewal quote\n"), "{text}");
        assert!(text.contains("From: Sara Ali <sara@example.com>"), "{text}");
        assert!(text.contains("To: ops@example.com"), "{text}");
        assert!(
            text.ends_with("\n\nPlease find the revised price attached."),
            "{text}"
        );
        // A message is read as one even when it sniffs as plain text.
        assert_eq!(
            format_of("text/plain", "Quote.EML"),
            Some(TextFormat::Email)
        );
        assert_eq!(format_of("message/rfc822", "x"), Some(TextFormat::Email));
    }

    #[test]
    fn document_text_formats_and_limits() {
        for (content_type, name, format) in [
            ("application/pdf", "x.bin", Some(TextFormat::Pdf)),
            ("application/zip", "Contract.DOCX", Some(TextFormat::Docx)),
            (
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "a",
                Some(TextFormat::Xlsx),
            ),
            ("text/plain; charset=utf-8", "a", Some(TextFormat::Plain)),
            ("text/plain", "prices.csv", Some(TextFormat::Csv)),
            (
                "application/vnd.ms-excel",
                "prices.csv",
                Some(TextFormat::Csv),
            ),
            ("image/png", "scan", Some(TextFormat::Picture)),
            ("", "scan.JPG", Some(TextFormat::Picture)),
            ("image/gif", "a.gif", None),
            ("application/vnd.ms-excel", "old.xls", None),
        ] {
            assert_eq!(
                format_of(content_type, name),
                format,
                "{content_type} {name}"
            );
        }
        assert_eq!(
            extract(TextFormat::Plain, b"  a   b \n\n \r\n c\0d \ne".to_vec()).as_deref(),
            Some("a b\n\ncd\ne")
        );
        assert_eq!(extract(TextFormat::Plain, b"   \n ".to_vec()), None);
        assert_eq!(
            extract(TextFormat::Csv, b"Item,Price\nPump,12.5\n".to_vec()).as_deref(),
            Some("Item | Price\nPump | 12.5")
        );
        assert_eq!(truncate_chars("عقد خدمة", 3), "عقد");
        assert_eq!(pages("one page"), ["one page"]);
    }

    #[test]
    fn html_keeps_its_rows_on_lines() {
        let html = "<h1>Offer</h1>\n<p>Two\nlines</p><table><tr><th>Item</th><th>Price</th></tr>\n\
             <tr>\n<td><p>Pump</p></td>\n<td>12 &amp; 5</td>\n</tr></table><p>End</p>";
        assert_eq!(
            strip_tags(html),
            "Offer\n\nTwo lines\n\nItem | Price\nPump | 12 & 5\n\nEnd"
        );
    }
}
