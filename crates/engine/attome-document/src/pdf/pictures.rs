//! What unpacking a picture of a PDF may cost.
//!
//! A picture says how large it is, and the library takes the memory for that
//! before it looks at the data: a file of a few lines can ask for more than a
//! server has. So a picture is unpacked only after its size was checked here.
//!
//! Two kinds of packing say too little beforehand, and unpacking them cannot
//! be stopped from the library that reads PDFs. They are unpacked once here
//! first, with a limit on memory and time, and only what passes is unpacked
//! again to be shown.

use std::time::Instant;

use hayro_interpret::hayro_syntax::object::dict::keys::{
    BITS_PER_COMPONENT, BPC, COLORSPACE, COLUMNS, CS, DECODE_PARMS, DP, H, HEIGHT, IM, IMAGE_MASK,
    JBIG2_GLOBALS, MASK, N, SMASK, W, WIDTH,
};
use hayro_interpret::hayro_syntax::object::{Array, Dict, Name, Object, Stream};

use super::guard::{Packing, steps};

/// The most values, a pixel times its colours, one picture may unpack to. An
/// A4 page in colour at 600 dots to the inch has 105 million.
const MAX_VALUES: u64 = 160_000_000;
/// The same for JPEG 2000, which takes four bytes for each.
const MAX_WAVE_VALUES: u64 = 40_000_000;
/// The most memory the parts of a JBIG2 picture may take.
const MAX_FAX_BYTES: usize = 192 * 1024 * 1024;
/// The most memory for the lists of a JPEG 2000 picture's parts, and the most
/// tiles, each colour counted.
const MAX_WAVE_LISTS: u64 = 160 * 1024 * 1024;
const MAX_WAVE_TILES: u64 = 40_000;

/// Whether `picture`, and the picture that says where it shows, can be
/// unpacked. `shown`: the size it is wanted in.
pub fn fits(picture: &Stream<'_>, shown: (u32, u32), until: Instant) -> bool {
    one_fits(picture, shown, until)
        && [SMASK, MASK].iter().all(|key| {
            picture
                .dict()
                .get::<Stream<'_>>(*key)
                .is_none_or(|mask| one_fits(&mask, shown, until))
        })
}

fn one_fits(picture: &Stream<'_>, shown: (u32, u32), until: Instant) -> bool {
    let dict = picture.dict();
    let number = |short: &[u8], long: &[u8]| {
        dict.get::<u32>(short)
            .or_else(|| dict.get::<u32>(long))
            .map_or(0, u64::from)
    };
    let (width, height) = (number(W, WIDTH), number(H, HEIGHT));
    let pixels = width.saturating_mul(height);
    // The library must see the same steps, and a picture packed again as
    // something else is made by no program.
    let Some(steps) = steps(dict).filter(|s| s.len() == picture.filters().len()) else {
        return false;
    };
    let (last, before) = steps
        .split_last()
        .map_or((None, &[][..]), |(l, b)| (Some(*l), b));
    if before.iter().any(|step| step.is_picture()) {
        return false;
    }
    match last {
        Some(Packing::Jpeg) => pixels.saturating_mul(colours(dict).max(3)) <= MAX_VALUES,
        Some(Packing::Fax) => {
            let columns = params(dict)
                .iter()
                .filter_map(|p| p.get::<usize>(COLUMNS))
                .fold(1728, |most, c| {
                    most.max(u64::try_from(c).unwrap_or(u64::MAX))
                });
            columns.max(width).saturating_mul(height) <= MAX_VALUES
        }
        Some(Packing::Jbig2) => {
            before.is_empty() && fax_fits(&picture.raw_data(), &params(dict), until)
        }
        Some(Packing::Jpeg2000) => {
            before.is_empty() && wave_fits(&picture.raw_data(), shown, until)
        }
        _ => pixels.saturating_mul(colours(dict)) <= MAX_VALUES,
    }
}

/// How the data was packed: a dictionary for each step.
fn params<'a>(dict: &Dict<'a>) -> Vec<Dict<'a>> {
    let mut all = Vec::new();
    for key in [DP, DECODE_PARMS] {
        all.extend(dict.get::<Dict<'_>>(key));
        if let Some(list) = dict.get::<Array<'_>>(key) {
            all.extend(list.iter::<Object<'_>>().filter_map(Object::into_dict));
        }
    }
    all
}

