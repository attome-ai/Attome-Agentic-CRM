//! Reads PDFs: the text of every page, in the order a person reads it.
//!
//! `hayro` (pure Rust) works a page out and reports every character with its
//! place ([`collect`]). Characters become lines, turned round where they are
//! read from the right ([`lines`], [`order`]); lines become columns,
//! paragraphs and tables ([`layout`], [`tables`]). Paragraphs have an empty
//! line between them. A table keeps each row on one line, its cells separated
//! by [`CELL`], so a number stays with what it is the number of.
//!
//! **Arabic.** A PDF places letters where they are seen, left to right, often
//! in their joined shapes and with ligatures written backwards. The text comes
//! out as it was typed, with the numbers, Latin words and telephone numbers
//! inside it the right way round.
//!
//! **What cannot be read.** A scanned page is a picture, and some fonts do not
//! say which letters they draw. Such a page is marked [`PdfPage::needs_ocr`],
//! and [`draw()`] makes a picture of it for a model that reads pictures: only
//! `hayro`'s interpreter is used, the painter is our own ([`draw`](mod@draw),
//! [`paint`]), and what a picture unpacks to is checked before the library
//! opens it ([`pictures`]).
//!
//! **What a file may cost.** A PDF comes from anyone who can send an
//! attachment, so each limit is explicit: what it unpacks to ([`guard`]), its
//! pages, its characters and the time it takes. It is read on a thread of its
//! own with a deep stack, one page at a time: a page that breaks the reader is
//! left empty, and what was read when the time runs out is kept.

mod collect;
mod draw;
mod guard;
mod layout;
mod lines;
mod order;
mod paint;
mod pictures;
mod tables;
#[cfg(test)]
pub(crate) mod tests;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

use hayro_interpret::InterpreterCache;
use hayro_interpret::hayro_syntax::page::Page;
use hayro_interpret::hayro_syntax::{DecryptionError, LoadPdfError, Pdf};

use collect::Drawn;
pub use draw::{Drawing, PIXELS};
pub use layout::CELL;
use lines::Ligatures;
use paint::Clock;

/// The most pages read from one file.
pub const MAX_PAGES: usize = 5_000;
/// The most characters read from one file.
const MAX_CHARS: usize = 1_000_000;
/// The longest one file is read for, and each part of the work: measuring it
/// before it is opened, and one page.
const MAX_TIME: Duration = Duration::from_secs(60);
const MAX_STEP_TIME: Duration = Duration::from_secs(10);
/// Parts of a PDF can stand inside each other many levels deep.
const STACK: usize = 32 * 1024 * 1024;
/// The longest one page is drawn for, and how long is waited for a picture
/// that is being unpacked when that time is over.
const MAX_DRAW_TIME: Duration = Duration::from_secs(30);
const MAX_LAST_STEP: Duration = Duration::from_secs(30);

/// One page.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PdfPage {
    pub text: String,
    /// The page shows text that only its picture holds.
    pub needs_ocr: bool,
}

/// Why a file cannot be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PdfError {
    /// It opens with a password only.
    Locked,
    /// It is not a PDF, or too damaged to open.
    Damaged,
    /// It unpacks to more, or takes longer, than is allowed.
    TooBig,
    /// Another page is still being drawn. Try again later.
    Busy,
}

impl std::fmt::Display for PdfError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Locked => "the PDF opens with a password only",
            Self::Damaged => "the PDF is damaged",
            Self::TooBig => "the PDF is too big to read",
            Self::Busy => "another page is being drawn",
        })
    }
}

impl std::error::Error for PdfError {}

