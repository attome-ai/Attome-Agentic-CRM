//! From the order characters stand on the page (left to right) to the order
//! they are read in. A PDF places Arabic letters where they are seen, so a
//! line of it has to be turned round, with the numbers and the Latin words in
//! it kept as they are.

use unicode_normalization::UnicodeNormalization;

/// What a piece of text is, for the direction it is read in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Letters read right to left.
    Rtl,
    /// Letters read left to right.
    Ltr,
    Digit,
    Space,
    /// Punctuation and signs.
    Other,
}

/// Whether `c` is read right to left: Hebrew, Arabic, Syriac, Thaana, N'Ko
/// and the Arabic and Hebrew presentation forms.
pub fn is_rtl(c: char) -> bool {
    matches!(c,
        '\u{5be}'..='\u{5f4}' | '\u{608}' | '\u{60b}' | '\u{61b}'..='\u{64a}'
        | '\u{66d}'..='\u{6ef}' | '\u{6fa}'..='\u{8ff}'
        | '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{fefc}')
}

/// Whether `c` sits on the letter before it (a vowel sign).
pub fn is_mark(c: char) -> bool {
    matches!(c,
        '\u{300}'..='\u{36f}' | '\u{591}'..='\u{5bd}' | '\u{610}'..='\u{61a}'
        | '\u{64b}'..='\u{65f}' | '\u{670}' | '\u{6d6}'..='\u{6dc}'
        | '\u{6df}'..='\u{6e4}' | '\u{6e7}' | '\u{6e8}' | '\u{6ea}'..='\u{6ed}'
        | '\u{fc5e}'..='\u{fc63}')
}

pub fn kind(text: &str) -> Kind {
    let mut found = Kind::Space;
    for c in text.chars() {
        if is_rtl(c) {
            return Kind::Rtl;
        }
        if c.is_numeric() {
            found = Kind::Digit;
        } else if c.is_alphabetic() {
            return Kind::Ltr;
        } else if found == Kind::Space && !c.is_whitespace() {
            found = Kind::Other;
        }
    }
    found
}

/// Characters as they are typed: a ligature becomes its letters and an Arabic
/// letter drawn in its joined shape becomes the plain letter, so a search
/// finds the word.
pub fn plain(text: &str) -> String {
    let joined = |c: char| matches!(c, '\u{fb00}'..='\u{fb06}' | '\u{fb50}'..='\u{fdff}' | '\u{fe70}'..='\u{fefc}');
    if !text
        .chars()
        .any(|c| joined(c) || c == '\u{a0}' || is_invisible(c))
    {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if joined(c) {
            let whole: String = std::iter::once(c).nfkc().collect();
            out.push_str(if whole.chars().any(is_mark) {
                whole.trim()
            } else {
                &whole
            });
        } else if c == '\u{a0}' {
            out.push(' ');
        } else if !is_invisible(c) {
            out.push(c);
        }
    }
    out
}

