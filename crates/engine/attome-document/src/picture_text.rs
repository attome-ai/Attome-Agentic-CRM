//! The text that only a picture holds: scanned pages and photos of papers,
//! read by the deployment's own model (`inference.ocr`).
//!
//! [`crate::text_extract`] notes such pages in `document_picture_page` when it
//! reads a file. [`process`], a repeating job, takes them one at a time, the
//! newest upload first: it draws the page, asks the model what is written on
//! it, and puts the answer in the page's place in the file's text, which makes
//! the file searchable by it.
//!
//! **Without a model** the pages wait; they are read once one is configured.
//!
//! **When reading fails.** A model that does not answer is asked again at the
//! next run, and no page is blamed for it. A page the model cannot read is
//! tried again later and later, [`MAX_TRIES`] times in all, and again when
//! another model is configured. A try is counted before it starts, so a page
//! that takes the server down with it runs out of them too. One whose file the
//! store does not give waits as long between its tries, and never runs out.
//!
//! **Two steps.** What the model read is kept with the page at once. A file's
//! text is put together and announced to search when its pages are done, or
//! once a minute for a long file: search takes the whole text again each time.
//! `done_at` says that this second step is over. A page left without it is
//! taken up again and does not need the model twice.

use std::io::Cursor;
use std::time::{Duration, Instant};

use attome_core::EngineState;
use attome_db::DbPool;
use attome_inference::{InferenceError, OcrClient, UpstreamClass};
use attome_types::AppError;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, GrayImage, ImageDecoder, ImageFormat, ImageReader, Luma};

use crate::pdf::{self, CELL, PdfError};
use crate::text_extract::{
    MAX_FAILURES, TextFormat, announce, lock_pictures, save_text, stored_file, strip_tags, tidy,
    with_pictures,
};
use crate::thumbnail::MAX_SOURCE_PIXELS;

/// How often a page is tried.
pub const MAX_TRIES: i16 = 8;
/// How long one run starts new pages.
const RUN_TIME: Duration = Duration::from_secs(5 * 60);
/// How long a file's new text waits at most before search gets it.
const PUBLISH_EVERY: Duration = Duration::from_secs(60);
/// A smaller picture (a logo, an icon) holds no page of text.
const MIN_SIDE: u32 = 64;
const MIN_PIXELS: u64 = 60_000;
/// A line the model repeats more often than this is a model gone astray.
const MAX_SAME_LINES: usize = 3;

/// A page taken by this run.
#[derive(Debug, sqlx::FromRow)]
struct Page {
    file_key: String,
    page: i32,
    format: String,
    tries: i16,
    /// The model read it before, and the run ended there.
    is_read: bool,
}

/// The file whose pages are being read.
struct OpenFile {
    key: String,
    format: String,
    /// `None`: gone, or too large to read.
    bytes: Option<Vec<u8>>,
    /// Since when it has text that search does not know yet.
    unpublished: Option<Instant>,
}

/// What became of a page.
enum Outcome {
    /// What is written on it; empty when nothing is.
    Read(String),
    /// Not read this time.
    Failed(String),
    /// The model does not answer, whatever the page.
    NoModel(String),
}

/// Reads waiting pages until none is left, the time is over or the model
/// stops answering. Gives how many it read.
pub async fn process(state: &EngineState) -> Result<u32, AppError> {
    let client = match OcrClient::new(&state.base.config.inference) {
        Ok(client) => client,
        Err(InferenceError::NotConfigured(_)) => return Ok(0),
        Err(error) => {
            tracing::warn!(%error, "scanned pages are not read: check `inference.ocr`");
            return Ok(0);
        }
    };
    let mut file = None;
    let read = read_pages(state, &client, &mut file).await;
    if let Some(file) = &mut file {
        publish(&state.base.db, file).await?;
    }
    read
}

