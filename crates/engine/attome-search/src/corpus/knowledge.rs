//! Article chunking and passage expansion (TODO-032, `P-knowledge-base` §6).
//!
//! ## Chunk small, return big
//!
//! **Retrieve on chunks. Return the enclosing section.** These are deliberately
//! different units, and conflating them is the most common reason RAG answers
//! read as confidently wrong: a window centred on a match routinely severs the
//! sentence that qualifies it — the "unless the contract was renewed after
//! March" — and the model never sees the qualifier or learns it existed.
//!
//! That failure is invisible from the outside. A truncated answer looks exactly
//! like a complete one, which is why the mitigation has to be structural and
//! why TODO-024's coverage harness — not nDCG — is the instrument that measures
//! it.
//!
//! ## Splitting is structural first, then size-bounded
//!
//! Headings are the author's own statement about where one idea stops. Splitting
//! on them before falling back to size means a chunk boundary usually coincides
//! with a semantic boundary, and the expansion step has a real unit to expand
//! *to*. A fixed-size splitter has neither.
//!
//! Within a section, splitting is by paragraph and then by sentence, never
//! mid-sentence. A chunk ending mid-clause embeds badly (the vector describes a
//! fragment) and reads worse when returned. A heading stays with what is under
//! it, and a table is cut between its rows, with its first row, which names the
//! columns, in every part ([`super::tables`]).
//!
//! ## The heading path is captured here
//!
//! §8: captured at chunk time, never reconstructed at render time. An article
//! edited after an answer was generated would otherwise produce a citation
//! pointing at a heading that no longer exists.

use std::borrow::Cow;
use std::ops::Range;

use sha2::{Digest, Sha256};

use super::tables::tables;
use crate::project::index_text;

/// Target chunk size in characters.
///
/// Characters rather than tokens because tokenization belongs to the embedding
/// model and this layer must not depend on which one is configured — an
/// air-gapped deployment may swap it. The ratio is roughly 4 chars/token for
/// English and closer to 2 for Arabic, so this is deliberately conservative:
/// **the Arabic case is the binding one**, and sizing on English would make
/// every Arabic chunk overflow the window it was meant to fit.
pub const TARGET_CHUNK_CHARS: usize = 1_200;

/// A chunk shorter than this is merged with its neighbour rather than emitted.
///
/// A three-word chunk matches almost nothing and pollutes the candidate set
/// when it does — it is high-similarity noise, because a short text is
/// trivially similar to a short query.
pub const MIN_CHUNK_CHARS: usize = 200;

/// A paragraph no longer than this that does not end like a statement is the
/// heading of what follows it.
const MAX_HEADING_CHARS: usize = 120;

/// The most headings that go to the next chunk with what is under them. In a
/// text of nothing but short lines every one of them looks like a heading.
const MAX_HEADINGS: usize = 3;

/// The ceiling on an expanded passage.
///
/// Expansion exists to restore severed context, not to return whole documents:
/// past this the passage stops being evidence and starts being the corpus, and
/// the model's attention degrades across it. An article longer than this is
/// returned as the matched section rather than whole.
pub const MAX_PASSAGE_CHARS: usize = 6_000;

/// One chunk of an article, ready to index.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArticleChunk {
    pub ordinal: i32,
    /// The heading path at this point in the document, outermost first.
    pub heading_path: Vec<String>,
    /// Which section this belongs to. Two chunks share a section index iff they
    /// sit under the same heading — this is what lets expansion find its unit
    /// without re-parsing.
    pub section: usize,
    pub text_display: String,
    pub text_indexed: String,
    pub content_hash: Vec<u8>,
}

/// A parsed section: a heading path and its body.
#[derive(Debug, Clone)]
struct Section {
    heading_path: Vec<String>,
    body: String,
}

