//! PDFs made by hand, small enough to see what is in them.

use super::*;

/// What `F2` draws for the codes from 33 on. It says so in the file, as the
/// fonts of real files do.
const LETTERS: &str =
    "ابتثجحخدذرزسشصضطظعغفقكلمنهويةىأإآؤئء\u{fefb}٫٬٠١٢٣٤٥٦٧٨٩0123456789.,:/-()%+ABCX";

fn code(letter: char) -> usize {
    LETTERS
        .chars()
        .position(|l| l == letter)
        .map_or(32, |at| at + 33)
}

/// `text` drawn with `font` from the point (`x`, `y`) to the right: `F1` has
/// the Latin letters, `F2` those of [`LETTERS`], and `F3` has names of its own
/// for the letters it draws.
fn show(font: &str, x: u32, y: u32, text: &str) -> String {
    let codes: String = match font {
        "F2" => text.chars().map(|c| format!("{:02x}", code(c))).collect(),
        _ => text.bytes().map(|b| format!("{b:02x}")).collect(),
    };
    format!("BT /{font} 12 Tf 1 0 0 1 {x} {y} Tm <{codes}> Tj ET\n")
}

/// A line that is read from the right as a PDF has it: from left to right, the
/// letters of the Arabic words too.
fn placed(line: &str) -> String {
    let words: Vec<String> = line
        .split(' ')
        .rev()
        .map(|word| {
            if word.chars().any(order::is_rtl) {
                word.chars().rev().collect()
            } else {
                word.to_owned()
            }
        })
        .collect();
    words.join(" ")
}

/// A line of Arabic whose right end is at `right`. A letter is about 6.7 points
/// wide in this font.
fn show_right(right: u32, y: u32, line: &str) -> String {
    let codes = line.chars().map(code);
    let width: usize = codes.map(|c| if c == 32 { 278 } else { WIDTH }).sum();
    let width = u32::try_from(width * 12 / 1000).expect("a short line");
    show("F2", right - width, y, &placed(line))
}

/// How wide `F2` draws a letter, in thousandths of its size.
const WIDTH: usize = 560;

/// A page with a line of text on it, or with nothing.
pub(crate) fn text_page(text: &str) -> String {
    if text.is_empty() {
        String::new()
    } else {
        show("F1", 72, 720, text)
    }
}

/// A page that is a scan: one picture and no text.
pub(crate) fn picture_page() -> String {
    "q 595 0 0 842 0 0 cm /Im1 Do Q\n".to_owned()
}

/// A PDF with a page for each of `pages`, the size of A4.
pub(crate) fn simple_pdf(pages: &[String]) -> Vec<u8> {
    pdf_with(
        pages,
        "/Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8",
        b"\0\xff\xff\0",
        "",
    )
}

/// The same with another picture, and with `more` in what a file ends with.
fn pdf_with(pages: &[String], picture: &str, data: &[u8], more: &str) -> Vec<u8> {
    let part = |dict: &str, data: &[u8]| {
        let mut part = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
        part.extend_from_slice(data);
        part.extend_from_slice(b"\nendstream");
        part
    };
    let names = |names: String| {
        let names = format!(
            "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n\
             1 begincodespacerange <00> <ff> endcodespacerange\n{names}\nendcmap end end"
        );
        part("", names.as_bytes())
    };
    let count = LETTERS.chars().count();
    let letters: String = LETTERS
        .chars()
        .map(|c| format!("<{:02x}> <{:04x}>\n", code(c), u32::from(c)))
        .collect();
    let kids: Vec<String> = (0..pages.len())
        .map(|n| format!("{} 0 R", 9 + 2 * n))
        .collect();
    let font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica";
    let mut objects: Vec<Vec<u8>> = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        format!(
            "<< /Type /Pages /Count {} /Kids [{}] >>",
            pages.len(),
            kids.join(" ")
        )
        .into_bytes(),
        format!("{font} >>").into_bytes(),
        format!(
            "{font} /FirstChar 32 /LastChar 126 /Widths [278 {}] /ToUnicode 5 0 R >>",
            format!("{WIDTH} ").repeat(94)
        )
        .into_bytes(),
        names(format!("{count} beginbfchar\n{letters}endbfchar")),
        format!("{font} /ToUnicode 7 0 R >>").into_bytes(),
        names("1 beginbfrange\n<21> <7e> <e021>\nendbfrange".to_owned()),
        part(&format!("/Type /XObject /Subtype /Image {picture}"), data),
    ];
    for (n, page) in pages.iter().enumerate() {
        objects.push(
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {} 0 R /Resources \
                 << /Font << /F1 3 0 R /F2 4 0 R /F3 6 0 R >> /XObject << /Im1 8 0 R >> >> >>",
                10 + 2 * n
            )
            .into_bytes(),
        );
        objects.push(part("", page.as_bytes()));
    }
    let mut file = b"%PDF-1.7\n".to_vec();
    let mut places = String::new();
    for (n, object) in objects.iter().enumerate() {
        places.push_str(&format!("{:010} 00000 n \n", file.len()));
        file.extend_from_slice(format!("{} 0 obj\n", n + 1).as_bytes());
        file.extend_from_slice(object);
        file.extend_from_slice(b"\nendobj\n");
    }
    let (size, start) = (objects.len() + 1, file.len());
    file.extend_from_slice(
        format!(
            "xref\n0 {size}\n0000000000 65535 f \n{places}\
             trailer\n<< /Size {size} /Root 1 0 R {more} >>\nstartxref\n{start}\n%%EOF"
        )
        .as_bytes(),
    );
    file
}

