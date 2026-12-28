//! Tables: the ones ruled with lines, and the ones that only line up.

use super::collect::Rule;
use super::lines::Span;

/// Lines on one height across the page.
#[derive(Debug, Clone)]
pub struct Row {
    pub y: f64,
    pub size: f64,
    pub spans: Vec<Span>,
}

/// The spans as rows, top to bottom, each from left to right.
pub fn rows_of(mut spans: Vec<Span>) -> Vec<Row> {
    spans.sort_by(|a, b| a.y.total_cmp(&b.y));
    let mut rows: Vec<Row> = Vec::new();
    for span in spans {
        match rows.last_mut() {
            Some(row) if span.y - row.y <= 0.4 * span.size.min(row.size) => {
                row.size = row.size.max(span.size);
                row.spans.push(span);
            }
            _ => rows.push(Row {
                y: span.y,
                size: span.size,
                spans: vec![span],
            }),
        }
    }
    for row in &mut rows {
        row.spans.sort_by(|a, b| a.x0.total_cmp(&b.x0));
    }
    rows
}

pub fn is_rtl(spans: &[&Span]) -> bool {
    let (r, l) = spans
        .iter()
        .fold((0, 0), |(r, l), s| (r + s.rtl, l + s.ltr));
    r > l
}

/// The text of spans that follow each other: down the lines, and across each
/// line in the direction it is read.
pub fn joined(spans: Vec<Span>) -> String {
    let rtl = is_rtl(&spans.iter().collect::<Vec<_>>());
    let mut out = String::new();
    for mut row in rows_of(spans) {
        if rtl {
            row.spans.reverse();
        }
        for span in row.spans {
            join(&mut out, &span.text);
        }
    }
    out
}

/// Adds the next line to a text: a word cut by a hyphen is made whole.
pub fn join(out: &mut String, next: &str) {
    if out.is_empty() {
        out.push_str(next);
        return;
    }
    let cut = |c: char| matches!(c, '-' | '\u{ad}' | '\u{2010}');
    if out.ends_with(cut) && out.chars().rev().nth(1).is_some_and(char::is_alphanumeric) {
        let word = out.rsplit(' ').next().unwrap_or_default();
        let again = word.chars().filter(|c| cut(*c)).count() > 1;
        if out.ends_with('\u{ad}')
            || (!again
                && next.starts_with(char::is_lowercase)
                && !word.starts_with(char::is_numeric))
        {
            out.pop();
        }
        out.push_str(next);
        return;
    }
    out.push(' ');
    out.push_str(next);
}

/// Straight lines that continue each other, as one.
fn merged(rules: &[Rule]) -> Vec<Rule> {
    let mut rules = rules.to_vec();
    rules.sort_by(|a, b| a.at.total_cmp(&b.at).then(a.from.total_cmp(&b.from)));
    let mut out: Vec<Rule> = Vec::new();
    for rule in rules {
        let same = out
            .iter_mut()
            .rev()
            .take_while(|o| rule.at - o.at <= 2.0)
            .find(|o| rule.from <= o.to + 3.0 && rule.to >= o.from - 3.0);
        match same {
            Some(one) => {
                one.from = one.from.min(rule.from);
                one.to = one.to.max(rule.to);
            }
            None => out.push(rule),
        }
    }
    out
}

/// Positions closer than `least` are one position.
fn places(mut at: Vec<f64>, least: f64) -> Vec<f64> {
    at.sort_by(f64::total_cmp);
    at.dedup_by(|b, a| *b - *a <= least);
    at
}

/// The least height of a row and width of a column: a line of the smallest
/// print, and one of its letters.
const ROW: f64 = 4.0;
const COLUMN: f64 = 4.0;

/// A grid drawn with lines.
#[derive(Debug, Clone)]
pub struct Grid {
    pub x0: f64,
    pub x1: f64,
    pub y0: f64,
    pub y1: f64,
    across: Vec<f64>,
    down: Vec<Rule>,
}