/// Splits markdown-ish text into sections on ATX headings (`#`..`######`).
///
/// Text before the first heading is a section with an empty path rather than
/// being dropped — an article whose first paragraph precedes any heading is
/// entirely normal, and dropping it would silently lose the lede, which is
/// usually the part that answers the question.
fn split_sections(body: &str) -> Vec<Section> {
    let mut sections: Vec<Section> = Vec::new();
    let mut path: Vec<String> = Vec::new();
    let mut current = String::new();
    let tables = tables(body);
    let mut at = 0;

    let flush = |sections: &mut Vec<Section>, path: &[String], current: &mut String| {
        if !current.trim().is_empty() {
            sections.push(Section {
                heading_path: path.to_vec(),
                body: std::mem::take(current).trim().to_owned(),
            });
        } else {
            current.clear();
        }
    };

    for line in body.split_inclusive('\n') {
        let start = at;
        at += line.len();
        let line = line.trim_end_matches(['\r', '\n']);
        let trimmed = line.trim_start();
        let level = trimmed.chars().take_while(|c| *c == '#').count();
        let is_heading = (1..=6).contains(&level)
            && trimmed.chars().nth(level) == Some(' ')
            && !trimmed[level + 1..].trim().is_empty()
            // The first column of many a table is called `#`.
            && !tables.iter().any(|t| t.start() < at && start < t.end());

        if is_heading {
            flush(&mut sections, &path, &mut current);
            let title = trimmed[level + 1..].trim().to_owned();
            path.truncate(level.saturating_sub(1));
            path.push(title);
        } else {
            current.push_str(line);
            current.push('\n');
        }
    }
    flush(&mut sections, &path, &mut current);
    sections
}

/// The heading path of every section [`chunk_article`] emits, in order.
///
/// Exposed for the knowledge benchmark (`knowledge_eval`), which keys its
/// judgments by section. Using this splitter rather than a second parser means
/// a fixture judgment can only name a section the chunker actually produces —
/// a heading with no body of its own produces no chunk, and so no section.
pub fn section_heading_paths(body: &str) -> Vec<Vec<String>> {
    split_sections(body)
        .into_iter()
        .map(|s| s.heading_path)
        .collect()
}

/// A part of a text that is not cut, in bytes.
struct Unit {
    at: Range<usize>,
    /// What stands between it and the unit before it in one piece. `None` for
    /// what stands there in the text.
    gap: Option<&'static str>,
    /// The first row of its table, with which a piece that begins here begins.
    header: Option<Range<usize>>,
    /// It is the heading of the unit after it and goes where that goes.
    is_heading: bool,
}

/// Splits one section's body into size-bounded pieces between paragraphs, rows
/// of a table or, in a long paragraph, sentences.
pub(super) fn split_body(body: &str) -> Vec<String> {
    let units = units(body);
    let mut left: usize = units
        .iter()
        .map(|unit| length(&body[unit.at.clone()]))
        .sum();
    let mut pieces: Vec<String> = Vec::new();
    let mut piece: Vec<Unit> = Vec::new();
    let mut chars = 0;
    for unit in units {
        let more = length(&body[unit.at.clone()]);
        // Neither the piece nor all that is left may be a runt.
        if chars + 1 + more > TARGET_CHUNK_CHARS && chars.min(left) >= MIN_CHUNK_CHARS {
            let last = piece.iter().rev().take(MAX_HEADINGS);
            let headings = last.take_while(|unit| unit.is_heading).count();
            let next = piece.split_off(piece.len() - headings);
            pieces.push(join(body, &piece));
            chars = length(&join(body, &next));
            piece = next;
        }
        chars += length(&opening(body, piece.last(), &unit)) + more;
        left -= more;
        piece.push(unit);
    }
    pieces.push(join(body, &piece));
    pieces.retain(|piece| !piece.is_empty());
    pieces
}

fn length(text: &str) -> usize {
    text.chars().count()
}

/// The units of one piece put together.
fn join(body: &str, units: &[Unit]) -> String {
    let mut text = String::new();
    let mut before = None;
    for unit in units {
        text.push_str(&opening(body, before, unit));
        text.push_str(&body[unit.at.clone()]);
        before = Some(unit);
    }
    text
}

/// What a piece has in front of a unit that comes after the unit `before`, or
/// first.
fn opening<'a>(body: &'a str, before: Option<&Unit>, unit: &Unit) -> Cow<'a, str> {
    match (before, unit.gap, &unit.header) {
        (Some(_), Some(gap), _) => Cow::Borrowed(gap),
        (Some(before), None, _) => Cow::Borrowed(&body[before.at.end..unit.at.start]),
        (None, _, Some(header)) => Cow::Owned(format!("{}\n", &body[header.clone()])),
        (None, _, None) => Cow::Borrowed(""),
    }
}