/// How many values a pixel has. The most possible when the file names its
/// colours somewhere else.
fn colours(dict: &Dict<'_>) -> u64 {
    const MOST: u64 = 32;
    let is_mask = dict
        .get::<bool>(IM)
        .or_else(|| dict.get::<bool>(IMAGE_MASK));
    if is_mask == Some(true) {
        return 1;
    }
    let plain = |name: &[u8]| match name {
        b"DeviceGray" | b"G" | b"CalGray" | b"Indexed" | b"I" | b"Separation" => 1,
        b"DeviceRGB" | b"RGB" | b"CalRGB" | b"Lab" => 3,
        b"DeviceCMYK" | b"CMYK" => 4,
        _ => MOST,
    };
    // One value of 16 bits takes the room of two.
    let deep = dict
        .get::<u8>(BPC)
        .or_else(|| dict.get::<u8>(BITS_PER_COMPONENT))
        .is_some_and(|bits| bits > 8);
    let count = match dict
        .get::<Object<'_>>(CS)
        .or_else(|| dict.get::<Object<'_>>(COLORSPACE))
    {
        // Then the picture itself says.
        None => 4,
        Some(Object::Name(name)) => plain(&name),
        Some(Object::Array(space)) => {
            let mut parts = space.iter::<Object<'_>>();
            let name = parts.next().and_then(Object::into_name);
            match (name.as_deref(), parts.next()) {
                (Some(b"ICCBased"), Some(Object::Stream(profile))) => {
                    profile.dict().get::<u8>(N).map_or(MOST, u64::from)
                }
                (Some(b"DeviceN"), Some(Object::Array(names))) => {
                    names.iter::<Name<'_>>().count().max(1) as u64
                }
                (Some(name), _) => plain(name),
                (None, _) => MOST,
            }
        }
        Some(_) => MOST,
    };
    count.max(1) * if deep { 2 } else { 1 }
}

/// Unpacks a JBIG2 picture (black and white scans) within limits.
fn fax_fits(data: &[u8], params: &[Dict<'_>], until: Instant) -> bool {
    let settings = hayro_jbig2::DecodeSettings {
        memory_limit: Some(MAX_FAX_BYTES),
        cancel: Some(hayro_jbig2::CancelHandle::new(move || {
            Instant::now() >= until
        })),
        ..hayro_jbig2::DecodeSettings::default()
    };
    let shared = params
        .iter()
        .find_map(|p| p.get::<Stream<'_>>(JBIG2_GLOBALS))
        .and_then(|s| s.decoded_data().ok());
    let shared = match shared {
        Some(shared) => match hayro_jbig2::Globals::new(&shared, &settings) {
            Ok(shared) => Some(shared),
            Err(_) => return false,
        },
        None => None,
    };
    hayro_jbig2::Page::new_embedded(data, shared.as_ref(), &settings).is_ok_and(|page| {
        u64::from(page.width()) * u64::from(page.height()) <= MAX_VALUES && page.decode().is_ok()
    })
}

/// Unpacks a JPEG 2000 picture within limits.
fn wave_fits(data: &[u8], shown: (u32, u32), until: Instant) -> bool {
    if !wave_lists_fit(data) {
        return false;
    }
    let settings = hayro_jpeg2000::DecodeSettings {
        resolve_palette_indices: false,
        target_resolution: Some(shown),
        cancel: Some(hayro_jpeg2000::CancelHandle::new(move || {
            Instant::now() >= until
        })),
        ..hayro_jpeg2000::DecodeSettings::default()
    };
    hayro_jpeg2000::Image::new(data, &settings).is_ok_and(|image| {
        let values = u64::from(image.color_space().num_channels()) + u64::from(image.has_alpha());
        let pixels = u64::from(image.width()) * u64::from(image.height());
        pixels.saturating_mul(values) <= MAX_WAVE_VALUES
            && image
                .decode(&mut hayro_jpeg2000::DecoderContext::default())
                .is_ok()
    })
}

/// Reads whole numbers one after the other, the highest byte first.
struct Numbers<'a>(&'a [u8]);

impl Numbers<'_> {
    fn next(&mut self, bytes: usize) -> Option<u64> {
        let (number, rest) = self.0.split_at_checked(bytes)?;
        self.0 = rest;
        Some(number.iter().fold(0, |n, b| n << 8 | u64::from(*b)))
    }
}

/// How a JPEG 2000 picture is cut up: its size and its blocks.
struct Cut {
    levels: u64,
    /// The size of a block as powers of two, both sides added.
    block: u32,
    /// For each level the size of its groups of blocks, as powers of two.
    groups: Vec<(u32, u32)>,
}

impl Cut {
    fn read(mut n: Numbers<'_>) -> Option<Self> {
        let grouped = n.next(1)? & 1 == 1;
        Self::read_rest(n, grouped)
    }

    fn read_rest(mut n: Numbers<'_>, grouped: bool) -> Option<Self> {
        let levels = n.next(1).filter(|l| *l <= 32)?;
        let (wide, high) = (n.next(1)?, n.next(1)?);
        if wide > 8 || high > 8 || wide + high > 8 {
            return None;
        }
        n.next(2)?;
        let mut groups = Vec::new();
        for _ in 0..=levels {
            let size = if grouped {
                u32::try_from(n.next(1)?).ok()?
            } else {
                0xff
            };
            groups.push((size & 15, size >> 4));
        }
        Some(Self {
            levels,
            block: u32::try_from(wide + high + 4).ok()?,
            groups,
        })
    }

    /// The memory for the lists of all parts of a picture of this size.
    fn lists(&self, width: u64, height: u64, layers: u64) -> u64 {
        let block = 140 + 24 * layers;
        let mut bytes = 0u64;
        for (level, (across, down)) in (0..=self.levels).zip(&self.groups) {
            let smaller = u32::try_from(self.levels - level).unwrap_or(0);
            let (wide, high) = ((width >> smaller) + 1, (height >> smaller) + 1);
            let groups = ((wide >> across) + 2).saturating_mul((high >> down) + 2);
            let blocks = groups.saturating_add(wide.saturating_mul(high) >> (self.block + 2));
            bytes = bytes
                .saturating_add(groups.saturating_mul(3 * 160))
                .saturating_add(blocks.saturating_mul(3 * block));
        }
        bytes
    }
}

/// Whether a JPEG 2000 picture is cut up in a sane way. It can ask for a list
/// entry for every pixel, in several places of the file; every place where
/// this could stand is looked at, so that none is missed.
fn wave_lists_fit(data: &[u8]) -> bool {
    let (mut width, mut height, mut colours) = (0u64, 0u64, 0u64);
    let mut layers = 1u64;
    let mut cuts: Vec<Cut> = Vec::new();
    for at in 0..data.len().saturating_sub(4) {
        if data[at] != 0xff {
            continue;
        }
        let n = |skip: usize| Numbers(data.get(at + skip..).unwrap_or_default());
        match data[at + 1] {
            // The size of the picture, right behind the mark of its start.
            0x51 if at >= 2 && data[at - 2..at] == [0xff, 0x4f] => {
                let mut n = n(6);
                let mut all = [0u64; 8];
                for one in &mut all {
                    let Some(number) = n.next(4) else {
                        return false;
                    };
                    *one = number;
                }
                let [x1, y1, x0, y0, tile_x, tile_y, from_x, from_y] = all;
                let Some(count) = n.next(2) else { return false };
                if tile_x == 0 || tile_y == 0 {
                    return false;
                }
                let tiles = x1
                    .saturating_sub(from_x)
                    .div_ceil(tile_x)
                    .saturating_mul(y1.saturating_sub(from_y).div_ceil(tile_y));
                if tiles.saturating_mul(count) > MAX_WAVE_TILES {
                    return false;
                }
                width = width.max(x1.saturating_sub(x0));
                height = height.max(y1.saturating_sub(y0));
                colours = colours.max(count);
            }
            // How all colours are cut up, and how one of them is.
            0x52 => {
                let mut n = n(4);
                let Some(grouped) = n.next(1) else { continue };
                let (Some(order), Some(count)) = (n.next(1), n.next(2)) else {
                    continue;
                };
                if order > 4 || !(1..=32).contains(&count) || n.next(1).is_none() {
                    continue;
                }
                if let Some(cut) = Cut::read_rest(n, grouped & 1 == 1) {
                    layers = layers.max(count);
                    cuts.push(cut);
                }
            }
            // With more than 256 colours their number takes two bytes.
            0x53 => cuts.extend([Cut::read(n(5)), Cut::read(n(6))].into_iter().flatten()),
            _ => {}
        }
        if cuts.len() > 100_000 {
            return false;
        }
    }
    cuts.iter()
        .all(|cut| cut.lists(width, height, layers).saturating_mul(colours) <= MAX_WAVE_LISTS)
}