/// The text of a file of one page.
fn text_of(page: &str) -> String {
    let mut pages = read(simple_pdf(&[page.to_owned()])).expect("a PDF");
    assert_eq!(pages.len(), 1);
    pages.remove(0).text
}

#[test]
fn a_paragraph_is_read_as_one_and_a_heading_apart() {
    let page = [
        show("F1", 72, 760, "Service agreement"),
        show(
            "F1",
            72,
            720,
            "The supplier keeps the cooling plant at the main tower in work-",
        ),
        show(
            "F1",
            72,
            706,
            "ing order for twelve months from the start date. A fault is re-",
        ),
        show("F1", 72, 692, "paired within nine hours."),
    ];
    assert_eq!(
        text_of(&page.concat()),
        "Service agreement\n\nThe supplier keeps the cooling plant at the main tower in working \
         order for twelve months from the start date. A fault is repaired within nine hours."
    );
}

/// The letters stand in the file as they are seen, from the left. They come out
/// as they were typed, and the numbers among them stay the right way round.
#[test]
fn arabic_comes_out_as_it_was_typed() {
    let lines = [
        "المبلغ المستحق 4,750.000 دينار",
        "تاريخ العقد 14/03/2026 في المنامة",
        "السعر ١٢٫٥ للوحدة",
    ];
    let page: String = (0..)
        .zip(lines)
        .map(|(n, line)| show_right(520, 720 - 60 * n, line))
        .collect();
    assert_eq!(text_of(&page).split("\n\n").collect::<Vec<_>>(), lines);
    // Two letters drawn as one are two letters again.
    assert_eq!(text_of(&show_right(520, 720, "و\u{fefb}ية")), "ولاية");
}

#[test]
fn columns_are_read_one_after_the_other() {
    let left = [
        "The company opened its first workshop in",
        "a side street with four engineers and a",
        "van. Within three years it was looking",
        "after more than sixty cooling plants on",
        "the islands, most of them in hotels and",
        "in hospitals, where a stopped machine is",
        "an emergency.",
    ];
    let right = [
        "Its engineers saw that the same seals",
        "failed every summer. They began to change",
        "them in April, before the heat arrived,",
        "and the calls in July and August fell by",
        "almost half in the first season. That is",
        "the plan that the customers know today,",
        "for every plant.",
    ];
    // The file has a line of the one, then a line of the other.
    let page: String = (0..)
        .zip(left.iter().zip(right))
        .map(|(n, (left, right))| {
            show("F1", 60, 720 - 14 * n, left) + &show("F1", 320, 720 - 14 * n, right)
        })
        .collect();
    let read = text_of(&page)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    assert_eq!(read, format!("{} {}", left.join(" "), right.join(" ")));
}