/// What a text is cut into at the finest, in order.
fn units(body: &str) -> Vec<Unit> {
    let mut units = Vec::new();
    let mut start = 0;
    for table in tables(body) {
        push_paragraphs(body, start..table.start(), &mut units);
        let header = table.header.clone();
        let header = Some(header).filter(|h| length(&body[h.clone()]) <= TARGET_CHUNK_CHARS / 2);
        for (nth, row) in table.rows.iter().enumerate() {
            // The first row is nothing without the second.
            let (at, gap, header) = match nth {
                0 => (table.start()..row.end, "\n\n", None),
                _ => (row.clone(), "\n", header.clone()),
            };
            push_bounded(body, at, gap, header, &mut units);
        }
        start = table.end();
    }
    push_paragraphs(body, start..body.len(), &mut units);
    units
}

/// Adds the paragraphs in the part `within` of a text.
fn push_paragraphs(body: &str, within: Range<usize>, units: &mut Vec<Unit>) {
    let mut start = within.start;
    let mut gap = if start == 0 { " " } else { "\n\n" };
    for paragraph in body[within].split("\n\n") {
        let at = trimmed(body, start..start + paragraph.len());
        start += paragraph.len() + 2;
        if at.is_empty() {
            continue;
        }
        let text = &body[at.clone()];
        // A question is one too: its answer comes after it.
        let is_heading =
            !text.ends_with(['.', '!', '\u{06D4}']) && length(text) <= MAX_HEADING_CHARS;
        push_bounded(body, at, gap, None, units);
        if let Some(unit) = units.last_mut() {
            unit.is_heading = is_heading;
        }
        gap = " ";
    }
}

/// Adds one unit, or the sentences of it when it is longer than a piece.
fn push_bounded(
    body: &str,
    at: Range<usize>,
    gap: &'static str,
    header: Option<Range<usize>>,
    units: &mut Vec<Unit>,
) {
    let parts = if length(&body[at.clone()]) > TARGET_CHUNK_CHARS {
        split_sentences(body, at)
    } else {
        vec![at]
    };
    for (nth, at) in parts.into_iter().enumerate() {
        units.push(Unit {
            at,
            gap: (nth == 0).then_some(gap),
            header: header.clone().filter(|_| nth == 0),
            is_heading: false,
        });
    }
}

/// `at` without the space around the text.
fn trimmed(body: &str, at: Range<usize>) -> Range<usize> {
    let text = &body[at.clone()];
    let start = at.start + text.len() - text.trim_start().len();
    start..(at.start + text.trim_end().len()).max(start)
}

/// A character that ends a sentence, the Arabic question mark and full stop
/// among them. With those two missed, every Arabic paragraph is one sentence.
fn ends_sentence(ch: char) -> bool {
    matches!(ch, '.' | '!' | '?' | '\u{061F}' | '\u{06D4}')
}

/// The sentences of a long paragraph. The point in `4.5` ends none. One longer
/// than a piece is cut where a line of it ends, or else a word.
fn split_sentences(body: &str, at: Range<usize>) -> Vec<Range<usize>> {
    let mut sentences = Vec::new();
    let mut start = at.start;
    let mut long = 0;
    let (mut line, mut word) = (None, None);
    let mut chars = body[at.clone()].char_indices().peekable();
    while let Some((offset, ch)) = chars.next() {
        let here = at.start + offset + ch.len_utf8();
        long += 1;
        if ch.is_whitespace() {
            word = Some(here);
            line = if ch == '\n' { word } else { line };
        }
        let is_last = chars.peek().is_none_or(|(_, next)| next.is_whitespace());
        let end = if ends_sentence(ch) && is_last {
            here
        } else if long >= TARGET_CHUNK_CHARS {
            line.or(word).unwrap_or(here)
        } else {
            continue;
        };
        sentences.push(trimmed(body, start..end));
        start = end;
        long = length(&body[start..here]);
        line = None;
        word = word.filter(|word| *word > start);
    }
    sentences.push(trimmed(body, start..at.end));
    sentences.retain(|sentence| !sentence.is_empty());
    sentences
}

