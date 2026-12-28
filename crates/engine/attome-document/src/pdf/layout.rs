//! The page in the order it is read: columns one after the other, paragraphs
//! as paragraphs, and each row of a table on one line.

use super::collect::Rule;
use super::lines::Span;
use super::tables::{Grid, Row, grids, gutter, is_rtl, join, joined, parts, rows_of};

/// What stands between two cells of a row.
pub const CELL: &str = " | ";

/// The text of a page: blocks with an empty line between them, a table's rows
/// on lines of their own.
pub fn page_text(groups: Vec<Vec<Span>>, across: &[Rule], down: &[Rule]) -> String {
    let mut out: Vec<String> = Vec::new();
    for (i, spans) in groups.into_iter().enumerate() {
        // Lines rule the text that runs with the page, not text on its side.
        let (grids, across) = if i == 0 {
            (grids(across, down), across)
        } else {
            (Vec::new(), &[][..])
        };
        region(spans, &grids, across, 0, &mut out);
    }
    out.retain(|block| !block.trim().is_empty());
    out.join("\n\n").replace('\u{ad}', "-")
}

fn region(spans: Vec<Span>, grids: &[Grid], across: &[Rule], depth: usize, out: &mut Vec<String>) {
    if spans.is_empty() {
        return;
    }
    if depth > 12 {
        return paragraphs(rows_of(spans), out);
    }
    // A ruled table with nothing beside it: what is above, the table, what is below.
    for (i, grid) in grids.iter().enumerate() {
        let inside = spans.iter().filter(|s| grid.holds(s)).count();
        let beside = spans.iter().any(|s| {
            let y = s.y - 0.3 * s.size;
            !grid.holds(s) && y > grid.y0 && y < grid.y1
        });
        if inside < 3 || beside {
            continue;
        }
        let others: Vec<Grid> = grids
            .iter()
            .enumerate()
            .filter(|(j, _)| *j != i)
            .map(|(_, g)| g.clone())
            .collect();
        let (table, rest): (Vec<Span>, Vec<Span>) = spans.into_iter().partition(|s| grid.holds(s));
        let (above, below): (Vec<Span>, Vec<Span>) = rest
            .into_iter()
            .partition(|s| s.y - 0.3 * s.size <= grid.y0);
        region(above, &others, across, depth + 1, out);
        match grid.cells(table) {
            Ok(rows) => out.push(ruled(rows)),
            Err(spans) => region(spans, &others, across, depth + 1, out),
        }
        return region(below, &others, across, depth + 1, out);
    }
    let mut rows = rows_of(spans);
    let Some(white) = gutter(&rows) else {
        return paragraphs(rows, out);
    };
    let below = rows.split_off(white.last + 1);
    let middle = rows.split_off(white.first);
    let spans_of = |rows: Vec<Row>| {
        rows.into_iter()
            .flat_map(|r| r.spans)
            .collect::<Vec<Span>>()
    };
    region(spans_of(rows), grids, across, depth + 1, out);
    let cut = parts(&middle);
    if cut.len() < 2 {
        // Not one clean strip after all: cut at the gutter itself.
        let (left, right): (Vec<Span>, Vec<Span>) = spans_of(middle)
            .into_iter()
            .partition(|s| s.x1 <= white.x0 + 0.1);
        region(left, grids, across, depth + 1, out);
        region(right, grids, across, depth + 1, out);
    } else if is_columns(&middle, &cut) {
        let mut columns: Vec<Vec<Span>> = vec![Vec::new(); cut.len()];
        let all = spans_of(middle);
        let turn =
            all.iter().map(|s| s.rtl).sum::<usize>() > all.iter().map(|s| s.ltr).sum::<usize>();
        for span in all {
            let at = cut
                .iter()
                .position(|c| span.x0 >= c.0 - 0.1 && span.x0 <= c.1)
                .unwrap_or(0);
            columns[at].push(span);
        }
        if turn {
            columns.reverse();
        }
        for column in columns {
            region(column, grids, across, depth + 1, out);
        }
    } else {
        aligned(middle, &cut, across, out);
    }
    region(spans_of(below), grids, across, depth + 1, out);
}