/// Marks that only steer how text is shown, and the stroke that stretches an
/// Arabic word to fill its line.
fn is_invisible(c: char) -> bool {
    matches!(c, '\u{640}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

/// How a file writes the text of a ligature. `Some(true)`: backwards. The
/// sign is lam-alef, the one ligature every Arabic font has: lam comes first
/// in the word, and no font joins an alef to the lam after it.
pub fn ligature_backwards(text: &str) -> Option<bool> {
    let mut letters = text.chars().filter(|c| !is_mark(*c));
    let (first, second) = (letters.next()?, letters.next()?);
    if letters.next().is_some() {
        return None;
    }
    let alef = |c: char| matches!(c, '\u{622}' | '\u{623}' | '\u{625}' | '\u{627}');
    match (first, second) {
        ('\u{644}', c) if alef(c) => Some(false),
        (c, '\u{644}') if alef(c) => Some(true),
        _ => None,
    }
}

/// A piece of a line, in the order it stands on the page.
#[derive(Debug, Clone, PartialEq)]
pub struct Piece {
    pub text: String,
    pub kind: Kind,
}

impl Piece {
    pub fn new(text: &str) -> Self {
        Self {
            text: text.to_owned(),
            kind: kind(text),
        }
    }
}

/// Signs that belong to the number or word they stand in: `4,750.00`,
/// `12/05/2026`, `VX-200`, `name@example.com`.
fn joins(text: &str) -> bool {
    text.chars().all(|c| {
        matches!(
            c,
            '.' | ','
                | ':'
                | '/'
                | '\\'
                | '-'
                | '\u{2010}'
                | '\u{2011}'
                | '\u{2212}'
                | '_'
                | '@'
                | '&'
                | '+'
                | '#'
                | '='
                | '?'
                | '~'
                | '\''
                | '\u{2019}'
                | '\u{66b}'
                | '\u{66c}'
        )
    })
}

/// The longest line that is put in order; no line of a document is longer.
const MAX_PIECES: usize = 4_000;

/// Units written after their number.
const UNITS: &[&str] = &[
    "kw", "kwh", "mw", "kva", "hz", "khz", "mhz", "kg", "mg", "km", "cm", "mm", "ml", "gb", "mb",
    "tb", "bar", "psi", "rpm", "btu", "hp", "pcs",
];

/// The text of a line whose pieces stand on the page in the order given,
/// left to right. `rtl`: the line is read from the right.
pub fn read(pieces: &[Piece], rtl: bool) -> String {
    let n = pieces.len();
    if n > MAX_PIECES {
        return pieces.iter().map(|p| p.text.as_str()).collect();
    }
    // 0: left to right, 1: right to left, 2: a left-to-right part inside it.
    let mut level = vec![u8::from(rtl); n];
    if rtl {
        // Runs of Latin letters and digits, with the signs and the spaces
        // between them, keep their order.
        let mut i = 0;
        while i < n {
            if !matches!(pieces[i].kind, Kind::Ltr | Kind::Digit) {
                i += 1;
                continue;
            }
            let start = i;
            let mut end = i;
            let mut latin = pieces[i].kind == Kind::Ltr;
            let mut j = i + 1;
            while j < n {
                match pieces[j].kind {
                    Kind::Rtl => break,
                    Kind::Ltr => {
                        latin = true;
                        end = j;
                    }
                    Kind::Digit => {
                        // Two numbers with a space between are two things,
                        // unless a Latin word is among them.
                        let near = pieces[end + 1..j].iter().all(|p| joins(&p.text));
                        let word = latin
                            || pieces[j..]
                                .iter()
                                .take_while(|p| p.kind != Kind::Rtl)
                                .any(|p| p.kind == Kind::Ltr);
                        if !near && !word && !is_phone(pieces, start) {
                            break;
                        }
                        end = j;
                    }
                    Kind::Space | Kind::Other => {}
                }
                j += 1;
            }
            for l in &mut level[start..=end] {
                *l = 2;
            }
            if start > 0 && pieces[start - 1].text == "+" && is_phone(pieces, start) {
                level[start - 1] = 2;
            }
            i = end + 1;
        }
    } else {
        // Arabic words inside an English line, with what is between them.
        let mut i = 0;
        while i < n {
            if pieces[i].kind != Kind::Rtl {
                i += 1;
                continue;
            }
            let start = i;
            let mut end = i;
            for (j, piece) in pieces.iter().enumerate().skip(i + 1) {
                match piece.kind {
                    Kind::Rtl => end = j,
                    Kind::Ltr => break,
                    _ => {}
                }
            }
            for (l, piece) in level[start..=end].iter_mut().zip(&pieces[start..=end]) {
                *l = if piece.kind == Kind::Digit { 2 } else { 1 };
            }
            // A sign between two digits stays with its number.
            for j in start + 1..end {
                if level[j - 1] == 2 && level[j + 1] == 2 && joins(&pieces[j].text) {
                    level[j] = 2;
                }
            }
            i = end + 1;
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    for wanted in [2u8, 1] {
        let mut i = 0;
        while i < n {
            if level[order[i]] < wanted {
                i += 1;
                continue;
            }
            let start = i;
            while i < n && level[order[i]] >= wanted {
                i += 1;
            }
            order[start..i].reverse();
        }
    }
    let mut out: Vec<(char, bool)> = Vec::new();
    for at in &order {
        out.extend(pieces[*at].text.chars().map(|c| (c, level[*at] == 1)));
    }
    units_after(&brackets(out))
}

/// Whether a telephone number written in groups starts at `start`, seen from
/// its left end: `+973 1712 3456` keeps its order in an Arabic line.
fn is_phone(pieces: &[Piece], start: usize) -> bool {
    let line: String = pieces[start..]
        .iter()
        .take_while(|p| p.kind == Kind::Digit || p.kind == Kind::Space || p.text == "-")
        .map(|p| p.text.as_str())
        .collect();
    let groups: Vec<&str> = line.split([' ', '-']).filter(|g| !g.is_empty()).collect();
    let digits: usize = groups.iter().map(|g| g.chars().count()).sum();
    let plus = start > 0 && pieces[start - 1].text == "+";
    groups.len() >= 2
        && (8..=15).contains(&digits)
        && (plus || groups[0].starts_with(['0', '\u{660}']))
}

/// The text with its brackets the right way round. A file gives the brackets
/// of a right-to-left line as typed or as the shapes seen on the page, which
/// are the other way round, so they are paired up: the first one opens, the
/// next one closes. `(char, right to left)`.
fn brackets(line: Vec<(char, bool)>) -> String {
    const PAIRS: [(char, char); 4] = [('(', ')'), ('[', ']'), ('{', '}'), ('\u{ab}', '\u{bb}')];
    let mut line = line;
    let last = line
        .iter()
        .rposition(|(c, _)| c.is_alphanumeric())
        .unwrap_or(0);
    let blank = |line: &[(char, bool)], at: Option<usize>| {
        at.and_then(|at| line.get(at))
            .is_none_or(|(c, _)| c.is_whitespace())
    };
    for (open, close) in PAIRS {
        let at: Vec<usize> = line
            .iter()
            .enumerate()
            .filter(|(_, (c, turned))| *turned && (*c == open || *c == close))
            .map(|(i, _)| i)
            .collect();
        if at.len() == 1 {
            // Its partner is on another line, or it closes a list number.
            let first = line[..at[0]].iter().all(|(c, _)| !c.is_alphanumeric());
            if first && last > at[0] {
                line[at[0]].0 = open;
            } else if last < at[0] {
                line[at[0]].0 = close;
            }
        } else {
            let even = at.len().is_multiple_of(2);
            for (i, at) in at.into_iter().enumerate() {
                // White space stands outside a pair of brackets.
                let (before, after) = (blank(&line, at.checked_sub(1)), blank(&line, Some(at + 1)));
                if before != after {
                    line[at].0 = if before { open } else { close };
                } else if even {
                    line[at].0 = if i % 2 == 0 { open } else { close };
                }
            }
        }
    }
    line.into_iter().map(|(c, _)| c).collect()
}

/// `kW 350` as an Arabic line shows it, back to `350 kW`.
fn units_after(line: &str) -> String {
    let words: Vec<&str> = line.split(' ').collect();
    if !line.chars().any(is_rtl) || words.len() < 2 {
        return line.to_owned();
    }
    let number = |w: &str| {
        let core = w.trim_matches(|c: char| matches!(c, '(' | ')' | ',' | '.' | '\u{60c}'));
        !core.is_empty()
            && core
                .chars()
                .all(|c| c.is_numeric() || matches!(c, '.' | ','))
    };
    let mut out: Vec<String> = Vec::with_capacity(words.len());
    let mut i = 0;
    while i < words.len() {
        let next = words.get(i + 1).copied();
        let unit = UNITS.contains(&words[i].to_ascii_lowercase().as_str());
        let after_number = out.last().is_some_and(|w| number(w));
        if let Some(n) = next.filter(|n| unit && !after_number && number(n)) {
            // `kW 350)` is `350 kW)`: what closes the phrase stays last.
            let core = n.trim_end_matches(|c: char| !c.is_numeric());
            out.push(core.to_owned());
            out.push(format!("{}{}", words[i], &n[core.len()..]));
            i += 2;
        } else {
            out.push(words[i].to_owned());
            i += 1;
        }
    }
    out.join(" ")
}
