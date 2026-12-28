//! Draws one page in grey, for reading the text that only its picture holds.
//!
//! The library that works a page out can draw it too, but not within limits: a
//! page of a few lines can ask it for a pattern of a billion pieces, or for a
//! picture larger than the memory. Here every part that is drawn looks at the
//! clock, a picture is unpacked only when it fits ([`pictures`]), and what was
//! drawn when the time ran out is kept.

use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::rc::Rc;

use hayro_interpret::encode::EncodedShadingType;
use hayro_interpret::font::{Glyph, GlyphRun};
use hayro_interpret::hayro_syntax::page::Page;
use hayro_interpret::kurbo::{Affine, BezPath, Rect};
use hayro_interpret::pattern::{Pattern, ShadingPattern, TilingPattern};
use hayro_interpret::shading::ShadingType;
use hayro_interpret::{
    BlendMode, CacheKey, ClipPath, Context, Device, DrawMode, DrawProps, FillRule, Image,
    ImageData, ImageDrawProps, InterpreterCache, InterpreterSettings, LumaData, MaskType, Paint,
    SoftMask, StrokeProps, TransformExt, interpret_page,
};

use super::paint::{Area, Canvas, Clip, Clock, Cover, Ink, OutOfTime, Shape, Tone, Way, grey};
use super::pictures;

/// How large a page is drawn: about what models that read pages were made
/// for. An A4 page has 158 dots to the inch then.
pub const PIXELS: u32 = 2_400_000;
/// A small page is not drawn finer than this, dots for each point.
const MAX_SCALE: f64 = 300.0 / 72.0;
/// The longest side of a drawn page.
const MAX_SIDE: f64 = 10_000.0;
/// The most room that clips take together. A clip beyond it is a plain box.
const MAX_CLIPS: usize = 64 * 1024 * 1024;
/// The most masks worked out for one page. What is under one more is left out.
const MAX_MASKS: usize = 64;
/// The most groups drawn on their own, inside each other.
const MAX_LAYERS: usize = 8;
/// The most copies of a pattern. A finer pattern is only a background.
const MAX_COPIES: f64 = 64.0;
/// How fine a run of colours is looked at, on its longer side.
const SHADES: f64 = 128.0;
/// The most pieces of a drawn run of colours.
const MAX_MESH: usize = 4_000;

/// A drawn page: one byte for a pixel, 255 is white.
#[derive(Debug)]
pub struct Drawing {
    pub width: u32,
    pub height: u32,
    pub parts: Vec<u8>,
}

struct Painter<'c> {
    canvas: Canvas,
    clock: &'c Clock,
    /// The open clips, each with the room it takes.
    clips: Vec<(Clip, usize)>,
    /// The open groups, and what opening each one did.
    groups: Vec<Group>,
    /// Only where something is painted matters, not in which colour.
    shape_only: bool,
    masks_left: usize,
    last_mask: Option<(u128, Rc<Cover>)>,
}

struct Group {
    way: Way,
    has_layer: bool,
    has_clip: bool,
}

const PLAIN: Way = Way {
    strength: 1.0,
    blend: BlendMode::Normal,
};

impl<'c> Painter<'c> {
    fn new(canvas: Canvas, clock: &'c Clock, shape_only: bool, masks_left: usize) -> Self {
        Self {
            canvas,
            clock,
            clips: Vec::new(),
            groups: Vec::new(),
            shape_only,
            masks_left,
            last_mask: None,
        }
    }

    fn clip(&self) -> Clip {
        self.clips
            .last()
            .map_or_else(|| Clip::whole(self.canvas.area), |(clip, _)| clip.clone())
    }

    fn push(&mut self, clip: Clip, is_new: bool) {
        let room = clip
            .cover
            .as_ref()
            .filter(|_| is_new)
            .map_or(0, |c| c.parts.len());
        self.clips.push((clip, room));
    }

    fn has_room(&self, area: Area) -> bool {
        let taken: usize = self.clips.iter().map(|(_, room)| room).sum();
        taken + area.width() * area.height() <= MAX_CLIPS
    }