/// The pages of a PDF, the first page first. Blocks its thread for up to a
/// minute; call it from `spawn_blocking`.
pub fn read(bytes: Vec<u8>) -> Result<Vec<PdfPage>, PdfError> {
    let until = Instant::now() + MAX_TIME;
    let (send, receive) = channel();
    std::thread::Builder::new()
        .name("pdf-reader".into())
        .stack_size(STACK)
        .spawn(move || {
            if let Err(e) = read_pages(bytes, until, &send) {
                let _ = send.send(Err(e));
            }
        })
        .map_err(|_| PdfError::TooBig)?;
    let mut pages: Vec<PdfPage> = Vec::new();
    let mut chars = 0;
    while pages.len() < MAX_PAGES && chars < MAX_CHARS {
        match receive.recv_timeout(until.saturating_duration_since(Instant::now())) {
            Ok(Ok(page)) => {
                chars += page.text.chars().count();
                pages.push(page);
            }
            Ok(Err(e)) if pages.is_empty() => return Err(e),
            Err(RecvTimeoutError::Timeout) if pages.is_empty() => return Err(PdfError::TooBig),
            Ok(Err(_)) | Err(RecvTimeoutError::Timeout) => {
                tracing::warn!(
                    pages = pages.len(),
                    "PDF: out of time; the rest is left out"
                );
                break;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    if pages.is_empty() {
        return Err(PdfError::Damaged);
    }
    Ok(pages)
}

/// Set while a page is drawn. A drawn page can take half a gigabyte, so this
/// server draws one at a time.
static IS_DRAWING: AtomicBool = AtomicBool::new(false);

struct Turn;

impl Turn {
    fn take() -> Option<Self> {
        IS_DRAWING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
            .then_some(Self)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        IS_DRAWING.store(false, Ordering::Release);
    }
}

/// Draws one page in grey, `number` counted from 1, for a model that reads
/// pictures. `None`: there is no such page, or nothing on it. Blocks its thread
/// for up to a minute; call it from `spawn_blocking`.
pub fn draw(mut bytes: Vec<u8>, number: usize) -> Result<Option<Drawing>, PdfError> {
    let turn = Turn::take().ok_or(PdfError::Busy)?;
    let clock = Clock::new(Instant::now() + MAX_DRAW_TIME);
    let (send, receive) = channel();
    std::thread::Builder::new()
        .name("pdf-painter".into())
        .stack_size(STACK)
        .spawn(move || {
            // Held until the work is over, also when nobody waits for it any
            // more: its memory is still taken.
            let _turn = turn;
            let drawn = guard::check(&mut bytes, true, clock.until())
                .and_then(|()| open(bytes))
                .map(|pdf| {
                    let page = number.checked_sub(1).and_then(|at| pdf.pages().get(at));
                    page.and_then(|page| draw::draw(page, &InterpreterCache::new(), &clock))
                });
            let _ = send.send(drawn);
        })
        .map_err(|_| PdfError::Busy)?;
    match receive.recv_timeout(MAX_DRAW_TIME + MAX_LAST_STEP) {
        Ok(drawn) => drawn,
        Err(RecvTimeoutError::Timeout) => Err(PdfError::TooBig),
        Err(RecvTimeoutError::Disconnected) => Err(PdfError::Damaged),
    }
}

fn open(bytes: Vec<u8>) -> Result<Pdf, PdfError> {
    Pdf::new(bytes).map_err(|e| match e {
        LoadPdfError::Decryption(DecryptionError::PasswordProtected) => PdfError::Locked,
        LoadPdfError::Decryption(_) | LoadPdfError::Invalid => PdfError::Damaged,
    })
}

/// Sends the pages one by one, until nobody waits for them any more.
fn read_pages(
    mut bytes: Vec<u8>,
    until: Instant,
    send: &Sender<Result<PdfPage, PdfError>>,
) -> Result<(), PdfError> {
    guard::check(&mut bytes, false, Instant::now() + MAX_STEP_TIME)?;
    let pdf = open(bytes)?;
    let mut cache = InterpreterCache::new();
    let mut ligatures = Ligatures::default();
    for page in pdf.pages().iter() {
        let page_until = until.min(Instant::now() + MAX_STEP_TIME);
        let read = catch_unwind(AssertUnwindSafe(|| {
            read_page(page, &cache, page_until, &mut ligatures)
        }));
        let page = read.unwrap_or_else(|_| {
            // What the page left behind half done is not used again.
            cache = InterpreterCache::new();
            PdfPage::default()
        });
        if Instant::now() >= until {
            return Err(PdfError::TooBig);
        }
        if send.send(Ok(page)).is_err() {
            break;
        }
    }
    Ok(())
}

fn read_page<'a>(
    page: &Page<'a>,
    cache: &InterpreterCache<'a>,
    until: Instant,
    ligatures: &mut Ligatures,
) -> PdfPage {
    let drawn = collect::collect(page, cache, until);
    let groups = lines::spans(&drawn.glyphs, &drawn.down, ligatures);
    let text = layout::page_text(groups, &drawn.across, &drawn.down);
    PdfPage {
        needs_ocr: needs_ocr(&drawn, &text),
        text,
    }
}

/// Whether the page shows more than its text says.
fn needs_ocr(drawn: &Drawn, text: &str) -> bool {
    let letters = text.chars().filter(|c| c.is_alphanumeric()).count();
    // A scan, with nothing on it or with the line a signing service adds.
    let scan = (drawn.pictures >= 0.05 && letters < 20) || (drawn.pictures >= 0.5 && letters < 150);
    // Text turned into shapes.
    let outlines = drawn.shapes >= 200 && letters < 20;
    // Letters that the font draws without saying which they are.
    let nameless = drawn.unknown > 10 && drawn.unknown * 50 > letters;
    scan || outlines || nameless || is_garbled(text)
}

/// Whether Arabic text is broken: words fallen apart into single letters, or
/// with one letter over and over (`الصحححححة`), as some programs leave it.
fn is_garbled(text: &str) -> bool {
    let (mut words, mut single, mut repeated) = (0usize, 0usize, 0usize);
    for word in text.split(|c: char| !order::is_rtl(c) && !order::is_mark(c)) {
        let letters: Vec<char> = word.chars().filter(|c| !order::is_mark(*c)).collect();
        match letters.as_slice() {
            [] => continue,
            // "And" is one letter, and so are the numbers of a list.
            [one] => single += usize::from(*one != 'و'),
            more => repeated += usize::from(more.windows(3).any(|w| w[0] == w[1] && w[1] == w[2])),
        }
        words += 1;
    }
    words >= 50 && (single * 100 >= 12 * words || repeated * 100 >= 2 * words)
}
