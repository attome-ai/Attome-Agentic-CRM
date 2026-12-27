//! A grey picture, and how shapes and other pictures are put on it.
//!
//! It is made for reading letters, not for showing a page: colours become
//! grey, a dashed line is drawn whole, and corners are plain. In return the
//! work can be stopped at any moment ([`Clock`]), takes little memory, and
//! nothing a file asks for makes it loop.

use std::cell::Cell;
use std::rc::Rc;
use std::time::Instant;

use hayro_interpret::kurbo::{Affine, BezPath, PathEl, Point, Rect, Vec2};
use hayro_interpret::{BlendMode, FillRule};

/// Lines looked at inside each line of pixels.
const FINE: usize = 4;
/// The most straight edges one shape may have. A shape with more is a drawing
/// of its own and is left out.
const MAX_EDGES: usize = 400_000;

/// What unwinds when the time is up.
pub struct OutOfTime;

/// Stops the work when its time is up, by unwinding: the library that works a
/// page out cannot be stopped in any other way.
#[derive(Debug)]
pub struct Clock {
    until: Instant,
    work: Cell<usize>,
}

impl Clock {
    pub fn new(until: Instant) -> Self {
        Self {
            until,
            work: Cell::new(0),
        }
    }

    pub fn is_late(&self) -> bool {
        Instant::now() >= self.until
    }

    pub fn until(&self) -> Instant {
        self.until
    }

    pub fn check(&self) {
        if self.is_late() {
            std::panic::resume_unwind(Box::new(OutOfTime));
        }
    }

    /// Counts work done, about one unit for one pixel; looks at the clock now
    /// and then.
    fn spend(&self, work: usize) {
        let done = self.work.get() + work;
        if done < 1 << 16 {
            self.work.set(done);
        } else {
            self.work.set(0);
            self.check();
        }
    }
}

/// A box of whole pixels: from `x0`, `y0` up to, not including, `x1`, `y1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

#[allow(
    clippy::cast_possible_truncation,
    reason = "held inside the picture's limits first"
)]
fn whole(v: f64) -> i32 {
    if v.is_nan() {
        0
    } else {
        v.clamp(-1e6, 1e6) as i32
    }
}

impl Area {
    pub fn new(width: i32, height: i32) -> Self {
        Self {
            x0: 0,
            y0: 0,
            x1: width,
            y1: height,
        }
    }

    /// Every pixel `rect` touches.
    pub fn around(rect: Rect) -> Self {
        Self {
            x0: whole((rect.x0 + 1e-3).floor()),
            y0: whole((rect.y0 + 1e-3).floor()),
            x1: whole((rect.x1 - 1e-3).ceil()),
            y1: whole((rect.y1 - 1e-3).ceil()),
        }
    }

    pub fn and(self, other: Self) -> Self {
        let (x0, y0) = (self.x0.max(other.x0), self.y0.max(other.y0));
        Self {
            x0,
            y0,
            x1: self.x1.min(other.x1).max(x0),
            y1: self.y1.min(other.y1).max(y0),
        }
    }

    pub fn is_empty(self) -> bool {
        self.x1 <= self.x0 || self.y1 <= self.y0
    }

    pub fn width(self) -> usize {
        usize::try_from(self.x1 - self.x0).unwrap_or(0)
    }

    pub fn height(self) -> usize {
        usize::try_from(self.y1 - self.y0).unwrap_or(0)
    }

    pub fn rect(self) -> Rect {
        Rect::new(
            self.x0.into(),
            self.y0.into(),
            self.x1.into(),
            self.y1.into(),
        )
    }

    /// Where the pixel `x`, `y` stands when the area is written line by line.
    fn at(self, x: i32, y: i32) -> usize {
        let across = usize::try_from(x - self.x0).unwrap_or(0);
        usize::try_from(y - self.y0).unwrap_or(0) * self.width() + across
    }
}

/// How much of each pixel of an area may be painted, 255 for all of it.
#[derive(Debug)]
pub struct Cover {
    pub area: Area,
    pub parts: Vec<u8>,
}

