//! The text of Word and Excel files and of CSV files, tables included.
//!
//! A row of a table stays on one line, its cells separated by [`CELL`], as in
//! the text of a PDF ([`crate::pdf`]): a price without the name of what it is
//! the price of answers nothing. Paragraphs have an empty line between them.
//!
//! Everything is read with the ZIP reader and `quick-xml` that imports use, in
//! the order it is written and only as far as text is kept, so a sheet with one
//! cell in its last corner costs one cell. Pure.

use quick_xml::events::Event;

use crate::import_reader::{CellMeaning, decode_text, elements, read_cells, read_csv, sheet_paths};
use crate::pdf::CELL;
use crate::text_extract::{MAX_TEXT_CHARS, PAGE_BREAK, zip_member};

/// The most worksheets of a workbook read.
const MAX_SHEETS: usize = 64;
/// A cell longer than this holds a part of the page and not a value: the table
/// only places it.
const LONGEST_CELL: usize = 900;

/// The white space of `text` made single spaces, on one line.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A table being read. A cell holds paragraphs.
#[derive(Debug, Default)]
struct Table {
    rows: Vec<Vec<Vec<String>>>,
}

impl Table {
    /// The cell being filled.
    fn cell(&mut self) -> Option<&mut Vec<String>> {
        self.rows.last_mut()?.last_mut()
    }

    /// Its blocks of text: one with a line for each row, or, when the table
    /// only places parts of the page, those parts.
    fn blocks(self) -> Vec<String> {
        let length = |cell: &Vec<String>| cell.iter().map(|p| p.chars().count()).sum::<usize>();
        let filled = |row: &&Vec<Vec<String>>| row.iter().filter(|c| length(c) > 0).count() >= 2;
        let places = self.rows.iter().flatten().any(|c| length(c) > LONGEST_CELL)
            || self.rows.iter().filter(filled).count() < 2;
        if places {
            return self.rows.into_iter().flatten().flatten().collect();
        }
        let lines: Vec<String> = self
            .rows
            .iter()
            .map(|row| row.iter().map(|cell| cell.join(" ")).collect::<Vec<_>>())
            .filter(|row| row.iter().any(|cell| !cell.is_empty()))
            .map(|row| row.join(CELL))
            .collect();
        vec![lines.join("\n")]
    }
}

/// The part of a DOCX that holds its text. Some programs do not give it the
/// usual name; the list of links at the root of the archive has it then.
fn main_part(bytes: &[u8]) -> Option<Vec<u8>> {
    zip_member(bytes, "word/document.xml").or_else(|| {
        let links = zip_member(bytes, "_rels/.rels")?;
        elements(&links, b"Relationship", &[b"Type", b"Target"])
            .iter()
            .filter(|link| {
                link[0]
                    .as_ref()
                    .is_some_and(|t| t.ends_with("/officeDocument"))
            })
            .find_map(|link| zip_member(bytes, link[1].as_ref()?.trim_start_matches('/')))
    })
}