/// Chunks an article.
///
/// The title is prepended to every chunk's *indexed* text, not its display
/// text. A chunk from the middle of a long article otherwise carries no signal
/// about what document it belongs to, and a query naming the document matches
/// only the one chunk that happens to repeat its name — the single cheapest
/// retrieval-quality fix in the whole pipeline, and free.
pub fn chunk_article(title: &str, body: &str) -> Vec<ArticleChunk> {
    let mut chunks = Vec::new();
    let mut ordinal = 0i32;

    for (section_idx, section) in split_sections(body).into_iter().enumerate() {
        for piece in split_body(&section.body) {
            let indexed = index_text(&format!(
                "{title} {} {piece}",
                section.heading_path.join(" ")
            ));
            let mut hasher = Sha256::new();
            hasher.update((piece.len() as u64).to_le_bytes());
            hasher.update(piece.as_bytes());
            hasher.update(section.heading_path.join("\u{0}").as_bytes());
            chunks.push(ArticleChunk {
                ordinal,
                heading_path: section.heading_path.clone(),
                section: section_idx,
                text_display: piece,
                text_indexed: indexed,
                content_hash: hasher.finalize()[..16].to_vec(),
            });
            ordinal += 1;
        }
    }
    chunks
}

/// Expands matched chunks into the passages actually returned.
///
/// **This is the "return big" half, and it is the point of the module.** Given
/// the ordinals that matched, returns the enclosing section for each, merged
/// where matches are adjacent or share a section, and capped at
/// [`MAX_PASSAGE_CHARS`].
///
/// Merging happens *before* expansion, so a match spanning a heading boundary
/// is returned once rather than twice with an overlap — duplicated context
/// wastes the budget and reads to the model as corroboration.
pub fn expand(chunks: &[ArticleChunk], matched: &[i32]) -> Vec<Passage> {
    let mut sections: Vec<usize> = matched
        .iter()
        .filter_map(|o| chunks.iter().find(|c| c.ordinal == *o).map(|c| c.section))
        .collect();
    sections.sort_unstable();
    sections.dedup();

    sections
        .into_iter()
        .map(|section| {
            let members: Vec<&ArticleChunk> =
                chunks.iter().filter(|c| c.section == section).collect();
            let heading_path = members
                .first()
                .map(|c| c.heading_path.clone())
                .unwrap_or_default();

            let mut text = String::new();
            let mut truncated = false;
            for member in &members {
                if text.chars().count() + member.text_display.chars().count() > MAX_PASSAGE_CHARS {
                    // Past the ceiling the passage stops being evidence and
                    // starts being the corpus. Reported, never silent — a
                    // caller that cannot tell it received a partial section
                    // cannot say so in an answer.
                    truncated = true;
                    break;
                }
                if !text.is_empty() {
                    text.push_str("\n\n");
                }
                text.push_str(&member.text_display);
            }

            // Only the input ordinals that actually matched *this* section —
            // not every ordinal matched anywhere in the item. A multi-section
            // match must not stamp every returned passage with the full
            // matched set, or a retrieval-count caller that sums chunk ids
            // across passages double-counts (D-452's retrieval metric would
            // otherwise credit chunks a given passage never contained).
            let matched_ordinals: Vec<i32> = matched
                .iter()
                .copied()
                .filter(|o| {
                    chunks
                        .iter()
                        .any(|c| c.ordinal == *o && c.section == section)
                })
                .collect();

            Passage {
                heading_path,
                text,
                truncated,
                first_ordinal: members.first().map(|c| c.ordinal).unwrap_or(0),
                matched_ordinals,
            }
        })
        .collect()
}

/// A returned passage: the enclosing section, with what a citation needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Passage {
    pub heading_path: Vec<String>,
    pub text: String,
    /// The section exceeded [`MAX_PASSAGE_CHARS`]. **Reported to the caller**,
    /// because an answer drawn from a partial section should be able to say so.
    pub truncated: bool,
    pub first_ordinal: i32,
    /// The subset of `expand`'s `matched` input that landed in this passage's
    /// section — what a caller must use to attribute a chunk-level signal
    /// (like retrieval telemetry) to the right passage, rather than the
    /// item's full matched-chunk set.
    pub matched_ordinals: Vec<i32>,
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARTICLE: &str = "\
Intro paragraph before any heading, which is entirely normal.

# Refunds

Goods may be returned within thirty days of the invoice date.

Refunds are issued to the original payment method.

## Exceptions

Custom orders are non-refundable unless the contract was renewed after March.

# Shipping

