//! What opening a PDF may cost.
//!
//! The parts of a PDF are packed, and a file of one megabyte can unpack to
//! gigabytes. The library that reads PDFs unpacks whatever it is given, so
//! every packed part is measured here first by unpacking it into nothing, and
//! a file whose parts together pass [`MAX_UNPACKED`] is refused.
//!
//! * A picture is not measured when only text is wanted. It is renamed to a
//!   kind of data the library never reads as text, so a file cannot pass a
//!   page off as a picture.
//! * A part that does not unpack is locked with a password (often an empty
//!   one, which opens) or damaged. What it would unpack to is unknown, so
//!   such parts together may be at most [`MAX_UNKNOWN`] long.

use std::borrow::Cow;
use std::io::Read;
use std::ops::Range;
use std::time::Instant;

use hayro_interpret::hayro_syntax::object::dict::keys::{F, FILTER, SUBTYPE};
use hayro_interpret::hayro_syntax::object::{Array, Dict, FromBytes, MaybeRef, Name, Object};

use super::PdfError;

/// The most the parts of a file may unpack to, all together.
const MAX_UNPACKED: u64 = 512 * 1024 * 1024;
/// The most one picture may unpack to. A larger one is made unreadable.
const MAX_PICTURE: u64 = 256 * 1024 * 1024;
/// The most one part may unpack to when it is packed twice.
const MAX_STEP: usize = 64 * 1024 * 1024;
/// The most bytes of parts that cannot be measured.
const MAX_UNKNOWN: usize = 2 * 1024 * 1024;

/// How a part is packed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Packing {
    Flate,
    Lzw,
    RunLength,
    Ascii85,
    Hex,
    Jpeg,
    Jpeg2000,
    /// Black and white scans.
    Jbig2,
    Fax,
}

impl Packing {
    /// Only pictures are packed this way. The library reads no text from them.
    pub fn is_picture(self) -> bool {
        matches!(self, Self::Jpeg | Self::Jpeg2000 | Self::Jbig2 | Self::Fax)
    }
}

fn packing_of(name: &[u8]) -> Option<Packing> {
    Some(match name {
        b"FlateDecode" | b"Fl" => Packing::Flate,
        b"LZWDecode" | b"LZW" => Packing::Lzw,
        b"RunLengthDecode" | b"RL" => Packing::RunLength,
        b"ASCII85Decode" | b"A85" => Packing::Ascii85,
        b"ASCIIHexDecode" | b"AHx" => Packing::Hex,
        b"DCTDecode" | b"DCT" => Packing::Jpeg,
        b"JPXDecode" => Packing::Jpeg2000,
        b"JBIG2Decode" => Packing::Jbig2,
        b"CCITTFaxDecode" | b"CCF" => Packing::Fax,
        _ => return None,
    })
}

/// The steps a part is packed in, the outermost first. `None` when the file
/// names them somewhere else, which no program that writes PDFs does.
pub fn steps(dict: &Dict<'_>) -> Option<Vec<Packing>> {
    for key in [F, FILTER] {
        match dict.get_raw::<Object<'_>>(key) {
            None => {}
            Some(MaybeRef::Ref(_)) => return None,
            Some(MaybeRef::NotRef(Object::Name(name))) => {
                if let Some(step) = packing_of(&name) {
                    return Some(vec![step]);
                }
            }
            Some(MaybeRef::NotRef(Object::Array(names))) => return steps_of(&names),
            Some(MaybeRef::NotRef(_)) => {}
        }
    }
    Some(Vec::new())
}

fn steps_of(names: &Array<'_>) -> Option<Vec<Packing>> {
    let mut steps = Vec::new();
    for name in names.raw_iter() {
        match name {
            MaybeRef::Ref(_) => return None,
            MaybeRef::NotRef(Object::Name(name)) => steps.extend(packing_of(&name)),
            MaybeRef::NotRef(_) => {}
        }
    }
    Some(steps)
}