/// A price stays on a line with what it is the price of, with rules around the
/// cells or without, from the left or from the right.
#[test]
fn a_table_keeps_each_row_on_a_line() {
    let rows = [
        ["Item", "Qty", "Price"],
        ["Pump and motor", "2", "4,750.000"],
        ["Air filter", "24", "12.500"],
        ["Call-out", "1", "180.000"],
    ];
    let cells: String = (0..)
        .zip(rows)
        .flat_map(|(n, row)| {
            let y = 700 - 22 * n;
            [72, 300, 400]
                .into_iter()
                .zip(row)
                .map(move |(x, cell)| show("F1", x, y, cell))
        })
        .collect();
    let rules: String = (0..5)
        .map(|n| format!("66 {} m 500 {} l S\n", 714 - 22 * n, 714 - 22 * n))
        .chain([66, 294, 394, 500].map(|x| format!("{x} 714 m {x} 626 l S\n")))
        .collect();
    let expected = rows.map(|row| row.join(" | ")).join("\n");
    for page in [cells.clone(), rules + &cells] {
        assert_eq!(text_of(&page), expected);
    }

    let rows = [
        ["الوصف", "الكمية", "السعر"],
        ["مضخة", "2", "4,750.000"],
        ["فلتر هواء", "24", "12.500"],
    ];
    let cells: String = (0..)
        .zip(rows)
        .flat_map(|(n, row)| {
            let y = 700 - 22 * n;
            [520, 330, 200]
                .into_iter()
                .zip(row)
                .map(move |(x, cell)| show_right(x, y, cell))
        })
        .collect();
    assert_eq!(text_of(&cells), rows.map(|row| row.join(" | ")).join("\n"));
}

/// Only a page that shows more than it says is given to a model.
#[test]
fn a_page_that_only_its_picture_can_tell_is_marked() {
    let needs = |page: &str| read(simple_pdf(&[page.to_owned()])).expect("a PDF")[0].needs_ocr;
    assert!(!needs(""));
    assert!(!needs(&text_page("Service agreement")));
    assert!(needs(&picture_page()));
    assert!(needs(
        &(picture_page() + &text_page("Signed by A. B. on 3 May"))
    ));
    // A letter with a logo.
    let letter: String = (0..8)
        .map(|n| {
            show(
                "F1",
                72,
                700 - 14 * n,
                "We thank you for the order of last week.",
            )
        })
        .collect();
    assert!(!needs(
        &("q 120 0 0 60 72 760 cm /Im1 Do Q\n".to_owned() + &letter)
    ));
    // Letters without names, and Arabic words fallen apart.
    assert!(needs(&show("F3", 72, 720, "An agreement for service")));
    let apart: String = (0..6)
        .map(|n| show_right(520, 720 - 20 * n, "ع ق د إ ي ج ا ر م ك ت ب"))
        .collect();
    assert!(needs(&apart));
}

#[test]
fn a_file_that_cannot_be_read_says_why() {
    for bytes in [b"".as_slice(), b"not a PDF", b"%PDF-1.4\n%%EOF"] {
        assert_eq!(read(bytes.to_vec()), Err(PdfError::Damaged));
        assert_eq!(try_draw(bytes.to_vec(), 1).err(), Some(PdfError::Damaged));
    }
    let word = "5a".repeat(32);
    let lock = format!(
        "/ID [<00> <00>] /Encrypt << /Filter /Standard /V 1 /R 2 /O <{word}> /U <{word}> /P -4 >>"
    );
    let grey = "/Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8";
    let locked = pdf_with(&[text_page("Secret")], grey, b"\0", &lock);
    assert_eq!(read(locked), Err(PdfError::Locked));
}

/// A small file that unpacks to more than is allowed, and one with much in it
/// that does not unpack, are refused before they are opened.
#[test]
fn a_file_that_would_fill_the_memory_is_refused() {
    use std::io::Write as _;
    let pack = |data: &[u8]| {
        let mut packer = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        packer.write_all(data).expect("it is packed");
        packer.finish().expect("it is packed")
    };
    let with = |filter: &str, data: &[u8]| {
        let mut file = simple_pdf(&[text_page("Small")]);
        file.extend_from_slice(format!("\n99 0 obj\n<< /Filter {filter} >>\nstream\n").as_bytes());
        file.extend_from_slice(data);
        file.extend_from_slice(b"\nendstream\nendobj\n");
        file
    };
    let zeros = pack(&vec![0; 65 * 1024 * 1024]);
    assert!(zeros.len() < 1024 * 1024, "{}", zeros.len());
    // It may unpack to that much, and not to that much still to be unpacked.
    assert!(read(with("/FlateDecode", &zeros)).is_ok());
    let twice = with("[/FlateDecode /FlateDecode]", &zeros);
    assert_eq!(read(twice), Err(PdfError::TooBig));
    let noise: Vec<u8> = (0..3_000_000u32)
        .map(|n| (n.wrapping_mul(2_654_435_761) >> 24) as u8)
        .collect();
    assert_eq!(read(with("/FlateDecode", &noise)), Err(PdfError::TooBig));
}