    fn push_shape(&mut self, shape: &Shape, rule: FillRule) {
        let clip = self.clip();
        let area = clip.area.and(shape.bounds());
        if self.has_room(area) {
            self.push(clip.and_shape(shape, rule, self.clock), true);
        } else {
            self.push(clip.within(area), false);
        }
    }

    fn push_mask(&mut self, mask: &SoftMask<'_>) {
        let clip = self.clip();
        match self.cover(mask) {
            Some(cover) if self.has_room(clip.area) => {
                self.push(clip.and_cover(&cover, self.clock), true);
            }
            _ => self.push(
                clip.within(Area {
                    x0: 0,
                    y0: 0,
                    x1: 0,
                    y1: 0,
                }),
                false,
            ),
        }
    }

    /// What `mask` lets through.
    fn cover(&mut self, mask: &SoftMask<'_>) -> Option<Rc<Cover>> {
        let key = mask.cache_key();
        if let Some((last, cover)) = &self.last_mask
            && *last == key
        {
            return Some(Rc::clone(cover));
        }
        self.masks_left = self.masks_left.checked_sub(1)?;
        let by_light = mask.mask_type() == MaskType::Luminosity;
        let [r, g, b, _] = mask.background_color().to_rgba().to_rgba8();
        let back = if by_light { grey(r, g, b) } else { 0 };
        let area = self.canvas.area;
        let mut painter = Painter::new(
            Canvas::new(area, back),
            self.clock,
            !by_light,
            self.masks_left,
        );
        mask.interpret(&mut painter);
        self.masks_left = painter.masks_left;
        let mut parts = painter.canvas.parts;
        if let Some(change) = mask.transfer_function() {
            change.apply_to(&mut parts);
        }
        let cover = Rc::new(Cover { area, parts });
        self.last_mask = Some((key, Rc::clone(&cover)));
        Some(cover)
    }

    /// How something is painted now, which itself asks for `blend`.
    fn way(&self, blend: BlendMode) -> Way {
        let group = self.groups.last().map_or(PLAIN, |g| g.way);
        Way {
            blend: if blend == BlendMode::Normal {
                group.blend
            } else {
                blend
            },
            ..group
        }
    }

    fn paint(&mut self, shape: &Shape, rule: FillRule, props: &DrawProps<'_>) {
        if let Some(mask) = &props.soft_mask {
            self.push_mask(mask);
        }
        let way = self.way(props.blend_mode);
        match &props.paint {
            Paint::Color(color) => {
                let [r, g, b, a] = color.to_rgba().to_rgba8();
                let ink = self.flat(grey(r, g, b), f32::from(a) / 255.0);
                self.fill(shape, rule, &ink, way);
            }
            Paint::Pattern(pattern) => match &**pattern {
                Pattern::Shading(shading) => {
                    let area = self.clip().area.and(shape.bounds());
                    if let Some(ink) = self.shaded(shading, area) {
                        let bounded = shading.shading.clip_path.as_ref();
                        if let Some(path) = bounded {
                            self.push_shape(
                                &Shape::inside(path, Affine::IDENTITY),
                                FillRule::NonZero,
                            );
                        }
                        self.fill(shape, rule, &ink, way);
                        if bounded.is_some() {
                            self.clips.pop();
                        }
                    }
                }
                Pattern::Tiling(tiling) => {
                    self.push_shape(shape, rule);
                    self.tiles(tiling, way);
                    self.clips.pop();
                }
            },
        }
        if props.soft_mask.is_some() {
            self.clips.pop();
        }
    }

    fn flat(&self, grey: u8, alpha: f32) -> Ink {
        Ink::Flat(if self.shape_only { 255 } else { grey }, alpha)
    }

    fn fill(&mut self, shape: &Shape, rule: FillRule, ink: &Ink, way: Way) {
        let clip = self.clip();
        self.canvas.fill(shape, rule, ink, way, &clip, self.clock);
    }

