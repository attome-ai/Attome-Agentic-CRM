//! Tables in a text.
//!
//! The text of a file has each row of a table on a line of its own, the cells
//! parted by ` | `, and a Markdown article is written much the same. A row says
//! little without the first one, which names the columns: whatever cuts such a
//! text up keeps the rows whole and gives that row to every part.

use std::ops::Range;

/// The most characters between the two parts of a table that goes on over a
/// page: the foot of one page and the head of the next.
const MAX_BETWEEN_PAGES: usize = 300;

/// Where a table stands in a text, in bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Table {
    /// The first row. In Markdown the rule under it belongs to it.
    pub header: Range<usize>,
    /// The rows after it, never none.
    pub rows: Vec<Range<usize>>,
}

impl Table {
    pub fn start(&self) -> usize {
        self.header.start
    }

    /// The names of the columns: the first row alone.
    pub fn names(&self, text: &str) -> Range<usize> {
        let line = text[self.header.clone()].lines().next().unwrap_or_default();
        self.start()..self.start() + line.trim_end().len()
    }

    pub fn end(&self) -> usize {
        self.rows.last().map_or(self.header.end, |row| row.end)
    }

    /// The row after the first one that `at` is in.
    pub fn row_at(&self, at: usize) -> Option<&Range<usize>> {
        let nth = self.rows.partition_point(|row| row.end <= at);
        self.rows.get(nth).filter(|row| row.start <= at)
    }
}

/// Whether a line is a row of a table: a bar stands between its cells.
fn is_row(line: &str) -> bool {
    let line = line.trim();
    line.split_whitespace().any(|word| word == "|")
        || (line.len() > 2 && line.starts_with('|') && line.ends_with('|'))
}

/// Whether a line is what Markdown has under the first row: `|---|:---:|`.
fn is_rule(line: &str) -> bool {
    line.contains("--") && line.chars().all(|ch| " \t|-:".contains(ch))
}

/// The rows that follow each other without a line between them, the lines
/// without the space around them.
fn runs(text: &str) -> Vec<Vec<Range<usize>>> {
    let mut runs: Vec<Vec<Range<usize>>> = Vec::new();
    if !text.contains('|') {
        return runs;
    }
    let mut start = 0;
    let mut goes_on = false;
    for line in text.split_inclusive('\n') {
        let row = is_row(line);
        if row {
            let first = start + line.len() - line.trim_start().len();
            let at = first..first + line.trim().len();
            match runs.last_mut().filter(|_| goes_on) {
                Some(run) => run.push(at),
                None => runs.push(vec![at]),
            }
        }
        goes_on = row;
        start += line.len();
    }
    runs
}

/// The tables of a text, in order. One line with a bar in it is none.
pub(crate) fn tables(text: &str) -> Vec<Table> {
    runs(text)
        .into_iter()
        .filter_map(|run| {
            let mut rows = run.into_iter().peekable();
            let mut header = rows.next()?;
            if let Some(rule) = rows.next_if(|row| is_rule(&text[row.clone()])) {
                header.end = rule.end;
            }
            let rows: Vec<Range<usize>> = rows.collect();
            (!rows.is_empty()).then_some(Table { header, rows })
        })
        .collect()
}

/// The cells of a row.
fn cells(row: &str) -> Vec<String> {
    let words: Vec<&str> = row.split_whitespace().collect();
    let cells = words.split(|word| *word == "|");
    cells.map(|words| words.join(" ")).collect()
}