/// Whether the parts are columns of running text and not cells of a table:
/// every part has several lines, and the lines fill it.
fn is_columns(rows: &[Row], cut: &[(f64, f64)]) -> bool {
    let mut running = 0;
    for (x0, x1) in cut {
        let mut lines = 0usize;
        let (mut chars, mut width) = (0usize, 0.0);
        for row in rows {
            let of: Vec<&Span> = row
                .spans
                .iter()
                .filter(|s| s.x0 >= x0 - 0.1 && s.x1 <= x1 + 0.1)
                .collect();
            if let (Some(a), Some(b)) = (of.first(), of.last()) {
                lines += 1;
                chars += of.iter().map(|s| s.text.chars().count()).sum::<usize>();
                width += (b.x1 - a.x0) / (x1 - x0).max(1.0);
            }
        }
        if lines >= 4 && chars >= 20 * lines && width >= 0.55 * lines as f64 {
            running += 1;
        } else if lines > 2 && lines * 8 > rows.len() {
            // A column of short entries: cells, not text.
            return false;
        }
    }
    running >= 2
}

/// A row's cells on one line.
fn row_line(mut cells: Vec<String>, rtl: bool) -> String {
    if rtl {
        cells.reverse();
    }
    let line = cells.join(CELL);
    line.trim_end().to_owned()
}

fn ruled(rows: Vec<Vec<Vec<Span>>>) -> String {
    let all: Vec<&Span> = rows.iter().flatten().flatten().collect();
    let rtl = is_rtl(&all);
    let mut rows: Vec<Vec<String>> = rows
        .into_iter()
        .map(|cells| cells.into_iter().map(joined).collect())
        .collect();
    // A strip between two lines that no row writes in is not a column.
    let width = rows.first().map_or(0, Vec::len);
    if rows.iter().all(|r| r.len() == width) {
        let used: Vec<bool> = (0..width)
            .map(|i| rows.iter().any(|r| !r[i].is_empty()))
            .collect();
        for row in &mut rows {
            let mut used = used.iter();
            row.retain(|_| used.next().is_some_and(|u| *u));
        }
    }
    let lines: Vec<String> = rows.into_iter().map(|cells| row_line(cells, rtl)).collect();
    lines.join("\n")
}

/// A mark in front of a list item: `1.`, `(a)`, a bullet.
pub fn is_marker(text: &str) -> bool {
    let text: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let n = text.chars().count();
    if n == 1 {
        return text.chars().all(|c| !c.is_alphanumeric());
    }
    n <= 7
        && text.ends_with(['.', ')', '-', ':'])
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '.' | ')' | '(' | '-' | ':'))
        && text.chars().filter(|c| c.is_alphabetic()).count() <= 4
}

