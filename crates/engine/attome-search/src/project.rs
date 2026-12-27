//! Projecting a record into an index row, and hashing what it produced
//! (TODO-016's prerequisite).
//!
//! One projection function, used by **both** the drain and the backfill. That
//! is not tidiness — a backfill that projected differently from the drain would
//! produce an index whose rows disagree depending on how they got there, and
//! the disagreement would surface as "some records aren't findable" long after
//! anyone could connect it to the cause.

use std::collections::HashSet;

use sha2::{Digest, Sha256};

use crate::lang::{normalize_ar, stem_ar, stem_en};

/// Bytes of the content hash stored per row.
///
/// 16, not 32: this is change detection, not authentication. At 128 bits a
/// collision across a customer's whole corpus is not a thing that happens, and
/// the column is written once per indexed record.
pub const CONTENT_HASH_LEN: usize = 16;

/// The version of the word rules in [`index_text`] and [`TSV_SQL`] and of how
/// a text is cut into passages ([`crate::corpus::knowledge::chunk_article`]),
/// stored on every indexed row (`text_version`).
///
/// **Raise it whenever one of them changes what it produces.** A row's words
/// and a query's words must come from the same rules, and a row is otherwise
/// written again only when its record changes: without this, a record nobody
/// edits would keep words the queries no longer ask for. The drain rewrites
/// the rows below the current version in the background ([`crate::refresh`]).
///
/// 1: words are cut at every character that is not a letter or a digit, and a
/// title's words are stemmed like its text's and rank above them.
///
/// 2: a table is cut between its rows, with its first row in every passage, and
/// a heading goes with what is under it. A row has every word of a long text.
pub const TEXT_VERSION: i16 = 2;

/// One record, projected into what the index stores.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectedRow {
    pub title: String,
    /// The title folded but not stemmed: what prefix and typo matching read,
    /// where the letters themselves are compared.
    pub title_norm: String,
    /// The title's words prepared like the text's, for the `tsvector`.
    pub title_indexed: String,
    pub subtitle: Option<String>,
    /// The original body, kept verbatim for `ts_headline` — a snippet built
    /// from normalized, stemmed text would show the user mangled words. Cut at
    /// [`MAX_INDEXED_BODY_BYTES`]: a whole book there helps no one.
    pub body_display: String,
    /// Its words, normalized and stemmed ([`index_body`]).
    pub body_indexed: String,
    pub exact_keys: Vec<String>,
    pub content_hash: Vec<u8>,
}

/// Ceiling on `body_indexed`, in bytes.
///
/// **`tsvector` has a hard 1 MB limit and `to_tsvector` THROWS above it**
/// rather than truncating. Without this, one pasted contract or one OCR'd
/// scan fails its own indexing *and takes the whole drain batch with it* —
/// every other record in that batch stops being indexed because of a document
/// none of them have anything to do with.
///
/// The limit is on the words and their places, which take more room than the
/// text: at worst, 512 KB of the shortest words there are, each a different one,
/// become 917 KB.
pub const MAX_INDEXED_BODY_BYTES: usize = 512 * 1024;

/// How many words of a text PostgreSQL keeps the place of. It gives every
/// later one the last of these places.
const PLACED_WORDS: usize = 16_383;