    /// A run of colours, looked at in a few places of `area`.
    #[allow(
        clippy::cast_possible_truncation,
        reason = "at most the number of shades"
    )]
    fn shaded(&self, pattern: &ShadingPattern, area: Area) -> Option<Ink> {
        let pieces = match &*pattern.shading.shading_type {
            ShadingType::TriangleMesh { triangles, .. } => triangles.len(),
            ShadingType::PatchMesh { patches, .. } => patches.len(),
            ShadingType::Dummy => return None,
            _ => 0,
        };
        if area.is_empty() || pieces > MAX_MESH {
            return None;
        }
        self.clock.check();
        let encoded = pattern.encode();
        if matches!(encoded.shading_type, EncodedShadingType::Dummy(_)) {
            return None;
        }
        let rect = area.rect();
        let scale = (SHADES / rect.width().max(rect.height())).min(1.0) as f32;
        let texture = encoded.render_texture(rect, scale);
        self.clock.check();
        let mut tone = Vec::with_capacity(texture.data.len() / 4);
        let mut strength = Vec::with_capacity(texture.data.len() / 4);
        for pixel in texture.data.chunks_exact(4) {
            tone.push(if self.shape_only {
                255
            } else {
                grey(pixel[0], pixel[1], pixel[2])
            });
            strength.push(pixel[3]);
        }
        let size = Affine::scale_non_uniform(texture.width.into(), texture.height.into());
        Some(Ink::Shaded {
            tone: Tone::of_grey(texture.width, texture.height, tone)?,
            strength: Tone::of_grey(texture.width, texture.height, strength)?,
            to_unit: (texture.transform * size).inverse(),
        })
    }

    /// Draws the copies of a pattern that stand in the open clip.
    #[allow(clippy::cast_possible_truncation, reason = "at most a few copies")]
    fn tiles(&mut self, pattern: &TilingPattern<'_>, way: Way) {
        let clip = self.clip();
        let back = pattern.matrix.inverse();
        if clip.area.is_empty() || !back.is_finite() {
            return;
        }
        let seen = back.transform_rect_bbox(clip.area.rect());
        let cell = pattern.bbox;
        let copies = |from: f64, to: f64, start: f64, end: f64, step: f64| {
            (((from - end) / step).ceil(), ((to - start) / step).floor())
        };
        let (wide, high) = (
            f64::from(pattern.x_step.abs()),
            f64::from(pattern.y_step.abs()),
        );
        let across = copies(seen.x0, seen.x1, cell.x0, cell.x1, wide);
        let down = copies(seen.y0, seen.y1, cell.y0, cell.y1, high);
        let count = (across.1 - across.0 + 1.0) * (down.1 - down.0 + 1.0);
        // Neither too many nor a number that is none.
        if !(count <= MAX_COPIES && across.0.abs() < 1e9 && down.0.abs() < 1e9) {
            return;
        }
        self.groups.push(Group {
            way: Way {
                strength: way.strength * pattern.opacity,
                ..way
            },
            has_layer: false,
            has_clip: false,
        });
        for j in down.0 as i64..=down.1 as i64 {
            for i in across.0 as i64..=across.1 as i64 {
                self.clock.check();
                let offset = Affine::translate((i as f64 * wide, j as f64 * high));
                pattern.interpret(self, pattern.matrix * offset);
            }
        }
        self.groups.pop();
    }

    fn picture(&mut self, image: &Image<'_, '_>, place: Affine, shown: (u32, u32), way: Way) {
        let clip = self.clip();
        let clock = self.clock;
        let shape_only = self.shape_only;
        let canvas = &mut self.canvas;
        let light = |l: LumaData| Tone::of_grey(l.width, l.height, l.data);
        let black = Ink::Flat(if shape_only { 255 } else { 0 }, 1.0);
        match image {
            Image::Raster(raster) => raster.with_rgba(
                |data, alpha| {
                    clock.check();
                    let tone = match data {
                        ImageData::Rgb(d) => Tone::of_colours(d.width, d.height, d.data),
                        ImageData::Luma(d) => light(d),
                    };
                    let alpha = alpha.and_then(light);
                    let tone = tone.filter(|_| !shape_only);
                    canvas.picture(tone, alpha, &black, place, way, &clip, clock);
                },
                Some(shown),
            ),
            Image::Stencil(stencil) => stencil.with_stencil(
                |shape, paint| {
                    clock.check();
                    let ink = match paint {
                        Paint::Color(color) if !shape_only => {
                            let [r, g, b, a] = color.to_rgba().to_rgba8();
                            Ink::Flat(grey(r, g, b), f32::from(a) / 255.0)
                        }
                        // Text under a pattern is still text.
                        _ => black,
                    };
                    canvas.picture(None, light(shape), &ink, place, way, &clip, clock);
                },
                Some(shown),
            ),
        }
    }
}