/// The grids of a page: lines that cross, with at least two rows and two
/// columns.
pub fn grids(across: &[Rule], down: &[Rule]) -> Vec<Grid> {
    let (across, down) = (merged(across), merged(down));
    if across.len() + down.len() > 3_000 {
        return Vec::new();
    }
    // Lines that touch belong to the same grid.
    let mut group: Vec<usize> = (0..across.len() + down.len()).collect();
    fn root(group: &mut [usize], mut i: usize) -> usize {
        while group[i] != i {
            group[i] = group[group[i]];
            i = group[i];
        }
        i
    }
    for (i, h) in across.iter().enumerate() {
        for (j, v) in down.iter().enumerate() {
            let touch = v.at >= h.from - 3.0
                && v.at <= h.to + 3.0
                && h.at >= v.from - 3.0
                && h.at <= v.to + 3.0;
            if touch {
                let (a, b) = (root(&mut group, i), root(&mut group, across.len() + j));
                group[a] = b;
            }
        }
    }
    let mut found: Vec<(usize, Vec<Rule>, Vec<Rule>)> = Vec::new();
    for i in 0..group.len() {
        let of = root(&mut group, i);
        let at = found
            .iter()
            .position(|(g, ..)| *g == of)
            .unwrap_or_else(|| {
                found.push((of, Vec::new(), Vec::new()));
                found.len() - 1
            });
        if i < across.len() {
            found[at].1.push(across[i]);
        } else {
            found[at].2.push(down[i - across.len()]);
        }
    }
    found
        .into_iter()
        .filter_map(|(_, across, down)| {
            let ys = places(across.iter().map(|r| r.at).collect(), ROW);
            let xs = places(down.iter().map(|r| r.at).collect(), COLUMN);
            (ys.len() >= 3 && xs.len() >= 3).then(|| Grid {
                x0: xs[0],
                x1: xs[xs.len() - 1],
                y0: ys[0],
                y1: ys[ys.len() - 1],
                across: ys,
                down,
            })
        })
        .collect()
}

impl Grid {
    pub fn holds(&self, span: &Span) -> bool {
        let (x, y) = ((span.x0 + span.x1) / 2.0, span.y - 0.3 * span.size);
        x >= self.x0 - 1.0 && x <= self.x1 + 1.0 && y >= self.y0 - 1.0 && y <= self.y1 + 1.0
    }

    /// The rows of cells, each cell the spans in it. `None` when the lines
    /// frame parts of a page and not the cells of a table.
    pub fn cells(&self, spans: Vec<Span>) -> Result<Vec<Vec<Vec<Span>>>, Vec<Span>> {
        let mut rows: Vec<(Vec<f64>, Vec<Vec<Span>>)> = self
            .across
            .windows(2)
            .map(|band| {
                let middle = (band[0] + band[1]) / 2.0;
                let xs = places(
                    self.down
                        .iter()
                        .filter(|r| r.from <= middle && r.to >= middle)
                        .map(|r| r.at)
                        .collect(),
                    COLUMN,
                );
                let cells = vec![Vec::new(); xs.len().saturating_sub(1)];
                (xs, cells)
            })
            .collect();
        let mut outside = Vec::new();
        for span in spans {
            let (x, y) = ((span.x0 + span.x1) / 2.0, span.y - 0.3 * span.size);
            let band = self.across.windows(2).position(|b| y >= b[0] && y <= b[1]);
            let cell = band.and_then(|band| {
                let at = rows[band]
                    .0
                    .windows(2)
                    .position(|c| x >= c[0] && x <= c[1])?;
                Some((band, at))
            });
            match cell {
                Some((band, at)) => rows[band].1[at].push(span),
                None => outside.push(span),
            }
        }
        let rows: Vec<Vec<Vec<Span>>> = rows
            .into_iter()
            .map(|(_, cells)| cells)
            .filter(|cells| cells.iter().any(|c| !c.is_empty()))
            .collect();
        let size = |cell: &Vec<Span>| cell.iter().map(|s| s.text.chars().count()).sum::<usize>();
        let filled: Vec<usize> = rows.iter().flatten().map(size).filter(|n| *n > 0).collect();
        let frames = filled.iter().any(|n| *n > 900)
            || filled.len() < 3
            || rows.iter().filter(|r| r.len() >= 2).count() < 2
            || !outside.is_empty();
        if frames {
            let mut all: Vec<Span> = rows.into_iter().flatten().flatten().collect();
            all.extend(outside);
            return Err(all);
        }
        Ok(rows)
    }
}

/// White space that runs down between two parts of a page.
#[derive(Debug, Clone, Copy)]
pub struct Gutter {
    pub x0: f64,
    pub x1: f64,
    pub first: usize,
    pub last: usize,
    /// Rows with text on the left, on the right and on both sides.
    left: usize,
    right: usize,
    both: usize,
}