/// How dark the page is at a point, counted from its top left corner in parts
/// of its width and height.
fn dark(page: &Drawing, x: f64, y: f64) -> u8 {
    let (width, height) = (page.width as usize, page.height as usize);
    let at = |part: f64, side: usize| ((part * side as f64) as usize).min(side - 1);
    255 - page.parts[at(y, height) * width + at(x, width)]
}

/// One page is drawn at a time, and tests run side by side.
fn try_draw(file: Vec<u8>, number: usize) -> Result<Option<Drawing>, PdfError> {
    loop {
        match draw(file.clone(), number) {
            Err(PdfError::Busy) => std::thread::park_timeout(Duration::from_millis(5)),
            drawn => return drawn,
        }
    }
}

fn drawn(file: Vec<u8>, number: usize) -> Option<Drawing> {
    try_draw(file, number).expect("a page")
}

#[test]
fn a_page_is_drawn_as_it_looks() {
    let boxes = "0.5 g 0 421 297.5 421 re f\n0 g 446 0 149 210 re f\n".to_owned();
    let faint = "0.85 g\n".to_owned() + &text_page("Hardly to be seen");
    let file = simple_pdf(&[
        picture_page(),
        boxes,
        String::new(),
        text_page("Words"),
        faint,
    ]);
    let page = drawn(file.clone(), 1).expect("a picture");
    let pixels = page.width * page.height;
    assert!(pixels <= PIXELS && pixels > PIXELS * 9 / 10, "{pixels}");
    assert_eq!(page.parts.len(), pixels as usize);
    // Black, white, white, black.
    let corners = [(0.1, 0.1), (0.9, 0.1), (0.1, 0.9), (0.9, 0.9)];
    assert_eq!(
        corners.map(|(x, y)| dark(&page, x, y) > 200),
        [true, false, false, true]
    );
    let page = drawn(file.clone(), 2).expect("boxes");
    assert!(
        (100..160).contains(&dark(&page, 0.2, 0.2)),
        "{}",
        dark(&page, 0.2, 0.2)
    );
    assert_eq!(
        corners.map(|(x, y)| dark(&page, x, y) > 200),
        [false, false, false, true]
    );
    let page = drawn(file.clone(), 4).expect("words");
    assert!(page.parts.iter().any(|part| *part < 60));
    // Hardly anything on it, nothing on it, and no such page.
    assert!(drawn(file.clone(), 5).is_some());
    assert!(drawn(file.clone(), 3).is_none());
    assert!(drawn(file.clone(), 0).is_none());
    assert!(drawn(file, 6).is_none());
}

/// A picture that says it is larger than the memory is left out, and what else
/// is on the page is drawn.
#[test]
fn a_picture_that_is_too_large_is_left_out() {
    let page = picture_page() + &text_page("Words");
    for (size, packing) in [
        ("/Width 100000 /Height 100000", ""),
        ("/Width 60000 /Height 60000", "/Filter /JPXDecode"),
        ("/Width 60000 /Height 60000", "/Filter /JBIG2Decode"),
        (
            "/Width 60000 /Height 60000",
            "/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 60000 >>",
        ),
        ("/Width 2147483647 /Height 2147483647", "/Filter /DCTDecode"),
    ] {
        let picture = format!("{size} {packing} /ColorSpace /DeviceGray /BitsPerComponent 8");
        let start = Instant::now();
        let file = pdf_with(std::slice::from_ref(&page), &picture, &[0x55; 400], "");
        let page = drawn(file, 1).expect("the words");
        assert!(page.parts.iter().any(|part| *part < 60), "{size} {packing}");
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "{size} {packing}"
        );
    }
}