/// The text of a DOCX: its paragraphs and tables. `None` when it is not one.
pub fn docx_text(bytes: &[u8]) -> Option<String> {
    let xml = main_part(bytes)?;
    let mut reader = quick_xml::Reader::from_reader(xml.as_slice());
    let mut buf = Vec::new();
    let mut blocks: Vec<String> = Vec::new();
    // The tables around what is being read, the outermost first.
    let mut tables: Vec<Table> = Vec::new();
    let mut text = String::new();
    let mut in_text = false;
    // Word writes a drawing with text in it twice, the second time for older
    // programs.
    let mut again = 0usize;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => match e.name().as_ref() {
                b"mc:Fallback" => again += 1,
                _ if again > 0 => {}
                b"w:t" => in_text = true,
                b"w:tbl" => tables.push(Table::default()),
                b"w:tr" => {
                    if let Some(table) = tables.last_mut() {
                        table.rows.push(Vec::new());
                    }
                }
                b"w:tc" => {
                    if let Some(row) = tables.last_mut().and_then(|t| t.rows.last_mut()) {
                        row.push(Vec::new());
                    }
                }
                _ => {}
            },
            Ok(Event::End(e)) => match e.name().as_ref() {
                b"mc:Fallback" => again = again.saturating_sub(1),
                _ if again > 0 => {}
                b"w:t" => in_text = false,
                b"w:p" => {
                    let paragraph = one_line(&std::mem::take(&mut text));
                    if !paragraph.is_empty() {
                        match tables.last_mut().and_then(Table::cell) {
                            Some(cell) => cell.push(paragraph),
                            None => blocks.push(paragraph),
                        }
                    }
                }
                b"w:tbl" => {
                    let inside = tables.pop().map(Table::blocks).unwrap_or_default();
                    match tables.last_mut().and_then(Table::cell) {
                        // A table in a cell is a part of what the cell says.
                        Some(cell) => cell.extend(inside.iter().map(|b| b.replace('\n', "; "))),
                        None => blocks.extend(inside),
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(e)) if again == 0 => match e.name().as_ref() {
                b"w:tab" | b"w:br" | b"w:cr" => text.push(' '),
                b"w:noBreakHyphen" => text.push('-'),
                _ => {}
            },
            Ok(Event::Text(t)) if in_text && again == 0 => {
                if let Ok(part) = t.decode() {
                    text.push_str(&part);
                }
            }
            // quick-xml reports `&amp;` and `&#x41;` as their own events.
            Ok(Event::GeneralRef(r)) if in_text && again == 0 => {
                if let Ok(Some(c)) = r.resolve_char_ref() {
                    text.push(c);
                } else if let Ok(name) = r.decode()
                    && let Some(part) = quick_xml::escape::resolve_predefined_entity(&name)
                {
                    text.push_str(part);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    // A file cut off in the middle keeps what was read.
    blocks.extend(tables.into_iter().flat_map(Table::blocks));
    blocks.push(one_line(&text));
    blocks.retain(|block| !block.is_empty());
    Some(blocks.join("\n\n"))
}

/// The text of an XLSX: every sheet as a page, its name first, then a line for
/// each row. Columns nobody wrote in are left out. `None` when it is not a
/// readable workbook.
pub fn xlsx_text(bytes: &[u8]) -> Option<String> {
    let sheets = sheet_paths(bytes).ok()?;
    let meaning = CellMeaning::of(bytes);
    let mut room = MAX_TEXT_CHARS;
    let mut pages = Vec::new();
    for (name, path) in sheets.iter().take(MAX_SHEETS) {
        let Some(xml) = zip_member(bytes, path) else {
            continue;
        };
        let mut cells: Vec<(usize, usize, String)> = Vec::new();
        // A sheet too large for an import is read as far as it goes.
        let _ = read_cells(&xml, &meaning, |(column, row), text| {
            let text = one_line(&text);
            if !text.is_empty() {
                room = room.saturating_sub(text.chars().count() + CELL.len());
                cells.push((row, column, text));
            }
            room > 0
        });
        pages.push(format!("{}\n\n{}", one_line(name), sheet_lines(cells)));
        if room == 0 {
            break;
        }
    }
    Some(pages.join(&PAGE_BREAK.to_string()))
}

/// The cells `(row, column, text)` of a sheet as lines, with an empty line
/// where it leaves rows empty: another table starts there.
fn sheet_lines(mut cells: Vec<(usize, usize, String)>) -> String {
    let mut columns: Vec<usize> = cells.iter().map(|(_, column, _)| *column).collect();
    columns.sort_unstable();
    columns.dedup();
    cells.sort_by_key(|(row, column, _)| (*row, *column));
    let mut out = String::new();
    let mut at: Option<(usize, usize)> = None;
    for (row, column, text) in cells {
        // Every column is in the list.
        let place = columns.partition_point(|c| *c < column);
        let done = match at {
            Some((last, done)) if last == row => done,
            before => {
                if let Some((last, _)) = before {
                    out.push_str(if row > last + 1 { "\n\n" } else { "\n" });
                }
                0
            }
        };
        for _ in done..place {
            out.push_str(CELL);
        }
        out.push_str(&text);
        at = Some((row, place));
    }
    out
}

/// The text of a CSV file, a line for each row. One that does not parse is
/// read as plain text.
pub fn csv_text(bytes: &[u8]) -> String {
    // No more is read than is kept, whole lines of it.
    let most = bytes.len().min(4 * MAX_TEXT_CHARS);
    let end = match bytes[..most].iter().rposition(|b| *b == b'\n') {
        Some(line) if most < bytes.len() => line,
        _ => most,
    };
    match read_csv(&bytes[..end], None) {
        Ok(rows) => rows
            .iter()
            .map(|row| row.iter().map(|cell| one_line(cell)).collect::<Vec<_>>())
            .map(|row| row.join(CELL))
            .collect::<Vec<_>>()
            .join("\n"),
        Err(_) => decode_text(&bytes[..end], None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text_extract::tests::zip;

    fn docx(body: &str) -> Vec<u8> {
        let xml = format!("<w:document><w:body>{body}</w:body></w:document>");
        zip(&[("word/document.xml", xml.as_bytes())], true)
    }

    fn cell(text: &str) -> String {
        format!("<w:tc><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>")
    }

    fn row(cells: &[&str]) -> String {
        let cells: String = cells.iter().map(|c| cell(c)).collect();
        format!("<w:tr>{cells}</w:tr>")
    }

    #[test]
    fn a_word_table_keeps_each_row_on_a_line() {
        let table = format!(
            "<w:tbl>{}{}{}</w:tbl>",
            row(&["Item", "Qty", "Price"]),
            row(&["Pump &amp; motor", "2", "4,750.000"]),
            row(&["مضخة", "", "12.500"]),
        );
        let text = docx_text(&docx(&format!(
            "<w:p><w:r><w:t>Offer</w:t></w:r></w:p>{table}<w:p><w:r><w:t>Thank</w:t></w:r>\
             <w:r><w:tab/><w:t>you</w:t></w:r></w:p>"
        )))
        .unwrap();
        assert_eq!(
            text,
            "Offer\n\nItem | Qty | Price\nPump & motor | 2 | 4,750.000\nمضخة |  | 12.500\n\nThank you"
        );
    }

    #[test]
    fn a_word_table_that_only_places_the_page_is_read_as_paragraphs() {
        let long = "All of the page stands in this one cell. ".repeat(30);
        let text = docx_text(&docx(&format!(
            "<w:tbl>{}{}</w:tbl>",
            row(&["Side", &long]),
            row(&["Below", "End"])
        )))
        .unwrap();
        assert_eq!(text, format!("Side\n\n{}\n\nBelow\n\nEnd", long.trim()));
        // A table inside a cell belongs to that cell.
        let inner = format!("<w:tbl>{}{}</w:tbl>", row(&["a", "b"]), row(&["c", "d"]));
        let text = docx_text(&docx(&format!(
            "<w:tbl>{}<w:tr>{}<w:tc>{inner}</w:tc></w:tr></w:tbl>",
            row(&["Name", "Parts"]),
            cell("Kit"),
        )))
        .unwrap();
        assert_eq!(text, "Name | Parts\nKit | a | b; c | d");
    }

    #[test]
    fn a_word_file_that_names_its_text_otherwise_is_read() {
        let links = "<Relationships><Relationship Type=\"http://x/core\" Target=\"core.xml\"/>\
             <Relationship Type=\"http://x/officeDocument\" Target=\"/word/document2.xml\"/></Relationships>";
        let text = "<w:document><w:p><w:r><w:t>Second name</w:t></w:r></w:p></w:document>";
        let file = zip(
            &[
                ("_rels/.rels", links.as_bytes()),
                ("word/document2.xml", text.as_bytes()),
            ],
            true,
        );
        assert_eq!(docx_text(&file).as_deref(), Some("Second name"));
    }

    #[test]
    fn a_text_box_is_read_once() {
        let boxed = |tag: &str| format!("<{tag}><w:p><w:r><w:t>Boxed</w:t></w:r></w:p></{tag}>");
        let text = docx_text(&docx(&format!(
            "<w:p><w:r><mc:AlternateContent>{}{}</mc:AlternateContent></w:r></w:p>",
            boxed("mc:Choice"),
            boxed("mc:Fallback")
        )));
        assert_eq!(text.as_deref(), Some("Boxed"));
    }

    fn workbook(sheets: &[(&str, &str)]) -> Vec<u8> {
        let list: String = (1..)
            .zip(sheets)
            .map(|(n, (name, _))| format!("<sheet name=\"{name}\" r:id=\"r{n}\"/>"))
            .collect();
        let links: String = (1..=sheets.len())
            .map(|n| format!("<Relationship Id=\"r{n}\" Target=\"worksheets/sheet{n}.xml\"/>"))
            .collect();
        let mut members = vec![
            ("xl/workbook.xml".to_owned(), format!("<workbook><sheets>{list}</sheets></workbook>")),
            (
                "xl/_rels/workbook.xml.rels".to_owned(),
                format!("<Relationships>{links}</Relationships>"),
            ),
            (
                "xl/sharedStrings.xml".to_owned(),
                "<sst><si><t>Item</t></si><si><t>Price</t></si><si><t>تبريد</t></si></sst>".to_owned(),
            ),
            (
                "xl/styles.xml".to_owned(),
                "<styleSheet><cellXfs><xf numFmtId=\"0\"/><xf numFmtId=\"14\"/></cellXfs></styleSheet>"
                    .to_owned(),
            ),
        ];
        for (n, (_, rows)) in (1..).zip(sheets) {
            members.push((
                format!("xl/worksheets/sheet{n}.xml"),
                format!("<worksheet><sheetData>{rows}</sheetData></worksheet>"),
            ));
        }
        let members: Vec<(&str, &[u8])> = members
            .iter()
            .map(|(n, b)| (n.as_str(), b.as_bytes()))
            .collect();
        zip(&members, true)
    }

    #[test]
    fn a_workbook_keeps_its_rows_numbers_and_dates() {
        let prices = "<row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"D1\" t=\"s\"><v>1</v></c></row>\
             <row r=\"2\"><c r=\"A2\" t=\"s\"><v>2</v></c><c r=\"D2\"><v>4750.5</v></c></row>\
             <row r=\"3\"><c r=\"D3\"><v>12</v></c></row>\
             <row r=\"6\"><c r=\"A6\" t=\"inlineStr\"><is><t>Valid until</t></is></c>\
             <c r=\"D6\" s=\"1\"><v>46096</v></c></row>";
        // One cell in the far corner costs one cell.
        let corner = "<row r=\"999999\"><c r=\"ALK999999\"><v>7</v></c></row>";
        assert_eq!(
            xlsx_text(&workbook(&[("Prices", prices), ("Far", corner)])).as_deref(),
            Some(
                "Prices\n\nItem | Price\nتبريد | 4750.5\n | 12\n\nValid until | 2026-03-15\u{c}Far\n\n7"
            )
        );
        assert_eq!(xlsx_text(b"not a workbook"), None);
    }

    #[test]
    fn a_workbook_with_prefixed_names_is_read() {
        let file = zip(
            &[
                (
                    "xl/workbook.xml",
                    b"<x:workbook><x:sheets><x:sheet name=\"S\" r:id=\"r1\"/></x:sheets></x:workbook>",
                ),
                (
                    "xl/_rels/workbook.xml.rels",
                    b"<Relationships><Relationship Id=\"r1\" Target=\"/xl/worksheets/a.xml\"/></Relationships>",
                ),
                (
                    "xl/worksheets/a.xml",
                    b"<x:worksheet><x:row><x:c t=\"str\"><x:v>Total</x:v></x:c><x:c><x:v>9</x:v></x:c></x:row></x:worksheet>",
                ),
            ],
            false,
        );
        assert_eq!(xlsx_text(&file).as_deref(), Some("S\n\nTotal | 9"));
    }

    #[test]
    fn a_csv_file_keeps_its_rows() {
        assert_eq!(
            csv_text(b"Name,City\n\"Gulf, Cooling\",Manama\n"),
            "Name | City\nGulf, Cooling | Manama"
        );
        // Arabic as Excel saves it, in the Windows code page.
        let (arabic, _, _) = encoding_rs::WINDOWS_1256.encode("الاسم;المدينة\nشركة الخليج;المنامة");
        assert_eq!(csv_text(&arabic), "الاسم | المدينة\nشركة الخليج | المنامة");
        assert_eq!(csv_text(b"a,\"never closed"), "a,\"never closed");
    }
}