async fn read_pages(
    state: &EngineState,
    client: &OcrClient,
    file: &mut Option<OpenFile>,
) -> Result<u32, AppError> {
    let db = &state.base.db;
    let until = Instant::now() + RUN_TIME;
    let (mut read, mut failures) = (0, 0);
    // Whether the model answered the last time it was asked.
    let mut answers = false;
    while Instant::now() < until && failures < MAX_FAILURES {
        let Some(page) = claim(db, client.model_id()).await? else {
            break;
        };
        if let Some(open) = file.as_mut()
            && (open.key != page.file_key
                || open
                    .unpublished
                    .is_some_and(|since| since.elapsed() >= PUBLISH_EVERY))
        {
            publish(db, open).await?;
        }
        if file.as_ref().is_none_or(|open| open.key != page.file_key) {
            let bytes = match stored_file(state, &page.file_key).await {
                Ok(bytes) => bytes,
                Err(error) => {
                    tracing::warn!(
                        key = page.file_key,
                        page = page.page,
                        ?error,
                        "a scanned page waits: its file could not be fetched"
                    );
                    keep_waiting(db, &page).await?;
                    failures += 1;
                    continue;
                }
            };
            *file = Some(OpenFile {
                key: page.file_key.clone(),
                format: page.format.clone(),
                bytes,
                unpublished: None,
            });
        }
        let Some(open) = file.as_mut() else { break };
        if page.is_read {
            open.unpublished.get_or_insert_with(Instant::now);
            continue;
        }
        if !answers && !client.is_up().await {
            give_back(db, &page).await?;
            tracing::warn!("scanned pages wait: the reading model does not answer");
            break;
        }
        match read_page(client, open, &page).await {
            Outcome::Read(text) => {
                keep(db, &page, &text).await?;
                open.unpublished.get_or_insert_with(Instant::now);
                read += 1;
                (answers, failures) = (true, 0);
            }
            Outcome::Failed(reason) => {
                tracing::warn!(
                    key = page.file_key,
                    page = page.page,
                    tries = page.tries,
                    last = page.tries >= MAX_TRIES,
                    reason,
                    "a scanned page was not read"
                );
                (answers, failures) = (false, failures + 1);
            }
            Outcome::NoModel(reason) => {
                give_back(db, &page).await?;
                tracing::warn!(reason, "scanned pages wait: the reading model refuses them");
                break;
            }
        }
    }
    Ok(read)
}

/// Takes the next page: of the newest upload, its first page first. It stays
/// taken for ten minutes, twice as long after each failure.
///
/// The next page is looked for in the `WHERE`, once. In a `FROM`, PostgreSQL may
/// look for it again at every row of a small table, and take them all.
async fn claim(db: &DbPool, model: &str) -> Result<Option<Page>, AppError> {
    sqlx::query_as(
        "UPDATE document_picture_page p \
            SET tries = CASE WHEN p.model = $1 THEN p.tries + 1 ELSE 1 END, \
                model = $1, \
                try_after = NOW() + INTERVAL '10 minutes' \
                    * CASE WHEN p.model = $1 THEN power(2, p.tries) ELSE 1 END \
          WHERE (p.file_key, p.page) = \
                (SELECT file_key, page FROM document_picture_page \
                  WHERE done_at IS NULL \
                    AND ((tries < $2 AND try_after <= NOW()) OR model <> $1) \
                  ORDER BY try_after DESC, page LIMIT 1 FOR UPDATE SKIP LOCKED) \
          RETURNING p.file_key, p.page, p.format, p.tries, p.content_text IS NOT NULL AS is_read",
    )
    .bind(model)
    .bind(MAX_TRIES)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)
}

/// Undoes a claim for which the page is not to blame.
async fn give_back(db: &DbPool, page: &Page) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE document_picture_page SET tries = tries - 1, try_after = NOW() \
          WHERE file_key = $1 AND page = $2 AND tries > 0",
    )
    .bind(&page.file_key)
    .bind(page.page)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// After a failure that says nothing about the page, it is never its last try.
async fn keep_waiting(db: &DbPool, page: &Page) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE document_picture_page SET tries = LEAST(tries, $3) \
          WHERE file_key = $1 AND page = $2",
    )
    .bind(&page.file_key)
    .bind(page.page)
    .bind(MAX_TRIES - 1)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

async fn keep(db: &DbPool, page: &Page, text: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE document_picture_page SET content_text = $3 WHERE file_key = $1 AND page = $2",
    )
    .bind(&page.file_key)
    .bind(page.page)
    .bind(text)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Puts the pages read so far into the file's text and announces it.