/// A table with no lines round its cells: they line up in columns.
fn aligned(rows: Vec<Row>, cut: &[(f64, f64)], across: &[Rule], out: &mut Vec<String>) {
    let all: Vec<&Span> = rows.iter().flat_map(|r| &r.spans).collect();
    let rtl = is_rtl(&all);
    let lead = if rtl { cut.len() - 1 } else { 0 };
    let of = |span: &Span| {
        cut.iter()
            .position(|c| span.x0 >= c.0 - 0.1 && span.x0 <= c.1)
            .unwrap_or(0)
    };
    let firsts: Vec<&&Span> = all.iter().filter(|s| of(s) == lead).collect();
    if firsts.iter().filter(|s| is_marker(&s.text)).count() * 10 >= firsts.len() * 9 {
        return paragraphs(rows, out);
    }
    let width = cut[cut.len() - 1].1 - cut[0].0;
    let ruled = |a: f64, b: f64, size: f64| {
        across.iter().any(|r| {
            r.at > a
                && r.at < b - 0.4 * size
                && r.to.min(cut[cut.len() - 1].1) - r.from.max(cut[0].0) >= 0.5 * width
        })
    };
    let steps: Vec<f64> = rows.windows(2).map(|w| w[1].y - w[0].y).collect();
    let tight = steps.iter().copied().fold(f64::INFINITY, f64::min);
    let wide = steps.iter().filter(|s| **s > 1.25 * tight).count();
    let spaced = wide * 4 >= steps.len();
    // Each row: its cells, and how far the last line of each cell reaches.
    let mut table: Vec<Vec<Vec<Span>>> = Vec::new();
    let mut above: Option<(f64, Vec<f64>)> = None;
    for row in rows {
        let mut cells: Vec<Vec<Span>> = vec![Vec::new(); cut.len()];
        let (y, size) = (row.y, row.size);
        for span in row.spans {
            cells[of(&span)].push(span);
        }
        let filled: Vec<usize> = (0..cells.len()).filter(|i| !cells[*i].is_empty()).collect();
        let reach: Vec<f64> = cells
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let (a, b) = c.iter().fold((f64::INFINITY, 0.0f64), |(a, b), s| {
                    (a.min(s.x0), b.max(s.x1))
                });
                if c.is_empty() {
                    0.0
                } else {
                    (b - a) / (cut[i].1 - cut[i].0).max(1.0)
                }
            })
            .collect();
        let goes_on = above.as_ref().is_some_and(|(last, reached)| {
            let step = y - last;
            if ruled(*last, y, size) || step > 2.2 * size {
                return false;
            }
            let near = step <= 1.25 * tight;
            // The rest of a cell too long for its column.
            let wrapped = filled.len() == 1 && cut.len() >= 2 && reached[filled[0]] >= 0.55;
            near && (wrapped || spaced)
        });
        match table.last_mut() {
            Some(last) if goes_on => {
                for (cell, more) in last.iter_mut().zip(cells) {
                    cell.extend(more);
                }
            }
            _ => table.push(cells),
        }
        let reach = match above {
            Some((_, before)) if goes_on => reach
                .iter()
                .zip(before)
                .map(|(a, b)| if *a > 0.0 { *a } else { b })
                .collect(),
            _ => reach,
        };
        above = Some((y, reach));
    }
    let lines: Vec<String> = table
        .into_iter()
        .map(|cells| row_line(cells.into_iter().map(joined).collect(), rtl))
        .collect();
    out.push(lines.join("\n"));
}

/// Lines of running text, joined into paragraphs.
fn paragraphs(rows: Vec<Row>, out: &mut Vec<String>) {
    let all: Vec<&Span> = rows.iter().flat_map(|r| &r.spans).collect();
    let rtl = is_rtl(&all);
    let left = all.iter().map(|s| s.x0).fold(f64::INFINITY, f64::min);
    let right = all.iter().map(|s| s.x1).fold(f64::NEG_INFINITY, f64::max);
    let mut steps: Vec<f64> = rows.windows(2).map(|w| w[1].y - w[0].y).collect();
    steps.sort_by(f64::total_cmp);
    let usual = steps.get(steps.len() / 2).copied().unwrap_or(0.0);
    let mut text = String::new();
    // The line above: where it is, its size and how it ended.
    let mut above: Option<(f64, f64, bool, f64)> = None;
    let mut in_item = false;
    for mut row in rows {
        if rtl {
            row.spans.reverse();
        }
        let (x0, x1) = row
            .spans
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), s| {
                (a.min(s.x0), b.max(s.x1))
            });
        let mut line = String::new();
        let mut last: Option<&Span> = None;
        for span in &row.spans {
            if let Some(last) = last {
                let gap = if rtl {
                    last.x0 - span.x1
                } else {
                    span.x0 - last.x1
                };
                let far = gap > 2.5 * row.size && !is_marker(&line);
                line.push_str(if far { CELL } else { " " });
            }
            line.push_str(&span.text);
            last = Some(span);
        }
        let first = row
            .spans
            .first()
            .map(|s| s.text.split(' ').next().unwrap_or_default());
        let item = first.is_some_and(is_marker);
        let start = if rtl { right - x1 } else { x0 - left };
        let new = above.is_some_and(|(y, size, short, indent)| {
            let step = row.y - y;
            step > 1.9 * row.size.max(size)
                || (usual > 0.0 && step > 1.35 * usual)
                || (row.size - size).abs() > 0.12 * size
                || short
                || item
                || (start > indent + 1.2 * row.size && !in_item)
        });
        in_item = item || (in_item && !new);
        if new && !text.is_empty() {
            out.push(std::mem::take(&mut text));
        }
        join(&mut text, &line);
        let end = if rtl { x0 - left } else { right - x1 };
        above = Some((row.y, row.size, end > 0.25 * (right - left), start));
    }
    out.push(text);
}
