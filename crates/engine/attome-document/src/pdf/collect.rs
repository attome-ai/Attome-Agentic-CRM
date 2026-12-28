//! What a page draws: its characters with their places, the straight lines
//! that rule a table, and how much of the page its pictures cover.

use hayro_interpret::font::{Glyph as FontGlyph, GlyphRun};
use hayro_interpret::hayro_cmap::BfString;
use hayro_interpret::hayro_syntax::object::dict::keys::ACTUAL_TEXT;
use hayro_interpret::hayro_syntax::object::{Dict, String as PdfString};
use hayro_interpret::hayro_syntax::page::Page;
use hayro_interpret::kurbo::{Affine, BezPath, PathEl, Point, Rect};
use hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
    InterpreterCache, InterpreterSettings, SoftMask, TransformExt, interpret_page,
};

use std::time::Instant;

/// The most characters read from one page (a drawing made of text can hold
/// millions).
const MAX_GLYPHS: usize = 200_000;
/// The most straight lines kept from one page.
const MAX_RULES: usize = 20_000;

/// One drawn character, or a ligature of several.
#[derive(Debug, Clone)]
pub struct Glyph {
    pub text: String,
    /// Where it starts and ends on its baseline, and the baseline's angle.
    pub from: Point,
    pub to: Point,
    /// The height of its font on the page.
    pub size: f64,
    /// The text came from the file's own replacement text, not from its font.
    pub replaced: bool,
}

/// A straight line: at `at`, from `from` to `to`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rule {
    pub at: f64,
    pub from: f64,
    pub to: f64,
}

/// Everything read from one page, in points from its top left corner.
#[derive(Debug, Default)]
pub struct Drawn {
    pub width: f64,
    pub height: f64,
    pub glyphs: Vec<Glyph>,
    pub across: Vec<Rule>,
    pub down: Vec<Rule>,
    /// The share of the page its pictures cover, at most 1.
    pub pictures: f64,
    /// The most pixels one picture has.
    pub largest_picture: u64,
    /// Characters drawn with a font that does not say what they are.
    pub unknown: usize,
    /// Shapes drawn (text turned into outlines is drawn this way).
    pub shapes: usize,
}

struct Collector {
    drawn: Drawn,
    until: Instant,
    /// Open replacement texts: the text, and the first character under it.
    marked: Vec<Option<(String, usize)>>,
}

/// A PDF text string: UTF-16 or UTF-8 with its mark, else Latin.
fn pdf_text(bytes: &[u8]) -> String {
    match bytes {
        [0xFE, 0xFF, rest @ ..] => char::decode_utf16(
            rest.chunks_exact(2)
                .map(|c| u16::from_be_bytes([c[0], c[1]])),
        )
        .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect(),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => bytes.iter().map(|b| char::from(*b)).collect(),
    }
}