/// A packed part of the file.
struct Part {
    dict: Range<usize>,
    /// Where its data starts.
    start: usize,
}

fn is_blank(b: u8) -> bool {
    matches!(b, 0 | b'\t' | b'\n' | 0x0c | b'\r' | b' ')
}

/// The first place at or after `at` that is neither white space nor a comment.
fn skip_blank(bytes: &[u8], mut at: usize) -> usize {
    while let Some(b) = bytes.get(at) {
        if is_blank(*b) {
            at += 1;
        } else if *b == b'%' {
            while bytes.get(at).is_some_and(|b| !matches!(b, b'\n' | b'\r')) {
                at += 1;
            }
        } else {
            break;
        }
    }
    at
}

/// The part whose object starts at `at`, if it holds data.
fn part_at(bytes: &[u8], at: usize) -> Option<(Part, Dict<'_>)> {
    let from = skip_blank(bytes, at);
    let rest = bytes.get(from..)?;
    if !rest.starts_with(b"<<") {
        return None;
    }
    let dict = Dict::from_bytes(rest)?;
    // The dictionary's own bytes, with or without its brackets.
    let inside = dict.data().len();
    let bare = !dict.data().starts_with(b"<<");
    let end = from + inside + if bare { 4 } else { 0 };
    let mut start = skip_blank(bytes, end);
    if !bytes.get(start..)?.starts_with(b"stream") {
        return None;
    }
    start += 6;
    while bytes
        .get(start)
        .is_some_and(|b| matches!(b, b' ' | b'\t' | 0 | 0x0c))
    {
        start += 1;
    }
    start += match bytes.get(start..)? {
        [b'\r', b'\n', ..] => 2,
        [b'\r' | b'\n', ..] => 1,
        _ => 0,
    };
    Some((
        Part {
            dict: from..end,
            start,
        },
        dict,
    ))
}

/// Collects unpacked data, or only counts it.
struct Out {
    size: u64,
    kept: Option<Vec<u8>>,
}

impl Out {
    fn new(keep: bool) -> Self {
        Self {
            size: 0,
            kept: keep.then(Vec::new),
        }
    }

    /// Whether there is room for more.
    fn add(&mut self, data: &[u8]) -> bool {
        self.size += data.len() as u64;
        if let Some(kept) = &mut self.kept {
            kept.extend_from_slice(data);
            return kept.len() <= MAX_STEP;
        }
        self.size <= MAX_UNPACKED
    }
}

/// Unpacks `data` one step. `None` when it is not packed that way.
fn unpack(step: Packing, data: &[u8], keep: bool) -> Option<Out> {
    let mut out = Out::new(keep);
    let whole = match step {
        Packing::Flate => inflate(data, &mut out),
        Packing::Lzw => {
            // The two ways codes grow; the file does not say which reliably.
            let mut late = Out::new(false);
            let known = lzw(data, true, &mut out);
            let late_known = lzw(data, false, &mut late);
            out.size = out.size.max(late.size);
            known || late_known
        }
        Packing::RunLength => run_length(data, &mut out),
        Packing::Ascii85 => ascii_85(data, &mut out),
        Packing::Hex => {
            let digits: Vec<u8> = data
                .iter()
                .take_while(|b| **b != b'>')
                .filter_map(|b| {
                    char::from(*b)
                        .to_digit(16)
                        .and_then(|d| u8::try_from(d).ok())
                })
                .collect();
            digits
                .chunks(2)
                .all(|d| out.add(&[d[0] << 4 | d.get(1).copied().unwrap_or(0)]));
            true
        }
        Packing::Jpeg | Packing::Jpeg2000 | Packing::Jbig2 | Packing::Fax => true,
    };
    whole.then_some(out)
}