/// The part of the page that may be painted now.
#[derive(Debug, Clone)]
pub struct Clip {
    pub area: Area,
    pub cover: Option<Rc<Cover>>,
}

fn times(a: u8, b: u8) -> u8 {
    u8::try_from((u32::from(a) * u32::from(b) + 127) / 255).unwrap_or(255)
}

impl Clip {
    pub fn whole(area: Area) -> Self {
        Self { area, cover: None }
    }

    pub fn within(&self, area: Area) -> Self {
        Self {
            area: self.area.and(area),
            cover: self.cover.clone(),
        }
    }

    /// How much of the pixels of line `y` from `x` may be painted. `None`: all.
    fn line(&self, x: i32, y: i32, len: usize) -> Option<&[u8]> {
        let cover = self.cover.as_ref()?;
        let from = cover.area.at(x, y);
        cover.parts.get(from..from + len)
    }

    /// This clip and `shape` together.
    pub fn and_shape(&self, shape: &Shape, rule: FillRule, clock: &Clock) -> Self {
        let area = self.area.and(shape.bounds());
        let mut parts = vec![0; area.width() * area.height()];
        shape.lines(rule, area, clock, |x, y, line| {
            let from = area.at(x, y);
            let may = self.line(x, y, line.len());
            for (i, part) in line.iter().enumerate() {
                parts[from + i] = may.map_or(*part, |m| times(*part, m[i]));
            }
        });
        Self {
            area,
            cover: Some(Rc::new(Cover { area, parts })),
        }
    }

    /// This clip and `other` together.
    pub fn and_cover(&self, other: &Cover, clock: &Clock) -> Self {
        let area = self.area.and(other.area);
        let mut parts = Vec::with_capacity(area.width() * area.height());
        for y in area.y0..area.y1 {
            clock.spend(area.width());
            let from = other.area.at(area.x0, y);
            let line = &other.parts[from..from + area.width()];
            match self.line(area.x0, y, area.width()) {
                Some(may) => parts.extend(line.iter().zip(may).map(|(a, b)| times(*a, *b))),
                None => parts.extend_from_slice(line),
            }
        }
        Self {
            area,
            cover: Some(Rc::new(Cover { area, parts })),
        }
    }
}

/// One straight edge of a shape, from its upper to its lower end.
#[derive(Debug, Clone, Copy)]
struct Edge {
    top: f64,
    bottom: f64,
    /// Where it is at its top, and how far it moves in one line.
    x: f64,
    slope: f64,
    /// 1 when it was drawn downwards, else -1.
    turn: i32,
}

/// A shape made of straight edges.
#[derive(Debug, Default)]
pub struct Shape {
    edges: Vec<Edge>,
    too_long: bool,
    bounds: Option<Rect>,
}

/// Calls `line` with every straight piece of `path`, and once more to close
/// each part of it when `closed`.
fn pieces(path: &BezPath, place: Affine, closed: bool, mut line: impl FnMut(Point, Point)) {
    let (mut start, mut at) = (Point::ZERO, Point::ZERO);
    let mut open = false;
    for element in path.elements() {
        match *element {
            PathEl::MoveTo(p) => {
                if closed && open {
                    line(at, start);
                }
                start = place * p;
                at = start;
                open = false;
            }
            PathEl::LineTo(p) => {
                let p = place * p;
                line(at, p);
                at = p;
                open = true;
            }
            PathEl::QuadTo(a, b) => {
                let (a, b) = (place * a, place * b);
                let bend = (at.to_vec2() - 2.0 * a.to_vec2() + b.to_vec2()).hypot() * 2.0;
                let from = at;
                curve(bend, &mut at, &mut line, |t| {
                    let u = 1.0 - t;
                    (u * u * from.to_vec2() + 2.0 * u * t * a.to_vec2() + t * t * b.to_vec2())
                        .to_point()
                });
                open = true;
            }
            PathEl::CurveTo(a, b, c) => {
                let (a, b, c) = (place * a, place * b, place * c);
                let one = (at.to_vec2() - 2.0 * a.to_vec2() + b.to_vec2()).hypot();
                let two = (a.to_vec2() - 2.0 * b.to_vec2() + c.to_vec2()).hypot();
                let from = at;
                curve(one.max(two) * 6.0, &mut at, &mut line, |t| {
                    let u = 1.0 - t;
                    (u * u * u * from.to_vec2()
                        + 3.0 * u * u * t * a.to_vec2()
                        + 3.0 * u * t * t * b.to_vec2()
                        + t * t * t * c.to_vec2())
                    .to_point()
                });
                open = true;
            }
            PathEl::ClosePath => {
                line(at, start);
                at = start;
                open = false;
            }
        }
    }
    if closed && open {
        line(at, start);
    }
}