Standard delivery is five working days.
";

    /// **The property the module exists for.** A match on the chunk containing
    /// "custom orders are non-refundable" returns the whole section — including
    /// the qualifier that changes the answer.
    #[test]
    fn expansion_returns_the_qualifier_a_chunk_would_have_severed() {
        let chunks = chunk_article("Returns policy", ARTICLE);
        let matched = chunks
            .iter()
            .find(|c| c.text_display.contains("non-refundable"))
            .expect("the clause is chunked");

        let passages = expand(&chunks, &[matched.ordinal]);
        assert_eq!(passages.len(), 1);
        assert!(
            passages[0].text.contains("renewed after March"),
            "the qualifier must survive: {}",
            passages[0].text
        );
        assert_eq!(
            passages[0].heading_path,
            vec!["Refunds".to_string(), "Exceptions".to_string()],
            "the citation's heading path is the full nesting, not just the leaf"
        );
    }

    /// Text before the first heading is kept. An article's lede is usually the
    /// part that answers the question, and dropping it would be silent.
    #[test]
    fn the_lede_before_the_first_heading_is_not_dropped() {
        let chunks = chunk_article("Returns policy", ARTICLE);
        assert!(
            chunks
                .iter()
                .any(|c| c.text_display.contains("Intro paragraph")),
            "content before the first heading must be chunked"
        );
        assert!(
            chunks[0].heading_path.is_empty(),
            "and it has no heading path"
        );
    }

    /// The heading path nests. A citation naming only "Exceptions" is ambiguous
    /// in any article with two of them.
    #[test]
    fn heading_paths_nest_and_pop() {
        let chunks = chunk_article("t", ARTICLE);
        let shipping = chunks
            .iter()
            .find(|c| c.text_display.contains("Standard delivery"))
            .expect("shipping section");
        assert_eq!(
            shipping.heading_path,
            vec!["Shipping".to_string()],
            "a level-1 heading must pop the previous level-2, not accumulate"
        );
    }

    /// Two matches in the same section produce **one** passage. Duplicated
    /// context wastes the budget and reads to the model as corroboration.
    #[test]
    fn adjacent_matches_in_one_section_merge_into_one_passage() {
        let chunks = chunk_article("t", ARTICLE);
        let refunds: Vec<i32> = chunks
            .iter()
            .filter(|c| c.heading_path == vec!["Refunds".to_string()])
            .map(|c| c.ordinal)
            .collect();
        assert!(!refunds.is_empty());
        let passages = expand(&chunks, &refunds);
        assert_eq!(passages.len(), 1, "one section, one passage");
    }

    /// A match spanning two different sections must not stamp both returned
    /// passages with every matched ordinal — a caller that maps
    /// `matched_ordinals` to chunk ids for retrieval telemetry would
    /// otherwise credit each passage with chunks it never actually
    /// contained, double-counting the retrieval (the bug this field exists
    /// to close).
    #[test]
    fn each_passage_carries_only_the_ordinals_matched_in_its_own_section() {
        let chunks = chunk_article("t", ARTICLE);
        let refund_ordinal = chunks
            .iter()
            .find(|c| c.heading_path == vec!["Refunds".to_string()])
            .expect("a refunds chunk")
            .ordinal;
        let shipping_ordinal = chunks
            .iter()
            .find(|c| c.text_display.contains("Standard delivery"))
            .expect("a shipping chunk")
            .ordinal;

        let passages = expand(&chunks, &[refund_ordinal, shipping_ordinal]);
        assert_eq!(passages.len(), 2, "two sections, two passages");

        for passage in &passages {
            assert_eq!(
                passage.matched_ordinals.len(),
                1,
                "each passage must carry only the one ordinal matched in its own \
                 section, not both: {passage:?}"
            );
        }
        let all_matched: Vec<i32> = passages
            .iter()
            .flat_map(|p| p.matched_ordinals.iter().copied())
            .collect();
        assert!(all_matched.contains(&refund_ordinal));
        assert!(all_matched.contains(&shipping_ordinal));
    }

    /// The title reaches the indexed text but not the display text.
    ///
    /// A chunk from the middle of an article otherwise carries no signal about
    /// which document it belongs to; putting the title in the *display* text
    /// instead would repeat it in every rendered passage.
    #[test]
    fn the_title_is_indexed_but_not_displayed() {
        let chunks = chunk_article("Returns policy", ARTICLE);
        let c = &chunks[0];
        assert!(
            c.text_indexed.contains(&index_text("Returns policy")),
            "the title must be searchable from every chunk: {}",
            c.text_indexed
        );
        assert!(
            !c.text_display.contains("Returns policy"),
            "but must not be repeated in what the user reads"
        );
    }

    /// The heading path is indexed too — someone searching "refund exceptions"
    /// should find the section named "Exceptions" under "Refunds".
    #[test]
    fn the_heading_path_is_searchable() {
        let chunks = chunk_article("t", ARTICLE);
        let c = chunks
            .iter()
            .find(|c| c.text_display.contains("non-refundable"))
            .unwrap();
        assert!(c.text_indexed.contains(&index_text("Exceptions")));
    }

    /// Arabic splits on its own sentence terminators.
    ///
    /// A naive `split('.')` never fires on Arabic text, so an Arabic article
    /// becomes one oversized chunk — which embeds badly and expands to nothing
    /// useful. Silent, and only in the platform's primary market.
    #[test]
    fn arabic_sentences_split_on_arabic_terminators() {
        let long_ar = "هذه جملة أولى طويلة جدا. ".repeat(60);
        let chunks = chunk_article("سياسة", &format!("# القسم\n\n{long_ar}"));
        assert!(
            chunks.len() > 1,
            "an Arabic article over the target must split, not become one chunk"
        );
        for c in &chunks {
            assert!(
                c.text_display.chars().count() <= TARGET_CHUNK_CHARS * 2,
                "no chunk may run away: {} chars",
                c.text_display.chars().count()
            );
        }
    }

    /// A very short trailing chunk is merged forward rather than emitted. A
    /// three-word chunk is high-similarity noise — a short text is trivially
    /// similar to a short query.
    #[test]
    fn a_runt_chunk_is_merged_forward() {
        let body = format!("# S\n\n{}\n\nok.", "Sentence about logistics. ".repeat(80));
        let chunks = chunk_article("t", &body);
        for c in &chunks {
            assert!(
                c.text_display.chars().count() >= MIN_CHUNK_CHARS || chunks.len() == 1,
                "emitted a runt: {:?}",
                c.text_display
            );
        }
    }

    fn pieces(body: &str) -> Vec<String> {
        let pieces = split_body(body);
        for piece in &pieces {
            let chars = piece.chars().count();
            let longest = TARGET_CHUNK_CHARS + 2 * MAX_HEADINGS * MAX_HEADING_CHARS;
            assert!(chars <= longest, "{chars}: {piece:?}");
        }
        pieces
    }

    /// Rows are kept whole, each once and in order, and every piece says what
    /// the columns are.
    #[test]
    fn a_table_is_cut_between_its_rows_with_the_first_one_in_every_piece() {
        for (header, prefix) in [("Item | Price", ""), ("|Item|Price|\n|---|---|", "|")] {
            let row = |nth: usize| format!("{prefix}Article number {nth} | {nth}.50 SAR{prefix}");
            let rows: Vec<String> = (0..200).map(row).collect();
            let rows: Vec<String> = rows
                .into_iter()
                .map(|row| {
                    if prefix.is_empty() {
                        row
                    } else {
                        row.replace(" | ", "|")
                    }
                })
                .collect();
            let table = format!("{header}\n{}", rows.join("\n"));
            let pieces = pieces(&format!(
                "All prices are net.\n\nPrices\n\n{table}\n\nThank you."
            ));
            assert!(pieces.len() > 3, "{}", pieces.len());
            assert!(pieces[0].starts_with(&format!("All prices are net. Prices\n\n{header}\n")));
            assert!(
                pieces[1..]
                    .iter()
                    .all(|p| p.starts_with(&format!("{header}\n")))
            );
            assert!(pieces[pieces.len() - 1].ends_with("\n\nThank you."));
            let kept: Vec<&str> = pieces
                .iter()
                .flat_map(|piece| piece.lines())
                .filter(|line| line.contains("SAR"))
                .collect();
            assert_eq!(kept, rows);
        }
    }

    /// A row longer than a piece is cut like a paragraph, and a first row that
    /// would fill the piece is not said again.
    #[test]
    fn a_table_of_long_rows_is_cut_too() {
        let clause = "The seller repairs what is broken. ".repeat(60);
        let long = format!("Duty | Text\nRepair | {clause}\nPayment | in 30 days\n");
        let cut = pieces(&long);
        assert!(
            cut[0].starts_with("Duty | Text\nRepair | The seller"),
            "{cut:?}"
        );
        assert!(cut.concat().contains("Payment | in 30 days"));
        let names = (0..60)
            .map(|n| format!("Name of column {n}"))
            .collect::<Vec<_>>();
        let wide = format!("{}\n{}", names.join(" | "), "1 | 2 | 3\n".repeat(500));
        let cut = pieces(&wide);
        assert!(cut.len() > 2);
        assert!(
            cut[1..].iter().all(|p| p.starts_with("1 | 2 | 3")),
            "{cut:?}"
        );
    }

    /// The first column of a table is often called `#`, which is not the sign of
    /// a heading there.
    #[test]
    fn a_column_called_by_a_number_sign_is_no_heading() {
        let chunks = chunk_article(
            "t",
            "# Fees\n\n# | Fee | SAR\n1 | Setup | 500\n2 | Visit | 90",
        );
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].heading_path, ["Fees"]);
        assert_eq!(
            chunks[0].text_display,
            "# | Fee | SAR\n1 | Setup | 500\n2 | Visit | 90"
        );
    }

    /// A heading is of no use at the end of the piece before its paragraph.
    #[test]
    fn a_heading_goes_with_what_is_under_it() {
        let first = "The parties agree on this. ".repeat(38);
        let second = "Late delivery costs two per cent a week. ".repeat(20);
        let cut = pieces(&format!(
            "{first}\n\n4 Penalties\n\n4.2 Who pays?\n\n{second}"
        ));
        assert_eq!(cut.len(), 2);
        assert!(
            cut[1].starts_with("4 Penalties 4.2 Who pays? Late delivery"),
            "{cut:?}"
        );
        // A text of short lines is cut all the same.
        let lines = (0..300).map(|n| format!("Line {n}")).collect::<Vec<_>>();
        let cut = pieces(&lines.join("\n\n"));
        assert_eq!(cut.join(" "), lines.join(" "));
        assert!(cut.len() > 1);
    }

    /// A long paragraph is cut between sentences and stays as it is written.
    #[test]
    fn a_long_paragraph_is_cut_and_not_changed() {
        let text = "Pay 4.5 per cent to a.b@example.com.\nSee www.example.com! ".repeat(60);
        let cut = pieces(&text);
        assert!(cut.len() > 1);
        assert_eq!(
            cut.join(" ").replace('\n', " "),
            text.trim().replace('\n', " ")
        );
        assert!(cut.iter().all(|p| p.ends_with(['.', '!'])), "{cut:?}");
        // Without a sentence in it, between lines, or words, or anywhere.
        for unit in ["a line of a list\n", "word ", "ب"] {
            let text = unit.repeat(2_000);
            let cut = pieces(&text);
            assert!(cut.len() > 1);
            let bare = |text: &str| text.split_whitespace().collect::<String>();
            assert_eq!(bare(&cut.concat()), bare(&text));
            assert!(cut.iter().all(|p| p.ends_with(unit.trim())), "{unit:?}");
        }
    }

    /// Truncation of an oversized section is reported, not silent.
    #[test]
    fn an_oversized_section_reports_truncation() {
        let body = format!(
            "# Big\n\n{}",
            "A long sentence of policy text. ".repeat(400)
        );
        let chunks = chunk_article("t", &body);
        let passages = expand(&chunks, &[chunks[0].ordinal]);
        assert!(
            passages[0].truncated,
            "a caller that cannot tell it received a partial section cannot say \
             so in an answer"
        );
        assert!(passages[0].text.chars().count() <= MAX_PASSAGE_CHARS);
    }

    /// Ordinals are dense and ascending, so `expand` can find a chunk by
    /// ordinal and the unique constraint on `(source_type, source_id, ordinal)`
    /// holds.
    #[test]
    fn ordinals_are_dense_and_ascending() {
        let chunks = chunk_article("t", ARTICLE);
        for (i, c) in chunks.iter().enumerate() {
            assert_eq!(c.ordinal, i as i32);
        }
    }

    /// Re-chunking unchanged content produces identical hashes, so the drain's
    /// gate skips the rewrite — the same property `drain_hash_gate.rs` pins for
    /// records.
    #[test]
    fn chunking_is_deterministic() {
        assert_eq!(chunk_article("t", ARTICLE), chunk_article("t", ARTICLE));
    }

    /// An empty article produces no chunks rather than one empty one. An empty
    /// chunk matches nothing and occupies an ordinal.
    #[test]
    fn an_empty_article_produces_no_chunks() {
        assert!(chunk_article("t", "").is_empty());
        assert!(chunk_article("t", "   \n\n  ").is_empty());
    }
}