/// Whether `data` unpacks: it reached its end, or gave more than is allowed.
fn inflate(data: &[u8], out: &mut Out) -> bool {
    let body = match data {
        [a, b, rest @ ..]
            if a & 0x0f == 8
                && (u16::from(*a) << 8 | u16::from(*b)).is_multiple_of(31)
                && b & 0x20 == 0 =>
        {
            rest
        }
        _ => data,
    };
    // A block of 32 KiB of zeros first: data may refer to what stands before
    // its start, which the library reads as zeros.
    const WINDOW: usize = 32 * 1024;
    let mut first = vec![0u8; WINDOW + 5];
    first[1..5].copy_from_slice(&[0x00, 0x80, 0xff, 0x7f]);
    let mut reader = flate2::read::DeflateDecoder::new(first.as_slice().chain(body));
    let mut buffer = vec![0u8; WINDOW];
    if reader.read_exact(&mut buffer).is_err() {
        return false;
    }
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => return true,
            Ok(n) => {
                if !out.add(&buffer[..n]) {
                    return true;
                }
            }
            // Cut or damaged after a good start is still readable up to there.
            Err(_) => return out.size >= 4 * 1024,
        }
    }
}

/// Whether `data` holds LZW codes; `early`: a code grows one entry early.
fn lzw(data: &[u8], early: bool, out: &mut Out) -> bool {
    const CLEAR: usize = 256;
    const END: usize = 257;
    let mut table: Vec<(usize, usize)> = Vec::new();
    // Every entry is a piece of what was written before it.
    let mut written: Vec<u8> = Vec::new();
    let mut last: Option<(usize, usize)> = None;
    let (mut bits, mut have, mut width) = (0u32, 0u32, 9u32);
    let mut codes = 0usize;
    for byte in data {
        bits = (bits << 8) | u32::from(*byte);
        have += 8;
        if have < width {
            continue;
        }
        have -= width;
        let code = ((bits >> have) & ((1 << width) - 1)) as usize;
        codes += 1;
        if code == END {
            return true;
        }
        if code == CLEAR {
            table.clear();
            written.clear();
            last = None;
            width = 9;
            continue;
        }
        let at = written.len();
        if code < CLEAR {
            written.push(u8::try_from(code).unwrap_or_default());
        } else if let Some((from, len)) = table.get(code - 258).copied() {
            written.extend_from_within(from..from + len);
        } else if let (Some((from, len)), true) = (last, code - 258 == table.len()) {
            written.extend_from_within(from..from + len);
            written.push(written[from]);
        } else {
            return codes > 64;
        }
        if !out.add(&written[at..]) {
            return true;
        }
        if let Some((from, len)) = last
            && table.len() < 4096 - 258
        {
            // The entry before and the first letter of this one, which
            // follows it in what was written.
            table.push((from, len + 1));
        }
        last = Some((at, written.len() - at));
        let next = table.len() + 258 + usize::from(early);
        width = match next {
            0..512 => 9,
            512..1024 => 10,
            1024..2048 => 11,
            _ => 12,
        };
    }
    true
}

fn run_length(data: &[u8], out: &mut Out) -> bool {
    let mut at = 0;
    while let Some(length) = data.get(at).copied() {
        at += 1;
        let room = match length {
            0..=127 => {
                let end = (at + usize::from(length) + 1).min(data.len());
                let room = out.add(&data[at.min(end)..end]);
                at = end;
                room
            }
            128 => return true,
            129..=255 => {
                let Some(byte) = data.get(at) else {
                    return true;
                };
                at += 1;
                out.add(&vec![*byte; 257 - usize::from(length)])
            }
        };
        if !room {
            return true;
        }
    }
    true
}

fn ascii_85(data: &[u8], out: &mut Out) -> bool {
    let mut group: Vec<u32> = Vec::with_capacity(5);
    for b in data {
        match b {
            b'~' => break,
            b'z' if group.is_empty() => {
                if !out.add(&[0; 4]) {
                    return true;
                }
            }
            b'!'..=b'u' => group.push(u32::from(b - b'!')),
            _ => continue,
        }
        if group.len() == 5 {
            let word = group
                .iter()
                .fold(0u32, |w, d| w.wrapping_mul(85).wrapping_add(*d));
            group.clear();
            if !out.add(&word.to_be_bytes()) {
                return true;
            }
        }
    }
    if group.len() > 1 {
        let keep = group.len() - 1;
        group.resize(5, 84);
        let word = group
            .iter()
            .fold(0u32, |w, d| w.wrapping_mul(85).wrapping_add(*d));
        out.add(&word.to_be_bytes()[..keep]);
    }
    true
}