/// Draws a curve as straight pieces, close enough for the eye. `bend`: how
/// strongly it turns.
fn curve(
    bend: f64,
    at: &mut Point,
    line: &mut impl FnMut(Point, Point),
    point: impl Fn(f64) -> Point,
) {
    // The gap between a curve and a straight line across 1/n of it is its
    // bend / 8n²; a tenth of a pixel is not seen.
    let steps = whole((bend / 0.8).sqrt().ceil()).clamp(1, 64);
    for i in 1..=steps {
        let next = point(f64::from(i) / f64::from(steps));
        line(*at, next);
        *at = next;
    }
}

impl Shape {
    fn edge(&mut self, a: Point, b: Point) {
        if !(a.is_finite() && b.is_finite()) || self.too_long {
            return;
        }
        let touched = Rect::from_points(a, b);
        self.bounds = Some(self.bounds.map_or(touched, |r| r.union(touched)));
        if a.y == b.y {
            return;
        }
        let (top, bottom, turn) = if a.y < b.y { (a, b, 1) } else { (b, a, -1) };
        self.edges.push(Edge {
            top: top.y,
            bottom: bottom.y,
            x: top.x,
            slope: (bottom.x - top.x) / (bottom.y - top.y),
            turn,
        });
        self.too_long = self.edges.len() > MAX_EDGES;
    }

    /// The inside of `path`.
    pub fn inside(path: &BezPath, place: Affine) -> Self {
        let mut shape = Self::default();
        pieces(path, place, true, |a, b| shape.edge(a, b));
        shape
    }

    fn quad(&mut self, corners: [Point; 4]) {
        for i in 0..4 {
            self.edge(corners[i], corners[(i + 1) % 4]);
        }
    }

    /// The lines of `path`, `width` pixels wide and never thinner than one.
    pub fn line(path: &BezPath, place: Affine, width: f64) -> Self {
        let half = (width / 2.0).clamp(0.5, 1e5);
        // Thick lines reach a little further, which fills their corners.
        let more = if half > 0.75 { half } else { 0.0 };
        let mut shape = Self::default();
        pieces(path, place, false, |a, b| {
            let along = b - a;
            let length = along.hypot();
            let along = if length > 1e-9 {
                along / length
            } else {
                Vec2::new(1.0, 0.0)
            };
            let side = Vec2::new(-along.y, along.x) * half;
            let more = along * (if length > 1e-9 { more } else { half });
            shape.quad([
                a - more + side,
                b + more + side,
                b + more - side,
                a - more - side,
            ]);
        });
        shape
    }

    /// The pixels it can touch.
    pub fn bounds(&self) -> Area {
        match self.bounds {
            Some(rect) if !self.too_long => Area::around(rect),
            _ => Area {
                x0: 0,
                y0: 0,
                x1: 0,
                y1: 0,
            },
        }
    }

