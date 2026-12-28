//! From the characters of a page to its lines of text.

use hayro_interpret::kurbo::Point;

use super::collect::{Glyph, Rule};
use super::order::{Kind, Piece, is_mark, is_rtl, ligature_backwards, plain, read};

/// A character laid flat: its line runs left to right, down the page.
#[derive(Debug, Clone)]
struct Flat {
    x0: f64,
    x1: f64,
    y: f64,
    size: f64,
    text: String,
    replaced: bool,
}

/// A piece of a line with no wide gap in it: a line of a column, or a cell.
#[derive(Debug, Clone)]
pub struct Span {
    pub x0: f64,
    pub x1: f64,
    pub y: f64,
    pub size: f64,
    pub text: String,
    /// Letters read right to left, and left to right.
    pub rtl: usize,
    pub ltr: usize,
}

/// A gap wider than this part of the font's height ends a span.
const SPAN_GAP: f64 = 0.7;
/// The widest space in a stretched line.
const WIDEST_SPACE: f64 = 1.6;
/// The most vowel signs times letters matched on one line.
const MAX_PAIRS: usize = 4_000_000;
/// A gap wider than this part of the font's height is a space.
const WORD_GAP: f64 = 0.15;

/// The characters of the page in groups that run the same way, the largest
/// first, each turned so that its lines run left to right. A line of a page
/// scanned a little askew is straightened.
fn turned(glyphs: &[Glyph]) -> Vec<(f64, Vec<Flat>)> {
    // Every group is a whole number of ten-degree steps.
    let mut groups: Vec<(i64, Vec<&Glyph>)> = Vec::new();
    for glyph in glyphs {
        let run = glyph.to - glyph.from;
        let angle = if run.hypot() < 0.01 {
            0.0
        } else {
            run.y.atan2(run.x).to_degrees()
        };
        let key = ((angle / 10.0).round() as i64).rem_euclid(36);
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, list)) => list.push(glyph),
            None => groups.push((key, vec![glyph])),
        }
    }
    groups.sort_by_key(|(_, list)| std::cmp::Reverse(list.len()));
    groups
        .into_iter()
        .map(|(key, list)| {
            let mut angles: Vec<f64> = list
                .iter()
                .map(|g| g.to - g.from)
                .filter(|run| run.hypot() >= 0.01)
                .map(|run| run.y.atan2(run.x))
                .collect();
            angles.sort_by(f64::total_cmp);
            let mut angle = angles.get(angles.len() / 2).copied().unwrap_or(0.0);
            if key == 0 && angle.abs() < 0.002 {
                angle = 0.0;
            }
            let (sin, cos) = (-angle).sin_cos();
            let flat = list
                .into_iter()
                .map(|g| {
                    let x = |p: Point| p.x * cos - p.y * sin;
                    let y = g.from.x * sin + g.from.y * cos;
                    let (a, b) = (x(g.from), x(g.to));
                    Flat {
                        x0: a.min(b),
                        x1: a.max(b),
                        y,
                        size: g.size,
                        text: g.text.clone(),
                        replaced: g.replaced,
                    }
                })
                .collect();
            (angle, flat)
        })
        .collect()
}

/// Votes on whether the file writes its ligatures backwards.
#[derive(Debug, Clone, Copy, Default)]
pub struct Ligatures {
    pub backwards: u32,
    pub forwards: u32,
}

impl Ligatures {
    fn count(glyphs: &[Glyph]) -> Self {
        let mut votes = Self::default();
        for glyph in glyphs.iter().filter(|g| !g.replaced) {
            match ligature_backwards(&plain(&glyph.text)) {
                Some(true) => votes.backwards += 1,
                Some(false) => votes.forwards += 1,
                None => {}
            }
        }
        votes
    }
}

/// The text of one drawn character as typed.
fn typed(flat: &Flat, backwards: bool) -> String {
    let text = plain(&flat.text);
    if backwards
        && !flat.replaced
        && text.chars().count() > 1
        && text.chars().all(|c| is_rtl(c) || is_mark(c))
    {
        return text.chars().rev().collect();
    }
    text
}

/// The page's spans, in groups that run the same way: the main text first.
/// `votes` carries what earlier pages said about the file's ligatures.
pub fn spans(glyphs: &[Glyph], down: &[Rule], votes: &mut Ligatures) -> Vec<Vec<Span>> {
    let mut down = down.to_vec();
    down.sort_by(|a, b| a.at.total_cmp(&b.at));
    let page = Ligatures::count(glyphs);
    votes.backwards += page.backwards;
    votes.forwards += page.forwards;
    let of = if page.backwards + page.forwards > 0 {
        page
    } else {
        *votes
    };
    let backwards = of.backwards > of.forwards;
    let (mut rtl, mut ltr) = (0usize, 0usize);
    for c in glyphs.iter().flat_map(|g| g.text.chars()) {
        rtl += usize::from(is_rtl(c));
        ltr += usize::from(c.is_alphabetic() && !is_rtl(c));
    }
    turned(glyphs)
        .into_iter()
        .map(|(angle, flat)| {
            let rules: &[Rule] = if angle == 0.0 { &down } else { &[] };
            let mut raw = split(flat, rules);
            attach_small(&mut raw);
            raw.into_iter()
                .filter_map(|line| finish(line, backwards, rtl > ltr))
                .collect::<Vec<Span>>()
        })
        .filter(|spans| !spans.is_empty())
        .collect()
}