/// A character that says nothing: no text, a control code, a private code or
/// the replacement character.
fn is_unknown(text: &str) -> bool {
    text.is_empty()
        || text.chars().all(|c| {
            c == char::REPLACEMENT_CHARACTER
                || (c.is_control() && !c.is_whitespace())
                || matches!(c, '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..='\u{10ffff}')
        })
}

impl Collector {
    /// The library has no way to stop a page it is working out, and a small
    /// file can ask for years of work, so a page that is out of time is left
    /// by unwinding. Every part of a page that is drawn passes here.
    fn stop_when_late(&self) {
        if Instant::now() >= self.until {
            std::panic::resume_unwind(Box::new("out of time"));
        }
    }

    fn rule(&mut self, r: Rect) {
        let (w, h) = (r.width(), r.height());
        if h <= 3.0 && w >= 8.0 && self.drawn.across.len() < MAX_RULES {
            self.drawn.across.push(Rule {
                at: r.center().y,
                from: r.x0,
                to: r.x1,
            });
        } else if w <= 3.0 && h >= 8.0 && self.drawn.down.len() < MAX_RULES {
            self.drawn.down.push(Rule {
                at: r.center().x,
                from: r.y0,
                to: r.y1,
            });
        }
    }

    /// The edges of a drawn or shaded box.
    fn edges(&mut self, r: Rect) {
        if r.width() <= 3.0 || r.height() <= 3.0 {
            return self.rule(r);
        }
        if r.width() < 12.0 || r.height() < 8.0 {
            return;
        }
        self.rule(Rect::new(r.x0, r.y0, r.x1, r.y0));
        self.rule(Rect::new(r.x0, r.y1, r.x1, r.y1));
        self.rule(Rect::new(r.x0, r.y0, r.x0, r.y1));
        self.rule(Rect::new(r.x1, r.y0, r.x1, r.y1));
    }

    fn part(&mut self, points: &[Point], stroked: bool) {
        if points.len() < 2 || points.len() > 6 {
            return;
        }
        if stroked {
            for pair in points.windows(2) {
                self.rule(Rect::from_points(pair[0], pair[1]));
            }
        } else {
            let first = Rect::from_points(points[0], points[0]);
            self.edges(points.iter().fold(first, |r, p| r.union_pt(*p)));
        }
    }
}

impl<'a> Device<'a> for Collector {
    fn draw_path(&mut self, path: &BezPath, props: DrawProps<'a>, mode: &DrawMode) {
        self.stop_when_late();
        self.drawn.shapes += 1;
        if matches!(mode, DrawMode::Invisible) {
            return;
        }
        let stroked = matches!(mode, DrawMode::Stroke(_));
        let mut points: Vec<Point> = Vec::new();
        for element in path.elements() {
            match element {
                PathEl::MoveTo(p) => {
                    let part = std::mem::take(&mut points);
                    self.part(&part, stroked);
                    points.push(props.transform * *p);
                }
                PathEl::LineTo(p) => points.push(props.transform * *p),
                PathEl::ClosePath => {
                    if let Some(first) = points.first().copied() {
                        points.push(first);
                    }
                }
                // A curve is part of a drawing, not of a table.
                PathEl::QuadTo(..) | PathEl::CurveTo(..) => {
                    points.clear();
                    return;
                }
            }
            if points.len() > 64 {
                return;
            }
        }
        self.part(&points, stroked);
    }

    fn draw_rect(&mut self, rect: &Rect, props: DrawProps<'a>, _: &DrawMode) {
        self.stop_when_late();
        self.drawn.shapes += 1;
        self.edges(props.transform.transform_rect_bbox(*rect));
    }

    fn push_clip_path(&mut self, _: &ClipPath) {
        self.stop_when_late();
    }

    fn push_transparency_group(
        &mut self,
        _: f32,
        _: Option<SoftMask<'a>>,
        _: BlendMode,
        _: bool,
        _: bool,
    ) {
        self.stop_when_late();
    }

    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        self.stop_when_late();
        for glyph in run.glyphs() {
            if self.drawn.glyphs.len() >= MAX_GLYPHS {
                return;
            }
            let place: Affine = props.transform * glyph.transform();
            let from = place * Point::ZERO;
            let up = place * Point::new(0.0, 1000.0) - from;
            let text = match glyph.as_unicode() {
                Some(BfString::Char(c)) => c.to_string(),
                Some(BfString::String(s)) => s,
                None => String::new(),
            };
            let advance = match &**glyph {
                FontGlyph::Outline(g) => g.advance_width(),
                FontGlyph::Type3(g) => g.advance_width(),
            };
            let to = place * Point::new(f64::from(advance.unwrap_or(500.0)), 0.0);
            let mut size = up.hypot();
            // A font drawn by the file itself has units of its own; there a
            // letter is about half as wide as it is high.
            let wide = (to - from).hypot();
            if matches!(&**glyph, FontGlyph::Type3(_))
                && wide > 0.0
                && !(0.7..=8.0).contains(&(size / wide))
            {
                size = 2.0 * wide;
            }
            if !(from.is_finite() && to.is_finite() && size.is_finite()) || size < 0.5 {
                continue;
            }
            if is_unknown(&text) {
                self.drawn.unknown += 1;
                // Kept while a replacement text is open: it names them.
                if !self.marked.iter().any(Option::is_some) {
                    continue;
                }
            }
            self.drawn.glyphs.push(Glyph {
                text,
                from,
                to,
                size,
                replaced: false,
            });
        }
    }

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        let (w, h) = (f64::from(image.width()), f64::from(image.height()));
        let page = Rect::new(0.0, 0.0, self.drawn.width, self.drawn.height);
        let shown = props
            .transform
            .transform_rect_bbox(Rect::new(0.0, 0.0, w, h))
            .intersect(page);
        if page.area() > 0.0 {
            self.drawn.pictures = (self.drawn.pictures + shown.area() / page.area()).min(1.0);
        }
        let pixels = u64::from(image.width()) * u64::from(image.height());
        self.drawn.largest_picture = self.drawn.largest_picture.max(pixels);
    }

    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn begin_marked_content(&mut self, _: &[u8], properties: Option<&Dict<'_>>) {
        let open = self.marked.iter().any(Option::is_some);
        let text = properties
            .filter(|_| !open)
            .and_then(|p| p.get::<PdfString<'_>>(ACTUAL_TEXT))
            .map(|s| (pdf_text(s.as_bytes()), self.drawn.glyphs.len()));
        self.marked.push(text);
    }

    fn end_marked_content(&mut self) {
        let Some(Some((text, first))) = self.marked.pop() else {
            return;
        };
        let under = self
            .drawn
            .glyphs
            .split_off(first.min(self.drawn.glyphs.len()));
        let (Some(start), Some(end)) = (under.first(), under.last()) else {
            return;
        };
        if text
            .trim_matches(|c: char| c.is_control() || c == '\u{ad}')
            .is_empty()
        {
            return;
        }
        self.drawn.glyphs.push(Glyph {
            text,
            from: start.from,
            to: end.to,
            size: start.size,
            replaced: true,
        });
    }
}

/// Reads what `page` draws. Unwinds when it takes longer than `until`.
pub fn collect<'a>(page: &Page<'a>, cache: &InterpreterCache<'a>, until: Instant) -> Drawn {
    let (width, height) = page.render_dimensions();
    let mut collector = Collector {
        drawn: Drawn {
            width: f64::from(width),
            height: f64::from(height),
            ..Drawn::default()
        },
        until,
        marked: Vec::new(),
    };
    let place = page.initial_transform(true);
    let mut context = Context::new(
        place.to_kurbo(),
        Rect::new(0.0, 0.0, f64::from(width), f64::from(height)),
        cache,
        page.xref(),
        InterpreterSettings::default(),
    );
    interpret_page(page, &mut context, &mut collector);
    collector.drawn
}