/// How wide a line of `props` is when `place` takes it to the page.
fn line_width(props: &StrokeProps, place: Affine) -> f64 {
    f64::from(props.line_width) * place.determinant().abs().sqrt()
}

impl<'a> Device<'a> for Painter<'_> {
    fn draw_path(&mut self, path: &BezPath, props: DrawProps<'a>, mode: &DrawMode) {
        self.clock.check();
        if let DrawMode::Fill(rule) | DrawMode::FillAndStroke(rule, _) = mode {
            self.paint(&Shape::inside(path, props.transform), *rule, &props);
        }
        if let DrawMode::Stroke(line) | DrawMode::FillAndStroke(_, line) = mode {
            let width = line_width(line, props.transform);
            self.paint(
                &Shape::line(path, props.transform, width),
                FillRule::NonZero,
                &props,
            );
        }
    }

    fn push_clip_path(&mut self, clip: &ClipPath) {
        self.clock.check();
        self.push_shape(&Shape::inside(&clip.path, Affine::IDENTITY), clip.fill);
    }

    fn push_clip_rect(&mut self, rect: &Rect) {
        self.clock.check();
        let clip = self.clip().within(Area::around(*rect));
        self.push(clip, false);
    }

    fn pop_clip(&mut self) {
        self.clips.pop();
    }

    fn push_transparency_group(
        &mut self,
        opacity: f32,
        mask: Option<SoftMask<'a>>,
        blend: BlendMode,
        _: bool,
        _: bool,
    ) {
        self.clock.check();
        if let Some(mask) = &mask {
            self.push_mask(mask);
        }
        let way = self.way(blend);
        let mut way = Way {
            strength: way.strength * opacity,
            ..way
        };
        let is_plain = opacity >= 0.999 && blend == BlendMode::Normal;
        let has_layer = !is_plain && self.canvas.layers() < MAX_LAYERS;
        if has_layer {
            self.canvas.push_layer(self.clip().area, way);
            way = PLAIN;
        }
        self.groups.push(Group {
            way,
            has_layer,
            has_clip: mask.is_some(),
        });
    }

    fn pop_transparency_group(&mut self) {
        let Some(group) = self.groups.pop() else {
            return;
        };
        if group.has_layer {
            self.canvas.pop_layer();
        }
        if group.has_clip {
            self.clips.pop();
        }
    }

    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, mode: &DrawMode) {
        for glyph in run.glyphs() {
            self.clock.check();
            let place = props.transform * glyph.transform();
            match &**glyph {
                Glyph::Outline(outline) => {
                    if matches!(mode, DrawMode::Invisible) {
                        continue;
                    }
                    let path = outline.outline();
                    if let DrawMode::Fill(_) | DrawMode::FillAndStroke(..) = mode {
                        self.paint(&Shape::inside(&path, place), FillRule::NonZero, &props);
                    }
                    if let DrawMode::Stroke(line) | DrawMode::FillAndStroke(_, line) = mode {
                        let width = line_width(line, props.transform);
                        self.paint(&Shape::line(&path, place, width), FillRule::NonZero, &props);
                    }
                }
                Glyph::Type3(drawn) => {
                    if matches!(mode, DrawMode::Invisible) {
                        continue;
                    }
                    if let Some(mask) = &props.soft_mask {
                        self.push_mask(mask);
                    }
                    drawn.interpret(self, props.transform, glyph.transform(), &props.paint);
                    if props.soft_mask.is_some() {
                        self.clips.pop();
                    }
                }
            }
        }
    }

    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "held between 1 and the longest side"
    )]
    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        self.clock.check();
        let size = Affine::scale_non_uniform(image.width().into(), image.height().into());
        let place = props.transform * size;
        let [a, b, c, d, _, _] = place.as_coeffs();
        let seen = place.transform_rect_bbox(Rect::new(0.0, 0.0, 1.0, 1.0));
        // One more pixel around it: a thin line is a picture too.
        let area = Area::around(seen.inflate(1.0, 1.0)).and(self.clip().area);
        if area.is_empty() || !place.is_finite() {
            return;
        }
        let side = |x: f64, y: f64| x.hypot(y).ceil().clamp(1.0, MAX_SIDE) as u32;
        let shown = (side(a, b), side(c, d));
        let stream = match &image {
            Image::Raster(raster) => raster.stream(),
            Image::Stencil(stencil) => stencil.stream(),
        };
        let checked = catch_unwind(AssertUnwindSafe(|| {
            pictures::fits(stream, shown, self.clock.until())
        }));
        if !checked.unwrap_or(false) {
            tracing::debug!("PDF: a picture is too large or damaged; left out");
            return;
        }
        self.clock.check();
        if let Some(mask) = &props.soft_mask {
            self.push_mask(mask);
        }
        let way = self.way(props.blend_mode);
        let drawn = catch_unwind(AssertUnwindSafe(|| self.picture(&image, place, shown, way)));
        if let Err(cause) = drawn {
            if cause.is::<OutOfTime>() {
                resume_unwind(cause);
            }
            tracing::debug!("PDF: a damaged picture is left out");
        }
        if props.soft_mask.is_some() {
            self.clips.pop();
        }
    }
}