/// Characters on one baseline with no wide gap and no ruled line between.
struct Raw {
    glyphs: Vec<Flat>,
    x0: f64,
    x1: f64,
    y: f64,
    size: f64,
}

impl Raw {
    fn of(glyphs: Vec<Flat>) -> Option<Self> {
        let seen: Vec<&Flat> = glyphs
            .iter()
            .filter(|g| !g.text.trim().is_empty())
            .collect();
        let first = seen.first()?;
        let mut sizes: Vec<f64> = seen.iter().map(|g| g.size).collect();
        sizes.sort_by(f64::total_cmp);
        Some(Self {
            x0: seen.iter().map(|g| g.x0).fold(f64::INFINITY, f64::min),
            x1: seen.iter().map(|g| g.x1).fold(f64::NEG_INFINITY, f64::max),
            y: first.y,
            size: sizes[sizes.len() / 2],
            glyphs,
        })
    }
}

fn split(mut flat: Vec<Flat>, down: &[Rule]) -> Vec<Raw> {
    flat.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x0.total_cmp(&b.x0)));
    let mut out = Vec::new();
    let mut line: Vec<Flat> = Vec::new();
    let mut start = 0.0;
    let mut last = 0.0;
    for glyph in flat {
        let small = line.last().map_or(glyph.size, |g| g.size.min(glyph.size));
        let near = glyph.y - last <= 0.12 * small && glyph.y - start <= 0.25 * small;
        if !line.is_empty() && !near {
            split_line(std::mem::take(&mut line), down, &mut out);
        }
        if line.is_empty() {
            start = glyph.y;
        }
        last = glyph.y;
        line.push(glyph);
    }
    split_line(line, down, &mut out);
    out
}

/// The gap that ends a span on this line. A line stretched to fill its column
/// has wide spaces, all much the same; the gaps of a line of cells differ.
fn span_gap(line: &[Flat]) -> f64 {
    let mut gaps: Vec<f64> = Vec::new();
    let mut end = f64::NEG_INFINITY;
    for glyph in line.iter().filter(|g| !g.text.trim().is_empty()) {
        let gap = (glyph.x0 - end) / glyph.size;
        if end.is_finite() && gap > WORD_GAP {
            gaps.push(gap);
        }
        end = end.max(glyph.x1);
    }
    gaps.sort_by(f64::total_cmp);
    let at = |share: f64| gaps[((gaps.len() - 1) as f64 * share) as usize];
    if gaps.len() < 3 || at(0.75) > 1.6 * at(0.25) {
        return SPAN_GAP;
    }
    (1.8 * at(0.5)).clamp(SPAN_GAP, WIDEST_SPACE)
}

fn split_line(mut line: Vec<Flat>, down: &[Rule], out: &mut Vec<Raw>) {
    line.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    let widest = span_gap(&line);
    let mut span: Vec<Flat> = Vec::new();
    let mut end = f64::NEG_INFINITY;
    for glyph in line {
        if glyph.text.trim().is_empty() {
            span.push(glyph);
            continue;
        }
        let gap = glyph.x0 - end;
        // Two numbers side by side are two cells sooner than two words are.
        let digit = |g: &Flat| g.text.chars().all(char::is_numeric);
        let numbers = digit(&glyph)
            && span
                .iter()
                .rev()
                .find(|g| !g.text.trim().is_empty())
                .is_some_and(digit);
        let widest = if numbers { SPAN_GAP } else { widest };
        let ruled = || {
            let near = down.partition_point(|r| r.at <= end - 1.0);
            down[near..]
                .iter()
                .take_while(|r| r.at < glyph.x0 + 1.0)
                .any(|r| r.from <= glyph.y - 0.3 * glyph.size && r.to >= glyph.y - 0.3 * glyph.size)
        };
        if end.is_finite() && gap > 0.0 && (gap > widest * glyph.size || ruled()) {
            out.extend(Raw::of(std::mem::take(&mut span)));
        }
        // The same character drawn twice to look bold is one character.
        let twice = span.iter().rev().take(4).any(|g| {
            g.text == glyph.text && (g.x0 - glyph.x0).abs() < 0.3 * (glyph.x1 - glyph.x0).max(0.5)
        });
        end = end.max(glyph.x1);
        if !twice {
            span.push(glyph);
        }
    }
    out.extend(Raw::of(span));
}