async fn publish(db: &DbPool, file: &mut OpenFile) -> Result<(), AppError> {
    if file.unpublished.take().is_none() {
        return Ok(());
    }
    let mut tx = attome_db::tx::begin(db).await?;
    let read = lock_pictures(&mut tx, &file.key).await?;
    let text: Option<String> =
        sqlx::query_scalar("SELECT content_text FROM document_text WHERE file_key = $1")
            .bind(&file.key)
            .fetch_optional(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    let text = with_pictures(&text.unwrap_or_default(), &read);
    save_text(&mut tx, &file.key, &file.format, &text).await?;
    attome_db::tx::commit(tx).await?;

    // After the text is committed (see the ordering in `text_extract`).
    let mut tx = attome_db::tx::begin(db).await?;
    let documents = announce(&mut tx, &file.key).await?;
    sqlx::query(
        "UPDATE document_picture_page SET done_at = NOW() \
          WHERE file_key = $1 AND content_text IS NOT NULL AND done_at IS NULL",
    )
    .bind(&file.key)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_db::tx::commit(tx).await?;
    tracing::info!(
        key = file.key,
        pages = read.len(),
        documents,
        "scanned pages read"
    );
    Ok(())
}

async fn read_page(client: &OcrClient, file: &OpenFile, page: &Page) -> Outcome {
    let Some(bytes) = file.bytes.clone() else {
        return Outcome::Read(String::new());
    };
    let is_pdf = page.format == TextFormat::Pdf.as_str();
    let number = usize::try_from(page.page).unwrap_or(0);
    let drawn = tokio::task::spawn_blocking(move || {
        if is_pdf {
            drawn_page(bytes, number)
        } else {
            Ok(upright(&bytes).as_ref().and_then(png))
        }
    });
    let picture = match drawn.await {
        Ok(Ok(Some(picture))) => picture,
        // Nothing on it, or nothing that can be drawn.
        Ok(Ok(None) | Err(PdfError::Damaged | PdfError::Locked)) => {
            return Outcome::Read(String::new());
        }
        Ok(Err(error)) => return Outcome::Failed(error.to_string()),
        Err(error) => return Outcome::Failed(error.to_string()),
    };
    match client.read_text(&picture, "image/png", None).await {
        Ok(answer) => Outcome::Read(plain(&answer.text)),
        Err(
            error @ (InferenceError::Unavailable { .. }
            | InferenceError::Upstream {
                class:
                    UpstreamClass::Unauthorized
                    | UpstreamClass::Forbidden
                    | UpstreamClass::RateLimited { .. },
                ..
            }),
        ) => Outcome::NoModel(error.to_string()),
        Err(error) => Outcome::Failed(error.to_string()),
    }
}

/// A page of a PDF as a PNG; `None` when nothing is on it.
fn drawn_page(bytes: Vec<u8>, number: usize) -> Result<Option<Vec<u8>>, PdfError> {
    let Some(page) = pdf::draw(bytes, number)? else {
        return Ok(None);
    };
    Ok(GrayImage::from_raw(page.width, page.height, page.parts)
        .as_ref()
        .and_then(png))
}

fn png(picture: &GrayImage) -> Option<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    picture.write_to(&mut out, ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// A photo or a scan as a page is drawn: in grey on white, the way up it was
/// taken, and no larger than a model can use. `None` when it is too small to
/// hold a page of text, too large to open or not a picture at all.
fn upright(bytes: &[u8]) -> Option<GrayImage> {
    let reader = ImageReader::new(Cursor::new(bytes));
    let mut decoder = reader.with_guessed_format().ok()?.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    let pixels = u64::from(width) * u64::from(height);
    if width.min(height) < MIN_SIDE || !(MIN_PIXELS..=MAX_SOURCE_PIXELS).contains(&pixels) {
        return None;
    }
    let turn = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let picture = DynamicImage::from_decoder(decoder).ok()?;
    let grey = if picture.color().has_alpha() {
        // What is seen through is white, as on paper.
        let picture = picture.into_luma_alpha8();
        GrayImage::from_fn(width, height, |x, y| {
            let [grey, cover] = picture.get_pixel(x, y).0.map(u32::from);
            Luma([((grey * cover + 255 * (255 - cover)) / 255) as u8])
        })
    } else {
        picture.into_luma8()
    };
    let mut page = DynamicImage::ImageLuma8(grey);
    if pixels > u64::from(pdf::PIXELS) {
        let scale = (f64::from(pdf::PIXELS) / pixels as f64).sqrt();
        let side = |side: u32| ((f64::from(side) * scale) as u32).max(1);
        page = page.resize_exact(side(width), side(height), FilterType::Triangle);
    }
    page.apply_orientation(turn);
    Some(page.into_luma8())
}

/// What a model wrote about a page, as plain text. Models like to answer in
/// Markdown or HTML: headings and bold words lose their signs, and each row of
/// a table becomes one line, its cells separated by [`CELL`].
fn plain(answer: &str) -> String {
    let mut out = String::with_capacity(answer.len());
    let mut rest = answer;
    while let Some(start) = rest.find("<table") {
        let end = rest[start..]
            .find("</table>")
            .map_or(rest.len(), |at| start + at + "</table>".len());
        plain_lines(&rest[..start], &mut out);
        out.push('\n');
        out.push_str(&strip_tags(&rest[start..end]));
        out.push_str("\n\n");
        rest = &rest[end..];
    }
    plain_lines(rest, &mut out);
    tidy(&out)
}

fn plain_lines(text: &str, out: &mut String) {
    let (mut last, mut same) = ("", 0);
    for line in text.lines().map(str::trim) {
        same = if line == last { same + 1 } else { 1 };
        last = line;
        // A rule, or the line under a table's header.
        let is_rule = line.contains("--") && line.chars().all(|c| "-:| ".contains(c));
        if is_rule || line.starts_with("```") || (same > MAX_SAME_LINES && !line.is_empty()) {
            continue;
        }
        let line = line.replace("**", "");
        let words = line.trim_start_matches('#');
        // `# Title`, not `#1042`.
        let line = if words.starts_with(' ') { words } else { &line };
        match line.strip_prefix('|') {
            Some(row) => {
                let row = row.strip_suffix('|').unwrap_or(row);
                let cells: Vec<&str> = row.split('|').map(str::trim).collect();
                out.push_str(&cells.join(CELL));
            }
            None => out.push_str(line),
        }
        out.push('\n');
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage, Rgba, RgbaImage};

    /// Models answer in Markdown or HTML whatever they are told.
    #[test]
    fn what_a_model_writes_becomes_plain_text() {
        let answer = "```markdown\n# **Tax invoice**\n\nInvoice #1042\n#1043 is void\n\n\
             | Item | Price |\n|:---|---:|\n| Pump **A** | 4,750.000 |\n| | 12.500 |\n\n---\n```";
        assert_eq!(
            plain(answer),
            "Tax invoice\n\nInvoice #1042\n#1043 is void\n\nItem | Price\nPump A | 4,750.000\n| 12.500"
        );
        assert_eq!(
            plain(
                "فاتورة\n<table><tr><th>الصنف</th><th>السعر</th></tr>\n<tr><td>مضخة</td><td>٤٧٥٠</td></tr></table>\nشكرا"
            ),
            "فاتورة\n\nالصنف | السعر\nمضخة | ٤٧٥٠\n\nشكرا"
        );
        // Cut off by the limit of an answer.
        assert_eq!(
            plain("Rates <table><tr><td>A</td><td>1</td></tr><tr><td>B"),
            "Rates\n\nA | 1\nB"
        );
        assert_eq!(plain("  \n```\n```\n"), "");
    }

    /// A model that has lost its way says the same line until it is stopped.
    #[test]
    fn a_line_said_over_and_over_is_kept_a_few_times() {
        let answer = format!("Terms\n{}End\n\n\n\nof page", "and so on\n".repeat(500));
        let text = plain(&answer);
        assert_eq!(text.matches("and so on").count(), MAX_SAME_LINES);
        assert!(
            text.starts_with("Terms\n") && text.ends_with("End\n\nof page"),
            "{text}"
        );
        assert_eq!(plain("5\n6\n5\n6\n5\n6\n5\n6").lines().count(), 8);
    }

    /// A photo in colour, dark on the left and light on the right.
    fn photo(width: u32, height: u32) -> RgbImage {
        RgbImage::from_fn(width, height, |x, _| {
            if x < width / 2 {
                Rgb([40, 20, 20])
            } else {
                Rgb([250, 250, 240])
            }
        })
    }

    fn encoded(picture: &DynamicImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        picture.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    /// The same photo as a phone keeps it: lying on its side, with a note that
    /// it has to be turned to the right.
    fn turned_photo(width: u32, height: u32) -> Vec<u8> {
        let photo = encoded(&photo(width, height).into(), ImageFormat::Jpeg);
        let mut note =
            b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec();
        let mut part = vec![0xff, 0xe1];
        part.extend_from_slice(&u16::try_from(note.len() + 2).unwrap().to_be_bytes());
        part.append(&mut note);
        [&photo[..2], &part, &photo[2..]].concat()
    }

    #[test]
    fn a_photo_is_made_a_page_that_stands_upright() {
        let page = upright(&encoded(&photo(600, 400).into(), ImageFormat::Png)).unwrap();
        assert_eq!(page.dimensions(), (600, 400));
        assert!(page.get_pixel(10, 200).0[0] < 50 && page.get_pixel(590, 200).0[0] > 230);

        // Turned to the right, what was on the left is on top.
        let page = upright(&turned_photo(600, 400)).unwrap();
        assert_eq!(page.dimensions(), (400, 600));
        assert!(page.get_pixel(200, 10).0[0] < 50 && page.get_pixel(200, 590).0[0] > 230);

        // No larger than a model can use, in the same shape.
        let page = upright(&turned_photo(1880, 1410)).unwrap();
        let (width, height) = page.dimensions();
        assert!(width * height <= pdf::PIXELS && width * height > pdf::PIXELS * 9 / 10);
        assert!((f64::from(height) / f64::from(width) - 4.0 / 3.0).abs() < 0.01);
    }

    /// Black writing on nothing would be black on black.
    #[test]
    fn what_is_seen_through_is_white() {
        let page = RgbaImage::from_fn(300, 300, |x, _| {
            Rgba([0, 0, 0, if x < 150 { 255 } else { 0 }])
        });
        let page = upright(&encoded(&page.into(), ImageFormat::Png)).unwrap();
        assert_eq!(
            (page.get_pixel(10, 10).0, page.get_pixel(290, 10).0),
            ([0], [255])
        );
    }

    #[test]
    fn a_picture_that_is_no_page_is_not_read() {
        let png = |width, height| encoded(&photo(width, height).into(), ImageFormat::Png);
        assert!(upright(&png(32, 4000)).is_none(), "a line");
        assert!(upright(&png(120, 120)).is_none(), "an icon");
        assert!(upright(&png(1200, 100)).is_some(), "a label");
        assert!(upright(b"not a picture").is_none());
        let cut = &png(600, 400)[..60];
        assert!(upright(cut).is_none());
        // One that says it is larger than the memory is not opened.
        let mut large = png(600, 400);
        large[16..24].copy_from_slice(&[0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff]);
        let mut sum = flate2::Crc::new();
        sum.update(&large[12..29]);
        large[29..33].copy_from_slice(&sum.sum().to_be_bytes());
        assert!(upright(&large).is_none());
    }

    #[test]
    fn a_scanned_page_is_drawn_and_a_blank_one_is_not() {
        use crate::pdf::tests::{picture_page, simple_pdf, text_page};
        let file = simple_pdf(&[text_page(""), picture_page()]);
        let page = |number| loop {
            // One page is drawn at a time, and tests run side by side.
            match drawn_page(file.clone(), number) {
                Err(PdfError::Busy) => std::thread::park_timeout(Duration::from_millis(5)),
                page => return page.unwrap(),
            }
        };
        assert!(page(1).is_none());
        assert!(page(2).unwrap().starts_with(b"\x89PNG"));
    }
}