    /// Calls `each` with the lines of pixels the shape touches in `area`:
    /// where the line starts, and how much of each of its pixels is covered.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "places are held inside the area, and parts between 0 and 1"
    )]
    pub fn lines(
        &self,
        rule: FillRule,
        area: Area,
        clock: &Clock,
        mut each: impl FnMut(i32, i32, &[u8]),
    ) {
        let area = area.and(self.bounds());
        if area.is_empty() {
            return;
        }
        let (left, right) = (f64::from(area.x0), f64::from(area.x1));
        let mut edges: Vec<Edge> = self
            .edges
            .iter()
            .filter(|e| e.bottom > f64::from(area.y0) && e.top < f64::from(area.y1))
            .copied()
            .collect();
        clock.spend(self.edges.len());
        edges.sort_by(|a, b| a.top.total_cmp(&b.top));
        let mut waiting = edges.into_iter().peekable();
        // The edges the line passes through, each with its place on the line.
        let mut open: Vec<(f64, Edge)> = Vec::new();
        // What changes from one pixel to the next; added up it is the cover.
        let mut change = vec![0f32; area.width() + 2];
        let mut line = vec![0u8; area.width()];
        let part = 1.0 / FINE as f32;
        for y in area.y0..area.y1 {
            if open.is_empty() && waiting.peek().is_none_or(|e| e.top >= f64::from(y + 1)) {
                if waiting.peek().is_none() {
                    break;
                }
                continue;
            }
            let mut touched = false;
            for fine in 0..FINE {
                let at = f64::from(y) + (fine as f64 + 0.5) / FINE as f64;
                while let Some(edge) = waiting.next_if(|e| e.top <= at) {
                    open.push((0.0, edge));
                }
                open.retain(|(_, e)| e.bottom > at);
                for (x, e) in &mut open {
                    *x = (e.x + (at - e.top) * e.slope).clamp(left, right);
                }
                open.sort_by(|a, b| a.0.total_cmp(&b.0));
                clock.spend(open.len() * 4);
                let mut turns = 0;
                let mut from = left;
                for (x, e) in &open {
                    let was = is_inside(turns, rule);
                    turns += e.turn;
                    match (was, is_inside(turns, rule)) {
                        (false, true) => from = *x,
                        (true, false) if *x > from => {
                            touched = true;
                            for (x, sign) in [(from - left, part), (*x - left, -part)] {
                                let pixel = x as usize;
                                let rest = (x - pixel as f64) as f32;
                                change[pixel] += sign * (1.0 - rest);
                                change[pixel + 1] += sign * rest;
                            }
                        }
                        _ => {}
                    }
                }
            }
            if !touched {
                continue;
            }
            clock.spend(area.width());
            let mut sum = 0.0;
            for (out, change) in line.iter_mut().zip(&change) {
                sum += change;
                *out = (sum * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
            }
            change.fill(0.0);
            each(area.x0, y, &line);
        }
    }
}

fn is_inside(turns: i32, rule: FillRule) -> bool {
    match rule {
        FillRule::NonZero => turns != 0,
        FillRule::EvenOdd => turns % 2 != 0,
    }
}

/// A picture to put on the page: grey values, or how much of each pixel shows.
#[derive(Debug, Clone)]
pub struct Tone {
    pub width: usize,
    pub height: usize,
    pub parts: Vec<u8>,
}

/// The grey a colour is seen as.
pub fn grey(red: u8, green: u8, blue: u8) -> u8 {
    let sum = 299 * u32::from(red) + 587 * u32::from(green) + 114 * u32::from(blue);
    u8::try_from((sum + 500) / 1000).unwrap_or(255)
}

impl Tone {
    /// `None` when there is less than the size asks for.
    pub fn of_grey(width: u32, height: u32, mut parts: Vec<u8>) -> Option<Self> {
        let (width, height) = (usize::try_from(width).ok()?, usize::try_from(height).ok()?);
        let size = width
            .checked_mul(height)
            .filter(|s| *s > 0 && *s <= parts.len())?;
        parts.truncate(size);
        Some(Self {
            width,
            height,
            parts,
        })
    }

    /// From red, green and blue, one after the other.
    pub fn of_colours(width: u32, height: u32, mut parts: Vec<u8>) -> Option<Self> {
        let pixels = parts.len() / 3;
        for i in 0..pixels {
            parts[i] = grey(parts[3 * i], parts[3 * i + 1], parts[3 * i + 2]);
        }
        parts.truncate(pixels);
        parts.shrink_to_fit();
        Self::of_grey(width, height, parts)
    }