/// `page` with the first row of the table that the page before it ends with, if
/// it begins with more rows of that table and does not say it itself.
pub(crate) fn continued(previous: &str, page: &str) -> Option<String> {
    let table = tables(previous).pop()?;
    let after = previous[table.end()..].trim().chars().count();
    let header = &previous[table.header.clone()];
    let names = cells(header);
    let has_number = |cell: &String| cell.chars().any(char::is_numeric);
    let rows: Vec<Vec<String>> = table
        .rows
        .iter()
        .map(|row| cells(&previous[row.clone()]))
        .collect();
    // The columns with a number in most of the rows.
    let numbers: Vec<usize> = (0..names.len())
        .filter(|column| {
            let with = rows
                .iter()
                .filter(|row| row.get(*column).is_some_and(has_number));
            with.count() * 2 > rows.len()
        })
        .collect();

    let first = runs(page)
        .into_iter()
        .take_while(|run| after + page[..run[0].start].trim().chars().count() <= MAX_BETWEEN_PAGES)
        .find(|run| {
            let first = cells(&page[run[0].clone()]);
            let number = numbers
                .iter()
                .any(|column| first.get(*column).is_some_and(has_number));
            // A row without a number where the others have one names the columns
            // of another table. And a line with a bar in it may be no row at all.
            first.len() == names.len() && (number || (numbers.is_empty() && run.len() > 1))
        })?;
    let start = first[0].start;
    (cells(&page[first[0].clone()]) != names)
        .then(|| format!("{}{header}\n{}", &page[..start], &page[start..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(text: &str) -> Vec<(&str, Vec<&str>)> {
        tables(text)
            .into_iter()
            .map(|table| {
                let rows = table.rows.iter().map(|row| &text[row.clone()]).collect();
                (&text[table.header.clone()], rows)
            })
            .collect()
    }

    #[test]
    fn rows_that_follow_each_other_are_a_table() {
        let text = "Prices:\nItem | Price\n  Pen | 5  \nInk |\n\n| 7\nFree text | with a bar\nand more\r\n\
                    الصنف | السعر\r\nقلم | ٥\r\n";
        assert_eq!(
            found(text),
            [
                ("Item | Price", vec!["Pen | 5", "Ink |"]),
                ("| 7", vec!["Free text | with a bar"]),
                ("الصنف | السعر", vec!["قلم | ٥"]),
            ]
        );
        assert!(found("Home | About | Contact\n\nCall 5|6 or a||b").is_empty());
        assert!(found("").is_empty());
    }

    #[test]
    fn the_rule_of_a_markdown_table_belongs_to_its_first_row() {
        assert_eq!(
            found("|Item|Price|\n|---|---:|\n|Pen|5|\n|Ink|7|"),
            [("|Item|Price|\n|---|---:|", vec!["|Pen|5|", "|Ink|7|"])]
        );
        assert_eq!(
            found("Item | Price\n--- | ---\nPen | 5"),
            [("Item | Price\n--- | ---", vec!["Pen | 5"])]
        );
        assert!(found("Item | Price\n--- | ---").is_empty(), "no row yet");
    }

    #[test]
    fn a_row_is_found_by_a_place_in_it() {
        let text = "Item | Price\nPen | 5\nInk | 7\nafter";
        let table = &tables(text)[0];
        let row = |word: &str| {
            let at = text.find(word).expect("it is there");
            table.row_at(at).map(|row| &text[row.clone()])
        };
        assert_eq!(row("Price"), None);
        assert_eq!(row("Pen"), Some("Pen | 5"));
        assert_eq!(row("7"), Some("Ink | 7"));
        assert_eq!(row("after"), None);
        assert_eq!((table.start(), table.end()), (0, text.len() - 6));
    }

    /// A table that goes on over the page has its first row there too, when the
    /// file does not say it again and what follows is no table of its own.
    #[test]
    fn a_table_goes_on_over_the_page() {
        let one =
            "Price list\n\nItem | Unit | Price\nPen | box | 5\nInk | litre | 7\n\nPage 1 of 2";
        let page = |rows: &str| continued(one, &format!("Price list\n\n{rows}"));
        assert_eq!(
            page("Cap | each | 9\nNib | each | 2").as_deref(),
            Some("Price list\n\nItem | Unit | Price\nCap | each | 9\nNib | each | 2")
        );
        assert_eq!(
            page("Cap | each | 9").as_deref(),
            Some("Price list\n\nItem | Unit | Price\nCap | each | 9"),
            "one row was left over"
        );
        // Said again, another table, no table, and too far from it.
        assert_eq!(page("Item | Unit | Price\nCap | each | 9"), None);
        assert_eq!(page("Name | City | Role\nSara | Riyadh | Sales"), None);
        assert_eq!(page("Item | Price\nCap | 9"), None);
        assert_eq!(page("Attome | internal | draft\n\nThe end."), None);
        let far = format!("{}\n\nCap | each | 9\nNib | each | 2", "word ".repeat(80));
        assert_eq!(continued(one, &far), None);
        assert_eq!(
            continued("No table here.", "Cap | each | 9\nNib | each | 2"),
            None
        );

        // Three pages: the third has it from the second.
        let two = page("Cap | each | 9\nNib | each | 2").expect("it goes on");
        assert_eq!(
            continued(&two, "Box | each | 1\nBag | each | 3").as_deref(),
            Some("Item | Unit | Price\nBox | each | 1\nBag | each | 3")
        );
    }

    /// Without numbers there is nothing to tell a new table by, and one line is
    /// too little to go by.
    #[test]
    fn a_table_of_words_goes_on_with_more_than_one_row() {
        let one = "Name | Role\nSara | Sales\nOmar | Support";
        assert_eq!(
            continued(one, "Huda | Legal\nAli | Sales").as_deref(),
            Some("Name | Role\nHuda | Legal\nAli | Sales")
        );
        assert_eq!(continued(one, "Attome | internal\n\nThe end."), None);
    }
}