/// Draws `page`. `None`: it has no size, or there is nothing on it.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "held between 1 and the longest side"
)]
pub fn draw<'a>(page: &Page<'a>, cache: &InterpreterCache<'a>, clock: &Clock) -> Option<Drawing> {
    let (width, height) = page.render_dimensions();
    let (width, height) = (f64::from(width), f64::from(height));
    if !(width > 0.0 && height > 0.0) {
        return None;
    }
    let scale = (f64::from(PIXELS) / (width * height)).sqrt().min(MAX_SCALE);
    let (wide, high) = (
        (width * scale).round().max(1.0),
        (height * scale).round().max(1.0),
    );
    if !(wide <= MAX_SIDE && high <= MAX_SIDE) {
        return None;
    }
    let area = Area::new(wide as i32, high as i32);
    let place = Affine::scale(scale) * page.initial_transform(true).to_kurbo();
    let mut painter = Painter::new(Canvas::new(area, 255), clock, false, MAX_MASKS);
    let whole = catch_unwind(AssertUnwindSafe(|| {
        let mut context = Context::new(
            place,
            area.rect(),
            cache,
            page.xref(),
            InterpreterSettings::default(),
        );
        interpret_page(page, &mut context, &mut painter);
    }));
    if whole.is_err() {
        tracing::debug!("PDF: a page was not drawn to its end");
        while painter.canvas.layers() > 0 {
            painter.canvas.pop_layer();
        }
    }
    let parts = painter.canvas.parts;
    if is_empty(&parts) {
        return None;
    }
    Some(Drawing {
        width: wide as u32,
        height: high as u32,
        parts,
    })
}

/// Whether nothing stands on a page: hardly a pixel is darker or lighter than
/// the paper, by more than the grain of a scan. A model asked to read an empty
/// page makes something up.
fn is_empty(parts: &[u8]) -> bool {
    let mut shades = [0usize; 256];
    for part in parts {
        shades[usize::from(*part)] += 1;
    }
    let mut before = 0;
    let paper = shades
        .iter()
        .position(|count| {
            before += count;
            before * 2 >= parts.len()
        })
        .unwrap_or(255);
    let marks: usize = shades
        .iter()
        .enumerate()
        .filter(|(shade, _)| shade.abs_diff(paper) > 30)
        .map(|(_, count)| count)
        .sum();
    marks < 150
}