    /// Makes it smaller: `across` by `down` pixels become one, their average.
    fn reduced(self, across: usize, down: usize, clock: &Clock) -> Self {
        if across <= 1 && down <= 1 {
            return self;
        }
        let (width, height) = (self.width.div_ceil(across), self.height.div_ceil(down));
        let mut parts = Vec::with_capacity(width * height);
        let mut sums = vec![0u64; width];
        for lines in self.parts.chunks(self.width * down) {
            clock.spend(lines.len());
            sums.fill(0);
            for line in lines.chunks(self.width) {
                for (sum, some) in sums.iter_mut().zip(line.chunks(across)) {
                    *sum += some.iter().map(|p| u64::from(*p)).sum::<u64>();
                }
            }
            let high = lines.len().div_ceil(self.width);
            for (i, sum) in sums.iter().enumerate() {
                let wide = across.min(self.width - i * across);
                let count = u64::try_from(wide * high).unwrap_or(u64::MAX);
                parts.push(u8::try_from((sum + count / 2) / count).unwrap_or(255));
            }
        }
        Self {
            width,
            height,
            parts,
        }
    }

    /// The value at a place, both from 0 to 1, between the pixels around it.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        clippy::cast_precision_loss,
        reason = "places are held inside the picture first"
    )]
    fn at(&self, u: f32, v: f32) -> f32 {
        let x = (u * self.width as f32 - 0.5).clamp(0.0, (self.width - 1) as f32);
        let y = (v * self.height as f32 - 0.5).clamp(0.0, (self.height - 1) as f32);
        let (left, top) = (x as usize, y as usize);
        let right = (left + 1).min(self.width - 1);
        let below = (top + 1).min(self.height - 1) * self.width;
        let top = top * self.width;
        let (fx, fy) = (x.fract(), y.fract());
        let read = |i: usize| f32::from(self.parts[i]);
        let upper = read(top + left) * (1.0 - fx) + read(top + right) * fx;
        let lower = read(below + left) * (1.0 - fx) + read(below + right) * fx;
        upper * (1.0 - fy) + lower * fy
    }
}

/// What a shape is filled with.
#[derive(Debug)]
pub enum Ink {
    /// One grey, and how much of it: 0 to 1.
    Flat(u8, f32),
    /// Grey and strength change from place to place: a small picture of both,
    /// and the way from a pixel of the page to a place in it, 0 to 1.
    Shaded {
        tone: Tone,
        strength: Tone,
        to_unit: Affine,
    },
}

#[allow(clippy::cast_possible_truncation, reason = "a pixel needs no more")]
fn unit(place: Affine, x: f64, y: f64) -> (f32, f32) {
    let p = place * Point::new(x, y);
    (p.x as f32, p.y as f32)
}

/// How paint meets what is there: how much of it, and in which way.
#[derive(Debug, Clone, Copy)]
pub struct Way {
    /// 0 to 1.
    pub strength: f32,
    pub blend: BlendMode,
}

/// The page while it is painted: grey, 255 for white.
#[derive(Debug)]
pub struct Canvas {
    pub area: Area,
    pub parts: Vec<u8>,
    layers: Vec<Layer>,
}

/// A group of things that meets the page as one. They are painted straight on
/// the page; this remembers what was there before and how much was painted.
#[derive(Debug)]
struct Layer {
    area: Area,
    before: Vec<u8>,
    shows: Vec<f32>,
    way: Way,
}

/// `paint` over `under` the way `blend` says, both 0 to 255.
fn mixed(blend: BlendMode, under: f32, paint: f32) -> f32 {
    match blend {
        BlendMode::Multiply | BlendMode::ColorBurn => under * paint / 255.0,
        BlendMode::Screen | BlendMode::ColorDodge => under + paint - under * paint / 255.0,
        BlendMode::Darken => under.min(paint),
        BlendMode::Lighten => under.max(paint),
        BlendMode::Difference | BlendMode::Exclusion => (under - paint).abs(),
        BlendMode::Overlay if under < 127.5 => 2.0 * under * paint / 255.0,
        BlendMode::HardLight if paint < 127.5 => 2.0 * under * paint / 255.0,
        BlendMode::Overlay | BlendMode::HardLight => {
            255.0 - 2.0 * (255.0 - under) * (255.0 - paint) / 255.0
        }
        // These keep how light the page is, or nearly.
        BlendMode::Hue | BlendMode::Saturation | BlendMode::Color | BlendMode::SoftLight => under,
        BlendMode::Normal | BlendMode::Luminosity => paint,
    }
}