/// What the part unpacks to, all its steps together. `None` when it does not
/// unpack.
fn measure(data: &[u8], steps: &[Packing]) -> Option<u64> {
    let mut data = Cow::Borrowed(data);
    let mut size = 0;
    for (i, step) in steps.iter().enumerate() {
        if step.is_picture() {
            break;
        }
        let out = unpack(*step, &data, i + 1 < steps.len())?;
        size += out.size;
        match out.kept {
            Some(kept) if kept.len() > MAX_STEP => return Some(MAX_UNPACKED + 1),
            Some(kept) => data = Cow::Owned(kept),
            None => break,
        }
    }
    Some(size)
}

/// Renames how a picture is packed, so that nothing reads it as text. False
/// when the name is written in a way that leaves no room for the new one.
fn disarm(dict: &mut [u8]) -> bool {
    const PICTURE: &[u8] = b"/DCTDecode";
    for name in [
        b"/FlateDecode".as_slice(),
        b"/LZWDecode",
        b"/RunLengthDecode",
        b"/ASCII85Decode",
        b"/ASCIIHexDecode",
    ] {
        while let Some(at) = find(dict, name, 0) {
            dict[at..at + name.len()].fill(b' ');
            dict[at..at + PICTURE.len()].copy_from_slice(PICTURE);
        }
    }
    Dict::from_bytes(dict)
        .and_then(|d| steps(&d))
        .is_some_and(|s| s.iter().any(|step| step.is_picture()))
}

fn find(bytes: &[u8], word: &[u8], from: usize) -> Option<usize> {
    let rest = bytes.get(from..)?;
    rest.windows(word.len())
        .position(|w| w == word)
        .map(|at| at + from)
}

/// Refuses a file that unpacks to more than is allowed. `pictures`: they are
/// wanted, each may be as large as everything else together; otherwise they
/// are made unreadable.
pub fn check(bytes: &mut [u8], pictures: bool, until: Instant) -> Result<(), PdfError> {
    let mut total = 0u64;
    let mut unknown = 0usize;
    // Where the last part that could not be measured starts.
    let mut open: Option<usize> = None;
    let mut at = 0;
    while let Some(found) = find(bytes, b"obj", at) {
        at = found + 3;
        if Instant::now() >= until {
            return Err(PdfError::TooBig);
        }
        let Some((part, dict)) = part_at(bytes, at) else {
            continue;
        };
        if let Some(start) = open.take() {
            unknown += found.saturating_sub(start);
        }
        let picture = matches!(
            dict.get_raw::<Name<'_>>(SUBTYPE),
            Some(MaybeRef::NotRef(name)) if &*name == b"Image"
        );
        let Some(steps) = steps(&dict) else {
            return Err(PdfError::TooBig);
        };
        drop(dict);
        if picture && !pictures && (steps.is_empty() || disarm(&mut bytes[part.dict.clone()])) {
            continue;
        }
        match measure(&bytes[part.start.min(bytes.len())..], &steps) {
            Some(size) if picture && size <= MAX_PICTURE => {}
            Some(_) if picture && disarm(&mut bytes[part.dict.clone()]) => {}
            Some(size) => total += size,
            None => open = Some(part.start),
        }
        if total > MAX_UNPACKED || unknown > MAX_UNKNOWN {
            return Err(PdfError::TooBig);
        }
    }
    if let Some(start) = open {
        unknown += bytes.len().saturating_sub(start);
    }
    if unknown > MAX_UNKNOWN {
        return Err(PdfError::TooBig);
    }
    Ok(())
}