/// The gutter that runs past the most lines, if one does.
pub fn gutter(rows: &[Row]) -> Option<Gutter> {
    let x0 = rows
        .iter()
        .flat_map(|r| &r.spans)
        .map(|s| s.x0)
        .fold(f64::INFINITY, f64::min);
    let x1 = rows
        .iter()
        .flat_map(|r| &r.spans)
        .map(|s| s.x1)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut open: Vec<Gutter> = Vec::new();
    let mut best: Option<Gutter> = None;
    let mut done = |g: Gutter| {
        // Few lines need a wide gutter to be more than chance.
        let least = match g.left.min(g.right) {
            0 | 1 => return,
            2 => 1.5,
            3 | 4 => 1.0,
            _ => 0.45,
        };
        let size = rows[g.first..=g.last]
            .iter()
            .map(|r| r.size)
            .fold(f64::INFINITY, f64::min);
        // One or two words in the margin of a long text are not a column.
        let share = g.left.min(g.right) * 8 > g.last - g.first;
        let good = share && g.x1 - g.x0 >= least * size && g.x0 > x0 + 1.0 && g.x1 < x1 - 1.0;
        let score = |g: &Gutter| (g.left.min(g.right) * 4 + g.both, g.last - g.first);
        if good && best.as_ref().is_none_or(|b| score(&g) > score(b)) {
            best = Some(g);
        }
    };
    for (at, row) in rows.iter().enumerate() {
        // What stands far below is another part of the page.
        if at > 0 && row.y - rows[at - 1].y > 4.0 * row.size.max(rows[at - 1].size) {
            for g in open.drain(..) {
                done(g);
            }
        }
        // The row's own white space, the margins included.
        let mut free: Vec<(f64, f64, bool)> = Vec::new();
        let mut end = x0 - 1_000.0;
        for (i, span) in row.spans.iter().enumerate() {
            if span.x0 > end {
                free.push((end, span.x0, i > 0));
            }
            end = end.max(span.x1);
        }
        free.push((end, x1 + 1_000.0, false));
        let least = 0.45 * row.size;
        let mut next: Vec<Gutter> = Vec::new();
        for g in open.drain(..) {
            let mut kept = false;
            for (a, b, _) in &free {
                let (a, b) = (a.max(g.x0), b.min(g.x1));
                if b - a >= least {
                    let left = row.spans.iter().any(|s| s.x1 <= a + 0.1);
                    let right = row.spans.iter().any(|s| s.x0 >= b - 0.1);
                    next.push(Gutter {
                        x0: a,
                        x1: b,
                        last: at,
                        left: g.left + usize::from(left),
                        right: g.right + usize::from(right),
                        both: g.both + usize::from(left && right),
                        ..g
                    });
                    kept = true;
                }
            }
            if !kept {
                done(g);
            }
        }
        for (a, b, inside) in &free {
            if *inside
                && !next
                    .iter()
                    .any(|g| g.x0 < *b && g.x1 > *a && g.last - g.first > 0)
            {
                next.push(Gutter {
                    x0: *a,
                    x1: *b,
                    first: at,
                    last: at,
                    left: 1,
                    right: 1,
                    both: 1,
                });
            }
        }
        // Two columns whose lines never stand level.
        if let Some(above) = at.checked_sub(1).map(|i| &rows[i])
            && row.y - above.y < 0.95 * row.size
        {
            let edges = |r: &Row| {
                r.spans
                    .iter()
                    .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), s| {
                        (a.min(s.x0), b.max(s.x1))
                    })
            };
            let (a, b) = (edges(above), edges(row));
            let (left, right) = if a.0 < b.0 { (a, b) } else { (b, a) };
            if right.0 - left.1 >= least
                && !next
                    .iter()
                    .any(|g| g.x0 < right.0 && g.x1 > left.1 && g.first < at)
            {
                next.push(Gutter {
                    x0: left.1,
                    x1: right.0,
                    first: at - 1,
                    last: at,
                    left: 1,
                    right: 1,
                    both: 0,
                });
            }
        }
        next.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        next.dedup_by(|b, a| {
            (a.x0 - b.x0).abs() < 0.5 && (a.x1 - b.x1).abs() < 0.5 && a.first <= b.first
        });
        next.truncate(400);
        open = next;
    }
    for g in open {
        done(g);
    }
    best
}

/// The parts of these rows between the gutters that run past all of them.
pub fn parts(rows: &[Row]) -> Vec<(f64, f64)> {
    let mut taken: Vec<(f64, f64)> = rows
        .iter()
        .flat_map(|r| &r.spans)
        .map(|s| (s.x0, s.x1))
        .collect();
    taken.sort_by(|a, b| a.0.total_cmp(&b.0));
    let size = rows.iter().map(|r| r.size).fold(f64::INFINITY, f64::min);
    let mut out: Vec<(f64, f64)> = Vec::new();
    for (a, b) in taken {
        match out.last_mut() {
            Some(last) if a - last.1 < 0.45 * size => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out
}