impl Canvas {
    pub fn new(area: Area, grey: u8) -> Self {
        Self {
            area,
            parts: vec![grey; area.width() * area.height()],
            layers: Vec::new(),
        }
    }

    pub fn layers(&self) -> usize {
        self.layers.len()
    }

    /// What is painted next, inside `area` only, meets the page as one.
    pub fn push_layer(&mut self, area: Area, way: Way) {
        let area = self.area.and(area);
        let mut before = Vec::with_capacity(area.width() * area.height());
        for y in area.y0..area.y1 {
            let from = self.area.at(area.x0, y);
            before.extend_from_slice(&self.parts[from..from + area.width()]);
        }
        let shows = vec![0.0; before.len()];
        self.layers.push(Layer {
            area,
            before,
            shows,
            way,
        });
    }

    pub fn pop_layer(&mut self) {
        let Some(layer) = self.layers.pop() else {
            return;
        };
        let mut at = 0;
        for y in layer.area.y0..layer.area.y1 {
            for x in layer.area.x0..layer.area.x1 {
                let (was, shows) = (f32::from(layer.before[at]), layer.shows[at]);
                at += 1;
                if shows <= 0.0 {
                    continue;
                }
                let part = self.area.at(x, y);
                // The group's own grey, without what shines through it.
                let now = f32::from(self.parts[part]);
                let own = (was + (now - was) / shows).clamp(0.0, 255.0);
                self.parts[part] = layer.before[at - 1];
                self.put(x, y, own, shows * layer.way.strength, layer.way.blend);
            }
        }
    }

    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "held between 0 and 255"
    )]
    fn put(&mut self, x: i32, y: i32, paint: f32, strength: f32, blend: BlendMode) {
        let under = &mut self.parts[self.area.at(x, y)];
        let was = f32::from(*under);
        let now = was + (mixed(blend, was, paint) - was) * strength;
        *under = (now + 0.5).clamp(0.0, 255.0) as u8;
        if let Some(layer) = self.layers.last_mut()
            && x >= layer.area.x0
            && x < layer.area.x1
            && y >= layer.area.y0
            && y < layer.area.y1
        {
            let shows = &mut layer.shows[layer.area.at(x, y)];
            *shows += (1.0 - *shows) * strength;
        }
    }

    /// Fills `shape` with `ink` where `clip` lets it.
    pub fn fill(
        &mut self,
        shape: &Shape,
        rule: FillRule,
        ink: &Ink,
        way: Way,
        clip: &Clip,
        clock: &Clock,
    ) {
        shape.lines(rule, self.area.and(clip.area), clock, |x, y, line| {
            let may = clip.line(x, y, line.len());
            for ((i, x), part) in (x..).enumerate().zip(line) {
                let part = may.map_or(*part, |m| times(*part, m[i]));
                if part == 0 {
                    continue;
                }
                let strength = f32::from(part) / 255.0 * way.strength;
                let (paint, strength) = match ink {
                    Ink::Flat(grey, alpha) => (f32::from(*grey), strength * alpha),
                    Ink::Shaded {
                        tone,
                        strength: own,
                        to_unit,
                    } => {
                        let (u, v) = unit(*to_unit, f64::from(x) + 0.5, f64::from(y) + 0.5);
                        (tone.at(u, v), strength * own.at(u, v) / 255.0)
                    }
                };
                self.put(x, y, paint, strength, way.blend);
            }
        });
    }

    /// Puts a picture on the page. `place` takes the picture, from 0 to 1 both
    /// ways and its first line at 0, to the page. `tone` is `None` when only a
    /// shape is wanted: `strength` in `ink`.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "sizes of pictures and pixels fit"
    )]
    #[allow(clippy::too_many_arguments, reason = "each is one plain thing")]
    pub fn picture(
        &mut self,
        tone: Option<Tone>,
        strength: Option<Tone>,
        ink: &Ink,
        place: Affine,
        way: Way,
        clip: &Clip,
        clock: &Clock,
    ) {
        let place = snapped(place);
        let area = Area::around(place.transform_rect_bbox(Rect::new(0.0, 0.0, 1.0, 1.0)))
            .and(self.area)
            .and(clip.area);
        let back = place.inverse();
        if area.is_empty() || !back.is_finite() {
            return;
        }
        let [a, b, c, d, _, _] = place.as_coeffs();
        let (wide, high) = (a.hypot(b).max(1e-6), c.hypot(d).max(1e-6));
        // First whole pixels are taken together, then what is left, less than
        // two for one, is looked at in four places.
        let mut finest = 1.0f64;
        let mut fit = |tone: Tone| {
            let (across, down) = (tone.width as f64 / wide, tone.height as f64 / high);
            let (by_x, by_y) = (across.floor().max(1.0), down.floor().max(1.0));
            finest = finest.max(across / by_x).max(down / by_y);
            tone.reduced(by_x as usize, by_y as usize, clock)
        };
        let tone = tone.map(&mut fit);
        let strength = strength.map(&mut fit);
        let looks: &[(f64, f64)] = if finest > 1.05 {
            &[(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)]
        } else {
            &[(0.5, 0.5)]
        };
        let share = 1.0 / looks.len() as f32;
        for y in area.y0..area.y1 {
            clock.spend(area.width() * looks.len());
            let may = clip.line(area.x0, y, area.width());
            for (i, x) in (area.x0..area.x1).enumerate() {
                let part = may.map_or(255, |m| m[i]);
                if part == 0 {
                    continue;
                }
                // Grey counts as much as it shows.
                let (mut paint, mut shows) = (0.0f32, 0.0f32);
                for (dx, dy) in looks {
                    let (u, v) = unit(back, f64::from(x) + dx, f64::from(y) + dy);
                    if !(-1e-4..=1.0001).contains(&u) || !(-1e-4..=1.0001).contains(&v) {
                        continue;
                    }
                    let own = strength.as_ref().map_or(1.0, |s| s.at(u, v) / 255.0);
                    shows += own;
                    if let Some(tone) = &tone {
                        paint += own * tone.at(u, v);
                    }
                }
                if shows <= 0.0 {
                    continue;
                }
                paint /= shows;
                shows *= share;
                if tone.is_none() {
                    match ink {
                        Ink::Flat(grey, alpha) => {
                            paint = f32::from(*grey);
                            shows *= alpha;
                        }
                        Ink::Shaded {
                            tone,
                            strength,
                            to_unit,
                        } => {
                            let (u, v) = unit(*to_unit, f64::from(x) + 0.5, f64::from(y) + 0.5);
                            paint = tone.at(u, v);
                            shows *= strength.at(u, v) / 255.0;
                        }
                    }
                }
                let strength = shows * way.strength * f32::from(part) / 255.0;
                self.put(x, y, paint, strength, way.blend);
            }
        }
    }
}

/// A picture that stands upright is moved to whole pixels, so that a page
/// scanned in strips shows no lines between them.
fn snapped(place: Affine) -> Affine {
    let [a, b, c, d, _, _] = place.as_coeffs();
    let size = a.abs().max(b.abs()).max(c.abs()).max(d.abs());
    let flat = |v: f64| v.abs() <= size * 1e-3;
    if !((flat(b) && flat(c)) || (flat(a) && flat(d))) {
        return place;
    }
    let from = place.transform_rect_bbox(Rect::new(0.0, 0.0, 1.0, 1.0));
    let mut to = Area::around(from);
    to.x1 = to.x1.max(to.x0 + 1);
    to.y1 = to.y1.max(to.y0 + 1);
    let to = to.rect();
    if from.width() < 1e-9 || from.height() < 1e-9 {
        return place;
    }
    Affine::translate((to.x0, to.y0))
        * Affine::scale_non_uniform(to.width() / from.width(), to.height() / from.height())
        * Affine::translate((-from.x0, -from.y0))
        * place
}