/// Raised and lowered characters join the line they belong to.
fn attach_small(lines: &mut Vec<Raw>) {
    if lines.len() > 4_000 {
        return;
    }
    let mut at = 0;
    while at < lines.len() {
        let small = &lines[at];
        let host = lines.iter().enumerate().position(|(i, line)| {
            i != at
                && small.size <= 0.82 * line.size
                && small.size >= 0.4 * line.size
                && small.x1 - small.x0 <= 3.0 * line.size
                && small.x0 >= line.x0 - 0.6 * line.size
                && small.x0 <= line.x1 + 0.4 * line.size
                && (small.y - line.y) >= -0.75 * line.size
                && (small.y - line.y) <= 0.35 * line.size
        });
        if let Some(host) = host {
            let small = lines.remove(at);
            let line = &mut lines[if host > at { host - 1 } else { host }];
            line.x0 = line.x0.min(small.x0);
            line.x1 = line.x1.max(small.x1);
            line.glyphs.extend(small.glyphs);
            line.glyphs.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        } else {
            at += 1;
        }
    }
}

/// The span's text in reading order.
fn finish(line: Raw, backwards: bool, page_rtl: bool) -> Option<Span> {
    let mut pieces: Vec<(Piece, f64, f64)> = Vec::new();
    let mut marks: Vec<(String, f64)> = Vec::new();
    let mut spaces: Vec<f64> = Vec::new();
    for glyph in &line.glyphs {
        let text = typed(glyph, backwards);
        if text.is_empty() && !glyph.text.trim().is_empty() {
            // A stroke that stretches a word: no letter, and no space either.
            pieces.push((
                Piece {
                    text,
                    kind: Kind::Rtl,
                },
                glyph.x0,
                glyph.x1,
            ));
        } else if text.trim().is_empty() {
            spaces.push((glyph.x0 + glyph.x1) / 2.0);
        } else if text.chars().all(is_mark) {
            marks.push((text, (glyph.x0 + glyph.x1) / 2.0));
        } else {
            pieces.push((Piece::new(text.trim()), glyph.x0, glyph.x1));
        }
    }
    if marks.len() * pieces.len() > MAX_PAIRS {
        marks.clear();
    }
    for (mark, x) in marks {
        let base = pieces.iter_mut().min_by(|a, b| {
            let far = |p: &(Piece, f64, f64)| (p.1 - x).max(x - p.2).max(0.0);
            far(a).total_cmp(&far(b))
        });
        if let Some((piece, ..)) = base {
            piece.text.push_str(&mark);
        }
    }
    let size = line.size;
    // Letters set apart on purpose are not words of one letter.
    let mut gaps: Vec<f64> = pieces.windows(2).map(|p| p[1].1 - p[0].2).collect();
    gaps.sort_by(f64::total_cmp);
    let usual = gaps.get(gaps.len() / 2).copied().unwrap_or(0.0).max(0.0);
    let space = if spaces.is_empty() && gaps.len() >= 4 && usual > 0.08 * size {
        1.7 * usual
    } else {
        WORD_GAP * size
    };
    let mut seen: Vec<Piece> = Vec::with_capacity(pieces.len() * 2);
    let mut end = f64::NEG_INFINITY;
    let mut spaces = spaces.into_iter().peekable();
    for (piece, x0, x1) in pieces {
        let mut typed_space = false;
        while spaces.next_if(|s| *s < (x0 + x1) / 2.0).is_some() {
            typed_space = true;
        }
        // A space drawn on top of a word's letters is not a space.
        let gap = x0 - end;
        if end.is_finite() && (gap > space || (typed_space && gap > 0.05 * size)) {
            seen.push(Piece::new(" "));
        }
        end = end.max(x1);
        seen.push(piece);
    }
    let count = |wanted: Kind| {
        seen.iter()
            .filter(|p| p.kind == wanted)
            .map(|p| p.text.chars().count())
            .sum::<usize>()
    };
    let (rtl, ltr) = (count(Kind::Rtl), count(Kind::Ltr));
    let from_right = if rtl > 0 && ltr > 0 {
        page_rtl || rtl > ltr
    } else if rtl > 0 {
        true
    } else if ltr > 0 {
        // An English line of an Arabic page, unless its full stop is on the left.
        page_rtl
            && seen.first().is_some_and(|p| p.kind == Kind::Other)
            && seen.last().is_some_and(|p| p.kind != Kind::Other)
    } else {
        page_rtl
    };
    let text = read(&seen, from_right).trim().to_owned();
    (!text.is_empty()).then_some(Span {
        x0: line.x0,
        x1: line.x1,
        y: line.y,
        size,
        text,
        rtl,
        ltr,
    })
}