/// Prepares text for the index, or a query for matching it: normalizes it,
/// cuts it into words and stems each one.
///
/// **Every text and every query goes through this one function.** A field
/// normalized but not stemmed — or stemmed with a different stemmer —
/// produces lexemes the query never generates, and the record silently stops
/// matching ordinary words. `lang`'s module doc has the long version.
///
/// Words are cut here, at every character that is not a letter or a digit,
/// rather than left to PostgreSQL's parser. The parser reads `BH-204` as the
/// word `bh` and the *signed number* `-204`, keeps `m.ali@example.com` whole,
/// and cuts the comma off `scanners,` only after the stemmer has met a word
/// that did not end in `s`. Cut first, a word reads the same wherever it
/// stands.
///
/// Raise [`TEXT_VERSION`] when the result changes for any text.
pub fn index_text(raw: &str) -> String {
    split_words(&normalize_ar(raw))
        .iter()
        .map(|word| {
            // Arabic and Latin words take different stemmers, decided per
            // word rather than per field: mixed Arabic/English inside one
            // value is the GCC norm, so a per-field language guess would be
            // wrong for a large share of real records.
            if word.chars().any(is_arabic) {
                stem_ar(word)
            } else {
                stem_en(word)
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The words of a whole text, for the `tsvector`: as they stand for as long as
/// PostgreSQL keeps their places, then each new one once. Written out in full
/// the rest would say no more, and what stands late in a long file would be past
/// [`MAX_INDEXED_BODY_BYTES`].
fn index_body(text: &str) -> String {
    let all = index_text(text);
    if all.len() <= PLACED_WORDS {
        return all;
    }
    let mut out = String::with_capacity(all.len().min(MAX_INDEXED_BODY_BYTES));
    let mut seen = HashSet::new();
    for (place, word) in all.split(' ').enumerate() {
        let is_new = seen.insert(word);
        if place >= PLACED_WORDS && !is_new {
            continue;
        }
        if out.len() + 1 + word.len() > MAX_INDEXED_BODY_BYTES {
            break;
        }
        if place > 0 {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// The words of a question that say what it is about, each prepared like the
/// index and named once ([`content_words`]).
pub(crate) fn content_terms(question: &str) -> Vec<String> {
    content_words(question)
        .into_iter()
        .map(|word| word.stemmed)
        .collect()
}

/// A word of a question, in the two forms it is looked up in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ContentWord {
    /// As it is written, normalized like a title ([`normalize_ar`]).
    pub normalized: String,
    /// Prepared like the index ([`index_text`]). A word with a hyphen or a dot
    /// in it is several here, in one string.
    pub stemmed: String,
}

/// The words of a question that say what it is about, each named once.
/// Function words (`which`, `the`, `في`) are left out before stemming, because
/// the list holds words as they are written: with them in, "any of these
/// words" matches nearly everything.
pub(crate) fn content_words(question: &str) -> Vec<ContentWord> {
    let mut words: Vec<ContentWord> = Vec::new();
    for word in normalize_ar(question).split_whitespace() {
        let bare = word.trim_matches(|c: char| !c.is_alphanumeric());
        if crate::telemetry::is_function_word(bare) {
            continue;
        }
        let stemmed = index_text(word);
        if !stemmed.is_empty() && !words.iter().any(|known| known.stemmed == stemmed) {
            words.push(ContentWord {
                normalized: bare.to_owned(),
                stemmed,
            });
        }
    }
    words
}

/// The words of a normalized text: its runs of letters and digits, without
/// the `s` of a possessive (`Levi's` is found as `levi`, like `Levis`).
fn split_words(normalized: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    // Whether the word being read follows an apostrophe that ended another.
    let mut possessive = false;
    for ch in normalized.chars().chain(std::iter::once(' ')) {
        if ch.is_alphanumeric() {
            word.push(ch);
        } else if !is_invisible(ch) {
            let ended = !word.is_empty();
            if possessive && word == "s" {
                word.clear();
            } else if ended {
                words.push(std::mem::take(&mut word));
            }
            possessive = ended && matches!(ch, '\'' | '\u{2019}');
        }
    }
    words
}

/// Where the words of a text stand in it as it is written, cut where
/// [`index_text`] cuts them. `index_text` of one of them is the word the index
/// has for it, so a word that was found can be shown in its place.
pub(crate) fn written_words(text: &str) -> Vec<std::ops::Range<usize>> {
    let mut words = Vec::new();
    let mut start = None;
    // As in `split_words`, whose `s` of a possessive is no word either.
    let mut possessive = false;
    for (at, ch) in text
        .char_indices()
        .chain(std::iter::once((text.len(), ' ')))
    {
        if !ends_word(ch) {
            if start.is_none() && ch.is_alphanumeric() {
                start = Some(at);
            }
            continue;
        }
        let word = start.take().map(|from| from..at);
        let ended = word.is_some();
        words.extend(word.filter(|w| !(possessive && text[w.clone()].eq_ignore_ascii_case("s"))));
        possessive = ended && matches!(ch, '\'' | '\u{2019}');
    }
    words
}

/// Whether the index ends a word at `ch`, a character of a text as it is
/// written. A vowel sign or a letter stretched for looks (`\u{0640}`) is no
/// letter to everyone, but [`normalize_ar`] takes it out of its word.
fn ends_word(ch: char) -> bool {
    if ch.is_ascii() {
        return !ch.is_ascii_alphanumeric();
    }
    !ch.is_alphanumeric()
        && !is_invisible(ch)
        && (ch.is_whitespace() || !normalize_ar(ch.encode_utf8(&mut [0; 4])).is_empty())
}

/// A character that prints nothing and is no gap between words: a combining
/// accent, a zero-width space or joiner, a text direction mark, a soft
/// hyphen. Text copied from a document or a right-to-left page carries them
/// inside words.
fn is_invisible(ch: char) -> bool {
    matches!(ch,
        '\u{0300}'..='\u{036F}'
        | '\u{00AD}'
        | '\u{200B}'..='\u{200F}'
        | '\u{202A}'..='\u{202E}'
        | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{2069}'
        | '\u{FEFF}'
    )
}

/// The `tsvector` of a record, for a statement that reads its
/// [`title_indexed`](ProjectedRow::title_indexed) and
/// [`body_indexed`](ProjectedRow::body_indexed) as columns of `u`.
///
/// **Every writer of `search_index.tsv` uses it.** The title's words carry
/// weight A and the text's weight B, so a record named after a word ranks
/// above one that mentions it.
pub const TSV_SQL: &str = "\
    setweight(to_tsvector('attome_search', coalesce(u.title_indexed, '')), 'A') || \
    setweight(to_tsvector('attome_search', coalesce(u.body_indexed, '')), 'B')";

pub(crate) fn is_arabic(c: char) -> bool {
    matches!(c, '\u{0600}'..='\u{06FF}' | '\u{0750}'..='\u{077F}' | '\u{FB50}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFF}')
}

/// Truncates to [`MAX_INDEXED_BODY_BYTES`] on a **character boundary**.
///
/// Slicing a `String` at a byte offset mid-codepoint panics, and a body large
/// enough to need truncating is very likely the one containing multi-byte
/// text — so the naive version fails precisely on the input it exists to
/// handle.
pub fn truncate_for_index(text: &str) -> &str {
    if text.len() <= MAX_INDEXED_BODY_BYTES {
        return text;
    }
    let mut end = MAX_INDEXED_BODY_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Hashes the projected content.
///
/// **Deviation from the plan, recorded rather than silent:**
/// `P-search-and-retrieval` §8 specifies BLAKE3. This uses SHA-256 truncated to
/// [`CONTENT_HASH_LEN`], because `sha2` is already a workspace dependency and
/// `blake3` is not. The plan's argument for BLAKE3 is speed ("16 bytes and one
/// BLAKE3 pass"), and SHA-256 over a few kilobytes of text is also
/// microseconds — well under the cost of the row write this is deciding
/// whether to skip. The property actually required is collision resistance for
/// change detection, which SHA-256 supplies amply. If profiling ever shows the
/// hash on the critical path, adding `blake3` is a one-line change and this
/// comment is the record of why it was not taken first.
///
/// Field boundaries are hashed explicitly (a length prefix per field), so
/// moving text from a title to a body changes the hash. Concatenating without
/// delimiters would make `("ab", "c")` and `("a", "bc")` hash identically —
/// and a record whose fields were rearranged would be skipped as unchanged.
pub fn content_hash(fields: &[&str]) -> Vec<u8> {
    let mut hasher = Sha256::new();
    for field in fields {
        hasher.update((field.len() as u64).to_le_bytes());
        hasher.update(field.as_bytes());
    }
    hasher.finalize()[..CONTENT_HASH_LEN].to_vec()
}

/// Projects a record's already-extracted text into an index row.
///
/// Takes text rather than a `serde_json::Value` on purpose: deciding *which*
/// fields of an entity are the title, the body, and the identifiers is
/// metadata-driven and belongs to the caller. This function owns what happens
/// to that text once chosen, which is the part that must not vary between the
/// drain and the backfill.
pub fn project(
    title: &str,
    subtitle: Option<&str>,
    body: &str,
    exact_keys: Vec<String>,
) -> ProjectedRow {
    let title_norm = normalize_ar(title);
    let title_indexed = index_text(truncate_for_index(title));
    let body_indexed = index_body(body);
    let normalized_keys: Vec<String> = exact_keys.iter().map(|k| normalize_ar(k)).collect();

    let hash = content_hash(&[
        title,
        subtitle.unwrap_or(""),
        body,
        &normalized_keys.join("\u{0}"),
    ]);

    ProjectedRow {
        title: title.to_owned(),
        title_norm,
        title_indexed,
        subtitle: subtitle.map(str::to_owned),
        body_display: truncate_for_index(body).to_owned(),
        body_indexed,
        exact_keys: normalized_keys,
        content_hash: hash,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hash_is_stable_and_changes_with_content() {
        let a = project("ACME", None, "invoice", vec!["inv-1".into()]);
        let same = project("ACME", None, "invoice", vec!["inv-1".into()]);
        let different = project("ACME", None, "invoice paid", vec!["inv-1".into()]);

        assert_eq!(
            a.content_hash, same.content_hash,
            "identical input must hash alike"
        );
        assert_ne!(a.content_hash, different.content_hash);
        assert_eq!(a.content_hash.len(), CONTENT_HASH_LEN);
    }

    /// A word that is marked in a text is the word that was found in it, so
    /// both have to be cut at the same places, whatever is written.
    #[test]
    fn words_stand_where_the_index_cuts_them() {
        for text in [
            "",
            "  ",
            "The compressor trips after ten minutes.",
            "Depot BH-204, Hidd (gate 3)",
            "Levi's jeans, James\u{2019} shoes and Acme's",
            "'s it's S's",
            "m.ali@example.com or +1 202-555-0142",
            "scanners/printers — labels…",
            "caf\u{e9} cafe\u{301} \u{200f}right\u{200f} soft\u{ad}ware",
            "مُحَمَّد الخليفة، مديرُ المبيعات",
            "شـــركة الخليج للتجارة ١٢٣؟",
            "العقد رقم CR-90017/3 مع Gulf Falcon",
            "\u{0640}\u{0640} \u{064b} 🙂 ok",
            "one\u{a0}two\ttab\nline",
        ] {
            let one_by_one: Vec<String> = written_words(text)
                .into_iter()
                .map(|word| index_text(&text[word]))
                // Of a word with no letter in it nothing is left.
                .filter(|word| !word.is_empty())
                .collect();
            assert_eq!(one_by_one.join(" "), index_text(text), "{text:?}");
        }
        let text = "Is Levi's roof (north) leaking?";
        let words: Vec<&str> = written_words(text).into_iter().map(|w| &text[w]).collect();
        assert_eq!(words, ["Is", "Levi", "roof", "north", "leaking"]);
    }

    /// Field boundaries are hashed. Without a length prefix, moving a
    /// character from the title to the body would leave the hash unchanged and
    /// the drain would skip a record that genuinely changed — the exact defect
    /// `content_hash` exists to avoid, arriving through the hash itself.
    #[test]
    fn moving_text_between_fields_changes_the_hash() {
        let a = project("ab", None, "c", vec![]);
        let b = project("a", None, "bc", vec![]);
        assert_ne!(
            a.content_hash, b.content_hash,
            "field boundaries must be part of the hash"
        );
    }

    /// A body over the limit is cut, and cut on a character boundary. Slicing
    /// mid-codepoint panics, and a body large enough to truncate is exactly the
    /// one likely to contain multi-byte text.
    #[test]
    fn an_oversized_body_is_truncated_on_a_character_boundary() {
        // Arabic is 2 bytes per char, so the byte limit lands mid-character
        // for some multiple — which is the case that panics if unhandled.
        let huge = "محمد ".repeat(200_000);
        assert!(huge.len() > MAX_INDEXED_BODY_BYTES);

        let cut = truncate_for_index(&huge);
        assert!(cut.len() <= MAX_INDEXED_BODY_BYTES);
        // The real assertion: this is valid UTF-8 that Rust will hand to
        // Postgres without panicking.
        assert!(std::str::from_utf8(cut.as_bytes()).is_ok());

        let row = project("t", None, &huge, vec![]);
        assert!(row.body_indexed.len() <= MAX_INDEXED_BODY_BYTES);
        assert_eq!(row.body_display, cut);
    }

    /// A book uses few words often. All of them are kept, wherever they stand;
    /// only a text of nothing but new words runs out of room.
    #[test]
    fn a_word_late_in_a_long_text_is_kept() {
        let page = "the pump house of the harbour, room 12 ".repeat(20_000);
        let book = format!("{page} والفهرس appendix Zanzibar");
        assert!(book.len() > MAX_INDEXED_BODY_BYTES);
        let row = project("t", None, &book, vec![]);
        assert!(row.body_indexed.ends_with(" room فهرس appendix zanzibar"));
        let start = index_text("the pump house of the harbour, room 12 the pump");
        assert!(row.body_indexed.starts_with(&start));
        let words = row.body_indexed.split(' ').count();
        assert_eq!(words, PLACED_WORDS + 3);

        let short = "the pump and the pump";
        assert_eq!(project("t", None, short, vec![]).body_indexed, short);

        let new: Vec<String> = (0..200_000).map(|n| format!("x{n}")).collect();
        let row = project("t", None, &new.join(" "), vec![]);
        assert!(row.body_indexed.len() <= MAX_INDEXED_BODY_BYTES);
        assert!(row.body_indexed.len() > MAX_INDEXED_BODY_BYTES - 8);
        assert!(row.body_indexed.starts_with("x0 x1 x2 "));
    }

    /// The indexed text is normalized AND stemmed, from the same functions the
    /// query path uses. A field normalized but not stemmed produces lexemes
    /// the query never generates.
    #[test]
    fn indexed_text_is_normalized_and_stemmed() {
        // The property that matters is not which string comes out but that
        // singular and plural come out THE SAME — that is what makes
        // "invoices" find a record saying "invoice". The light stemmer strips
        // the plural rather than reducing to a Porter-style root, which is the
        // deliberate precision-over-recall choice `lang::stem` documents.
        assert_eq!(index_text("Invoices"), index_text("invoice"));
        assert_eq!(index_text("الشركة"), "شركه");
        // Mixed, each half handled by the right stemmer — the GCC norm, not
        // an edge case.
        assert_eq!(index_text("الشركة Invoices"), "شركه invoice");
    }

    /// Words are cut before they are stemmed, and at every character that is
    /// not a letter or a digit: a word reads the same beside a comma, inside
    /// a hyphenated code or in an address.
    #[test]
    fn words_are_cut_at_punctuation_before_stemming() {
        for (text, words) in [
            ("Zebra scanners, printers.", "zebra scanner printer"),
            ("Depot BH-204 Hidd", "depot bh 204 hidd"),
            ("CR-90017-3", "cr 90017 3"),
            ("m.ali@example.com", "m ali example com"),
            (
                "https://acme.example/orders?id=7",
                "http acme example order id 7",
            ),
            ("(الشركات)", "شرك"),
            ("شركة/مؤسسة", "شركه مءسسه"),
            ("3.5%", "3 5"),
            ("--", ""),
        ] {
            assert_eq!(index_text(text), words, "{text}");
        }
    }

    #[test]
    fn a_possessive_is_the_name_itself() {
        assert_eq!(index_text("Levi's"), "levi");
        assert_eq!(index_text("Levi\u{2019}s jeans"), index_text("Levis jean"));
        // An `s` that stands alone is a letter of a code, not an ending.
        assert_eq!(index_text("Model S"), "model s");
        assert_eq!(index_text("O'Brien"), "o brien");
        assert_eq!(index_text("the clients' list"), "the client list");
    }

    /// Characters nobody can see do not cut a word in two.
    #[test]
    fn invisible_characters_do_not_split_words() {
        assert_eq!(index_text("\u{200F}شر\u{200D}كة"), index_text("شركة"));
        assert_eq!(index_text("ware\u{00AD}house"), "warehouse");
        assert_eq!(index_text("cafe\u{0301}"), "cafe");
    }

    /// The title is prepared like the text. It once kept its plurals while
    /// the query lost them, so a company named "Logistics" was not found by
    /// its own name.
    #[test]
    fn a_title_is_prepared_like_the_text() {
        for title in ["Gulf Falcon Logistics", "شركة المنامة للتجارة"] {
            let row = project(title, None, title, vec![]);
            assert_eq!(row.title_indexed, row.body_indexed);
            assert_eq!(row.title_indexed, index_text(title));
        }
    }

    /// Titles keep their original form for display and get a normalized twin
    /// for matching. Losing the original would mean showing users folded,
    /// lowercased text in the result list.
    #[test]
    fn the_title_keeps_its_original_alongside_the_normalized_form() {
        let row = project("مُحَمَّد Trading", None, "", vec![]);
        assert_eq!(row.title, "مُحَمَّد Trading", "display form is preserved");
        assert_eq!(row.title_norm, "محمد trading");
    }

    /// Exact keys are normalized too, so an invoice number typed with
    /// Arabic-Indic digits matches one stored in ASCII.
    #[test]
    fn exact_keys_are_normalized() {
        let row = project("t", None, "", vec!["INV-١٢٣".into()]);
        assert_eq!(row.exact_keys, vec!["inv-123"]);
    }

    /// Projection is a pure function. The drain and the backfill call it from
    /// different code paths and must produce byte-identical rows, or the index
    /// disagrees with itself depending on how a row got there.
    #[test]
    fn projection_is_deterministic() {
        let first = project("ACME", Some("sub"), "body text", vec!["k1".into()]);
        for _ in 0..5 {
            assert_eq!(
                project("ACME", Some("sub"), "body text", vec!["k1".into()]),
                first
            );
        }
    }

    #[test]
    fn empty_input_is_safe() {
        let row = project("", None, "", vec![]);
        assert!(row.title_norm.is_empty());
        assert!(row.body_indexed.is_empty());
        assert_eq!(row.content_hash.len(), CONTENT_HASH_LEN);
    }
}
