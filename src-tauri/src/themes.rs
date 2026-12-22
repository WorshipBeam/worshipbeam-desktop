//! Themes: how content is laid out and styled on the output. A theme is a list of layers (text, shapes, images,
//! stage items, and groups that arrange text), drawn from the bottom up.
//! Stored as JSON in the events database. Positions are percentages of the screen, so a theme looks the same
//! on any display. Sizes in pixels (corner radius, border) are for a 1080-pixel-high screen and scale with it.

use crate::db::nfc;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

fn hex(c: &str) -> Option<String> {
    let c = c.trim().to_lowercase();
    (c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit())).then_some(c)
}

/// Like `hex`, and also `#rrggbbaa` with an opacity. Only for the colors the color picker offers an opacity for
/// (fills, gradients and line bars); a text color or outline stays opaque.
fn hex_alpha(c: &str) -> Option<String> {
    let c = c.trim().to_lowercase();
    if c.len() == 9 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit()) { Some(c) } else { hex(&c) }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Default for Area {
    fn default() -> Self {
        Area { x: 5.0, y: 4.0, w: 90.0, h: 92.0 }
    }
}


const KINDS: &[&str] = &["group", "lyrics", "translit", "reference", "title", "next", "key", "clock", "timer", "text", "image", "shape", "marquee", "qr"];
/// What may sit inside a group. Text flows inside it; a shape or picture fills the whole group, like a box. Layers
/// are stacked like the screen's: the first in the list is in front, so a box last in the list is behind the text.
const GROUPABLE: &[&str] = &["lyrics", "translit", "reference", "title", "next", "key", "clock", "timer", "text", "shape", "image", "qr"];
const MAX_LAYERS: usize = 60;
const MAX_CHILDREN: usize = 8;

/// One thing in a theme. Which fields matter depends on `kind`; the rest keep their defaults.
/// Positions are percentages of the screen. Inside a group, `x`/`y`/`w`/`h` are ignored: the group places its layers.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Layer {
    /// Unique within the theme.
    pub id: String,
    /// Shown in the layers list; empty means the name of its kind.
    pub name: String,
    /// "group", "lyrics" (song lines, or the Bible verses of every version), "translit" (the Latin lines),
    /// "reference", or a stage item: "title", "next", "key" (the song's key), "clock", "timer"; or "text", "image", "shape".
    pub kind: String,
    pub visible: bool,
    pub locked: bool,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// Of the whole layer, including its box.
    pub opacity: i64,
    /// Degrees, -180 to 180, clockwise. Any layer on the screen can be turned (one inside a group is placed by the group).
    pub rotation: i64,
    // Text style. None follows the theme.
    pub font: Option<String>,
    pub weight: Option<i64>,
    pub color: Option<String>,
    pub align: Option<String>,
    pub valign: Option<String>,
    pub shadow: Option<String>,
    pub line_height: Option<f64>,
    /// How this text appears on a new slide (one of `TRANSITIONS`). None follows the theme's default animation; an item's own
    /// animation replaces both. Only lyrics, transliteration and reference animate.
    pub animation: Option<String>,
    /// Milliseconds this text waits before it appears, so it can come after the other texts.
    pub animation_delay: i64,
    /// How long its animation takes, in milliseconds. None follows the theme's animation speed.
    pub animation_ms: Option<i64>,
    /// "none" (as written), "upper" or "lower". A group's choice covers its texts that keep "none".
    pub text_case: String,
    /// Extra space between letters in em (negative pulls them together). Only scripts written as separate letters (Latin, Cyrillic, Greek and the like) unless `space_all_scripts` is on. A group's value covers its texts that keep 0.
    pub letter_spacing: f64,
    /// Also space out scripts whose letters join or combine (Indic scripts, Arabic, Thai, Khmer and others). Off by default: spacing can pull those letters apart, so it is the user's choice.
    pub space_all_scripts: bool,
    /// An outline around the letters: its color (None draws none) and thickness in pixels on a 1080-pixel screen. A group's covers its texts that have none.
    pub outline_color: Option<String>,
    /// "solid" (the text color) or "gradient": from the text color to `text_color2`.
    pub text_fill: String,
    pub text_color2: String,
    /// Gradient direction in degrees (0 is upward, 90 to the right, 180 downward).
    pub text_angle: i64,
    pub outline_width: f64,
    /// Lyrics and transliteration: a bar behind each line. None draws no bars.
    pub line_bg: Option<String>,
    /// Space inside a bar, and between bars, as a percentage of the screen height.
    pub line_pad: f64,
    pub line_gap: f64,
    /// Corner radius of a bar, in pixels on a 1080-pixel screen.
    pub line_radius: i64,
    /// "full": as wide as the layer. "text": as wide as the line.
    pub line_fit: String,
    /// "solid" (just `line_bg`) or "gradient" (from `line_bg` to `line_bg2`).
    pub line_fill: String,
    pub line_bg2: String,
    /// Bar gradient direction in degrees (0 is upward, 90 to the right, 180 downward).
    pub line_angle: i64,
    /// How the bars behind the lines appear on a new slide (one of `BAR_ANIMATIONS`). None: they come with the text, as one
    /// with their line, by the text's own animation. Set, the bars and the text animate on their own.
    pub bar_animation: Option<String>,
    /// How long the bars' animation takes, in milliseconds. None follows the text's speed.
    pub bar_animation_ms: Option<i64>,
    /// Milliseconds the bars wait before they appear.
    pub bar_animation_delay: i64,
    /// "auto": as large as fits the layer. "fixed": the size below. (Groups and layers outside groups.)
    pub size_mode: String,
    /// Fixed text size, as a percentage of the screen height (8 is about 86 px on a 1080-pixel screen).
    pub size: f64,
    /// With a fixed size, still shrink text that is too long for its box instead of overflowing.
    pub shrink: bool,
    /// Inside a group: text size as a percentage of the group's text size.
    pub scale: i64,
    // The color of a shape (a box is a rectangle layer). Text layers and groups have no fill.
    /// "none", "solid" or "gradient".
    pub fill_mode: String,
    pub fill: String,
    /// The second color of a gradient.
    pub fill2: String,
    /// Gradient direction in degrees (0 is upward, 90 to the right, 180 downward).
    pub angle: i64,
    pub fill_opacity: i64,
    /// Corner radius in pixels, for a 1080-pixel-high screen.
    pub radius: i64,
    pub border_color: Option<String>,
    pub border_width: i64,
    /// "solid" or "dashed".
    pub border_style: String,
    /// "none", "soft" or "strong".
    pub box_shadow: String,
    /// Space inside the box, as a percentage of the screen height.
    pub pad: f64,
    // Content.
    /// A text layer's words, or the label before the next slide. For a QR code: what the code holds (a web address, a payment link, a phone number).
    pub text: String,
    /// A QR code's squares, made from `text` whenever the layer is checked: the size, a colon, then one 1 (dark) or 0 (light) per square, row by row.
    /// Written by the app, so a theme file cannot show a code that differs from its text.
    pub qr: String,
    /// Lyrics: several Bible versions side by side ("row") or one above the other ("column").
    pub layout: String,
    /// Take no space (and show no box) while there is nothing to show.
    pub hide_when_empty: bool,
    /// "rectangle", "ellipse", "triangle", "line" or "arrow".
    pub shape: String,
    pub media_id: Option<i64>,
    /// "cover", "contain" or "stretch".
    pub fit: String,
    /// Clock: "24h" or "12h".
    pub clock_format: String,
    pub show_seconds: bool,
    /// Title: "item" (the current song or passage) or "event".
    pub source: String,
    /// Next slide: "full" (every line) or "first" (only the first line).
    pub next_lines: String,
    // Groups.
    /// "column" (one above the other) or "row" (side by side).
    pub direction: String,
    /// Space between the layers of a group, as a percentage of the screen height.
    pub gap: f64,
    /// In a row group, the share of the width this layer gets relative to the others.
    pub grow: i64,
    // Marquee: text that scrolls across the layer.
    /// "left" or "right": the way the text moves.
    pub marquee_dir: String,
    /// How far the text moves each second, as a percentage of the layer's width.
    pub marquee_speed: i64,
    /// "text" (the layer's own words) or "lyrics" (the current slide's lines).
    pub marquee_from: String,
    pub children: Vec<Layer>,
}

impl Default for Layer {
    fn default() -> Self {
        Layer {
            id: String::new(),
            name: String::new(),
            kind: "shape".into(),
            visible: true,
            locked: false,
            x: 10.0,
            y: 10.0,
            w: 20.0,
            h: 20.0,
            opacity: 100,
            rotation: 0,
            font: None,
            weight: None,
            color: None,
            align: None,
            valign: None,
            shadow: None,
            line_height: None,
            animation: None,
            animation_delay: 0,
            animation_ms: None,
            text_case: "none".into(),
            letter_spacing: 0.0,
            space_all_scripts: false,
            outline_color: None,
            text_fill: "solid".into(),
            text_color2: "#ffe066".into(),
            text_angle: 180,
            outline_width: 2.0,
            line_bg: None,
            line_pad: 1.0,
            line_gap: 0.8,
            line_radius: 0,
            line_fit: "full".into(),
            line_fill: "solid".into(),
            bar_animation: None,
            bar_animation_ms: None,
            bar_animation_delay: 0,
            line_bg2: "#000000".into(),
            line_angle: 90,
            size_mode: "fixed".into(),
            size: 6.0,
            shrink: true,
            scale: 100,
            fill_mode: "none".into(), // a layer has no background unless it asks for one; boxes and shapes say "solid" themselves
            fill: "#1c6dd0".into(),
            fill2: "#0b1d3a".into(),
            angle: 180,
            fill_opacity: 100,
            radius: 0,
            border_color: None,
            border_width: 0,
            border_style: "solid".into(),
            box_shadow: "none".into(),
            pad: 0.0,
            text: String::new(),
            layout: "row".into(),
            hide_when_empty: true,
            shape: "rectangle".into(),
            media_id: None,
            fit: "contain".into(),
            clock_format: "24h".into(),
            show_seconds: false,
            source: "item".into(),
            next_lines: "full".into(),
            direction: "column".into(),
            gap: 1.0,
            grow: 1,
            marquee_dir: "left".into(),
            marquee_speed: 8,
            marquee_from: "text".into(),
            qr: String::new(),
            children: Vec::new(),
        }
    }
}

/// The screen behind everything else. "inherit" uses the event's or item's background; the other modes replace it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Background {
    /// "inherit", "color", "gradient" or "image".
    pub mode: String,
    pub color: String,
    /// The second color of a gradient.
    pub color2: String,
    /// Gradient direction in degrees (0 is upward, 90 to the right, 180 downward).
    pub angle: i64,
    pub media_id: Option<i64>,
    /// "cover", "contain" or "stretch".
    pub fit: String,
    /// How much to darken a picture, 0 to 80.
    pub dim: i64,
}

impl Default for Background {
    fn default() -> Self {
        Background { mode: "inherit".into(), color: "#000000".into(), color2: "#16427a".into(), angle: 180, media_id: None, fit: "cover".into(), dim: 0 }
    }
}

impl Background {
    fn color(c: &str) -> Self {
        Background { mode: "color".into(), color: c.into(), ..Background::default() }
    }

    fn validate(&mut self) -> Result<(), String> {
        one_of(&self.mode, &["inherit", "color", "gradient", "image"], "background")?;
        self.color = hex(&self.color).ok_or("Choose a valid background color.")?;
        self.color2 = hex(&self.color2).ok_or("Choose a valid background color.")?;
        within(self.angle as f64, 0.0, 360.0, "Gradient angle")?;
        one_of(&self.fit, &["cover", "contain", "stretch"], "fit option")?;
        within(self.dim as f64, 0.0, 80.0, "Dimming")
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Theme {
    // The text style every layer starts from.
    /// "sans" (the bundled default) or the name of an installed font.
    pub font: String,
    pub weight: i64,
    pub color: String,
    /// "left", "center", "right" or "justify".
    pub align: String,
    /// "none", "soft" or "strong".
    pub shadow: String,
    /// Space between lines, as a multiple of the text size.
    pub line_height: f64,
    /// Song stanzas longer than this are split into slides of at most this many lines. 0 follows the Lines per slide setting.
    pub max_lines: i64,
    /// How a new slide appears: "none", "fade", "slide" (up), "slidedown", "slideleft", "slideright", "zoom", or one word
    /// ("words", "wordsfade", "wordspop", "wordsslide", "wordsdrop"), letter ("letters") or line ("lines", "linesfade",
    /// "linesslide") after another.
    pub transition: String,
    /// How long the text animation takes, in milliseconds.
    pub transition_ms: i64,
    /// Replaces the event's background when it is not "inherit" (a plain green here is for a lower third keyed over video).
    pub background: Background,
    /// Drawn in this order, the first at the bottom.
    pub layers: Vec<Layer>,
}

impl Default for Theme {
    fn default() -> Self {
        Theme {
            font: "sans".into(),
            weight: 500,
            color: "#ffffff".into(),
            align: "center".into(),
            shadow: "soft".into(),
            line_height: 1.55,
            max_lines: 0,
            transition: "fade".into(),
            transition_ms: 250,
            background: Background::default(),
            layers: vec![text_group(Area { x: 5.0, y: 4.0, w: 90.0, h: 92.0 }, 0.0, None, false, ACCENT)],
        }
    }
}

/// How the bars behind the lines can appear (see `Layer::bar_animation`).
pub const BAR_ANIMATIONS: &[&str] = &["none", "fade", "slide", "slidedown", "slideleft", "slideright", "zoom", "grow", "growcenter", "lines", "linesfade", "linesslide"];

/// How a new slide's text can appear (see `Theme::transition`). Items use the same list.
pub const TRANSITIONS: &[&str] = &["none", "fade", "slide", "slidedown", "slideleft", "slideright", "zoom", "words", "wordsfade", "wordspop", "wordsslide", "wordsdrop", "letters", "lines", "linesfade", "linesslide", "blur", "wordsblur", "lettersblur", "linesblur"];

fn one_of(value: &str, allowed: &[&str], what: &str) -> Result<(), String> {
    if allowed.contains(&value) { Ok(()) } else { Err(format!("Unknown {what}.")) }
}

fn within(v: f64, lo: f64, hi: f64, what: &str) -> Result<(), String> {
    if v.is_finite() && v >= lo && v <= hi { Ok(()) } else { Err(format!("{what} must be between {lo} and {hi}.")) }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn check_area(a: &Area, what: &str) -> Result<(), String> {
    within(a.x, -100.0, 100.0, &format!("{what}: left"))?;
    within(a.y, -100.0, 100.0, &format!("{what}: top"))?;
    within(a.w, 0.5, 100.0, &format!("{what}: width"))?;
    within(a.h, 0.5, 100.0, &format!("{what}: height"))?;
    Ok(())
}

fn optional_hex(c: Option<String>, what: &str) -> Result<Option<String>, String> {
    match c.filter(|c| !c.trim().is_empty()) {
        Some(c) => hex(&c).map(Some).ok_or_else(|| format!("Choose a valid {what} color.")),
        None => Ok(None),
    }
}

fn optional_hex_alpha(c: Option<String>, what: &str) -> Result<Option<String>, String> {
    match c.filter(|c| !c.trim().is_empty()) {
        Some(c) => hex_alpha(&c).map(Some).ok_or_else(|| format!("Choose a valid {what} color.")),
        None => Ok(None),
    }
}

/// "sans" is the bundled default font; anything else is the name of an installed font. The name ends up
/// in a style, so it may not contain anything that could end the value early.
pub fn check_font(f: &str) -> Result<(), String> {
    let ok = !f.trim().is_empty() && f.chars().count() <= 80 && f.chars().all(|c| !c.is_control() && !"\"'\\;{}<>".contains(c));
    if ok { Ok(()) } else { Err("Unknown font.".into()) }
}

fn check_style(font: Option<&str>, weight: Option<i64>, align: Option<&str>, valign: Option<&str>, shadow: Option<&str>) -> Result<(), String> {
    if let Some(f) = font {
        check_font(f)?;
    }
    if let Some(w) = weight {
        if ![400, 500, 700].contains(&w) {
            return Err("Unknown font weight.".into());
        }
    }
    if let Some(a) = align {
        one_of(a, &["left", "center", "right", "justify"], "alignment")?;
    }
    if let Some(v) = valign {
        one_of(v, &["top", "middle", "bottom"], "vertical position")?;
    }
    if let Some(sh) = shadow {
        one_of(sh, &["none", "soft", "strong"], "shadow")?;
    }
    Ok(())
}

impl Layer {
    fn validate(&mut self, in_group: bool) -> Result<(), String> {
        if !valid_id(&self.id) {
            return Err("Invalid layer id.".into());
        }
        one_of(&self.kind, KINDS, "layer type")?;
        if in_group && !GROUPABLE.contains(&self.kind.as_str()) {
            return Err("A group can only hold text, shapes and pictures.".into());
        }
        self.name = nfc(self.name.trim());
        if self.name.chars().count() > 40 {
            return Err("A layer name is limited to 40 characters.".into());
        }
        if !in_group {
            check_area(&Area { x: self.x, y: self.y, w: self.w, h: self.h }, "A layer")?;
        }
        within(self.opacity as f64, 0.0, 100.0, "Opacity")?;
        within(self.rotation as f64, -180.0, 180.0, "Rotation")?;
        check_style(self.font.as_deref(), self.weight, self.align.as_deref(), self.valign.as_deref(), self.shadow.as_deref())?;
        self.color = optional_hex(self.color.take(), "text")?;
        if let Some(l) = self.line_height {
            within(l, 0.5, 4.0, "Line spacing")?;
        }
        if let Some(a) = &self.animation {
            one_of(a, TRANSITIONS, "animation")?;
        }
        within(self.animation_delay as f64, 0.0, 3000.0, "Animation delay")?;
        if let Some(ms) = self.animation_ms {
            within(ms as f64, 0.0, 3000.0, "Animation speed")?;
        }
        one_of(&self.text_case, &["none", "upper", "lower"], "text case")?;
        within(self.letter_spacing, -0.5, 2.0, "Letter spacing")?;
        self.outline_color = optional_hex(self.outline_color.take(), "outline")?;
        one_of(&self.text_fill, &["solid", "gradient"], "text fill")?;
        self.text_color2 = hex(&self.text_color2).ok_or("Choose a valid second text color.")?;
        within(self.text_angle as f64, 0.0, 360.0, "Text gradient angle")?;
        within(self.outline_width, 0.0, 20.0, "Outline thickness")?;
        self.line_bg = optional_hex_alpha(self.line_bg.take(), "line background")?;
        within(self.line_pad, 0.0, 10.0, "Line padding")?;
        within(self.line_gap, 0.0, 10.0, "Line gap")?;
        within(self.line_radius as f64, 0.0, 200.0, "Line corner radius")?;
        one_of(&self.line_fit, &["full", "text"], "line width")?;
        one_of(&self.line_fill, &["solid", "gradient"], "bar fill")?;
        self.line_bg2 = hex_alpha(&self.line_bg2).ok_or("Choose a valid line background color.")?;
        within(self.line_angle as f64, 0.0, 360.0, "Bar gradient angle")?;
        if let Some(a) = &self.bar_animation {
            one_of(a, BAR_ANIMATIONS, "bar animation")?;
        }
        if let Some(ms) = self.bar_animation_ms {
            within(ms as f64, 0.0, 3000.0, "Bar animation speed")?;
        }
        within(self.bar_animation_delay as f64, 0.0, 3000.0, "Bar animation delay")?;
        one_of(&self.size_mode, &["auto", "fixed"], "size option")?;
        within(self.size, 1.0, 40.0, "Text size")?;
        within(self.scale as f64, 20.0, 200.0, "Text size")?;
        one_of(&self.fill_mode, &["none", "solid", "gradient"], "fill")?;
        self.fill = hex_alpha(&self.fill).ok_or("Choose a valid fill color.")?;
        self.fill2 = hex_alpha(&self.fill2).ok_or("Choose a valid fill color.")?;
        within(self.angle as f64, 0.0, 360.0, "Gradient angle")?;
        within(self.fill_opacity as f64, 0.0, 100.0, "Fill opacity")?;
        within(self.radius as f64, 0.0, 200.0, "Corner radius")?;
        self.border_color = optional_hex(self.border_color.take(), "border")?;
        within(self.border_width as f64, 0.0, 20.0, "Border width")?;
        one_of(&self.border_style, &["solid", "dashed"], "border style")?;
        one_of(&self.box_shadow, &["none", "soft", "strong"], "shadow")?;
        within(self.pad, 0.0, 20.0, "Padding")?;
        if self.text.chars().count() > 500 {
            return Err("Layer text is limited to 500 characters.".into());
        }
        self.text = nfc(&self.text);
        self.qr = if self.kind == "qr" { qr_squares(&self.text)? } else { String::new() };
        one_of(&self.layout, &["row", "column"], "layout")?;
        one_of(&self.shape, &["rectangle", "ellipse", "triangle", "line", "arrow"], "shape")?;
        one_of(&self.fit, &["cover", "contain", "stretch"], "fit option")?;
        one_of(&self.clock_format, &["24h", "12h"], "clock format")?;
        one_of(&self.source, &["item", "event"], "title source")?;
        one_of(&self.next_lines, &["full", "first"], "next slide option")?;
        one_of(&self.direction, &["column", "row"], "direction")?;
        within(self.gap, 0.0, 10.0, "Gap")?;
        within(self.grow as f64, 1.0, 10.0, "Width share")?;
        one_of(&self.marquee_dir, &["left", "right", "up", "down"], "scroll direction")?;
        within(self.marquee_speed as f64, 1.0, 60.0, "Scroll speed")?;
        one_of(&self.marquee_from, &["text", "lyrics"], "scroll text source")?;
        if !self.children.is_empty() {
            if self.kind != "group" || in_group {
                return Err("Only a group can hold layers.".into());
            }
            if self.children.len() > MAX_CHILDREN {
                return Err(format!("A group can hold at most {MAX_CHILDREN} layers."));
            }
            for c in &mut self.children {
                c.validate(true)?;
            }
        }
        Ok(())
    }

    fn count(&self) -> usize {
        1 + self.children.iter().map(Layer::count).sum::<usize>()
    }

    fn collect_ids<'a>(&'a self, out: &mut Vec<&'a str>) {
        out.push(&self.id);
        for c in &self.children {
            c.collect_ids(out);
        }
    }
}

impl Theme {
    /// Checks every value and returns the theme with colors normalized.
    pub fn validate(mut self) -> Result<Theme, String> {
        check_style(Some(&self.font), Some(self.weight), Some(&self.align), None, Some(&self.shadow))?;
        self.color = hex(&self.color).ok_or("Choose a valid text color.")?;
        within(self.line_height, 0.5, 4.0, "Line spacing")?;
        within(self.max_lines as f64, 0.0, 12.0, "Lines per slide")?;
        one_of(&self.transition, TRANSITIONS, "transition")?;
        within(self.transition_ms as f64, 0.0, 3000.0, "Transition speed")?;
        self.background.validate()?;
        if self.layers.iter().map(Layer::count).sum::<usize>() > MAX_LAYERS {
            return Err(format!("A theme can have at most {MAX_LAYERS} layers."));
        }
        for l in &mut self.layers {
            l.validate(false)?;
        }
        let mut ids = Vec::new();
        for l in &self.layers {
            l.collect_ids(&mut ids);
        }
        let mut seen = std::collections::HashSet::new();
        if !ids.into_iter().all(|id| seen.insert(id)) {
            return Err("Two layers have the same id.".into());
        }
        Ok(self)
    }

    /// Every picture the theme uses, in drawing order (for export).
    pub fn media_ids(&self) -> Vec<i64> {
        let mut out: Vec<i64> = self.background.media_id.into_iter().collect();
        for l in self.layers.iter().flat_map(|l| std::iter::once(l).chain(l.children.iter())) {
            if let Some(m) = l.media_id.filter(|_| l.kind == "image") {
                if !out.contains(&m) {
                    out.push(m);
                }
            }
        }
        out
    }

    /// Replaces each picture's library number using `map` (a picture with no entry becomes none).
    pub fn remap_media(&mut self, map: impl Fn(i64) -> Option<i64>) {
        fn go(l: &mut Layer, map: &impl Fn(i64) -> Option<i64>) {
            if l.kind == "image" {
                l.media_id = l.media_id.and_then(map);
            }
            for c in &mut l.children {
                go(c, map);
            }
        }
        self.background.media_id = self.background.media_id.and_then(&map);
        for l in &mut self.layers {
            go(l, &map);
        }
    }
}

#[derive(Serialize, Debug)]
pub struct ThemeRow {
    pub id: i64,
    pub name: String,
    pub theme: Theme,
}

// ---------- the starting themes ----------

/// The squares of a QR code for `text` (the designer asks for them while the text is typed), as "size:" and then one digit per square. Empty text gives no code.
pub fn qr_squares(text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    let code = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M).map_err(|_| "That is too long for a QR code. Use a shorter address.".to_string())?;
    let bits: String = code.to_colors().into_iter().map(|c| if c == qrcode::Color::Dark { '1' } else { '0' }).collect();
    Ok(format!("{}:{bits}", code.width()))
}

fn content(id: &str, kind: &str) -> Layer {
    let base = Layer { id: id.into(), kind: kind.into(), fill_mode: "none".into(), size_mode: "auto".into(), ..Layer::default() };
    match kind {
        "translit" => Layer { scale: 62, opacity: 80, ..base },
        "reference" => Layer { scale: 50, opacity: 85, ..base },
        _ => base,
    }
}

fn group(id: &str, name: &str, a: Area, children: Vec<Layer>) -> Layer {
    Layer { id: id.into(), name: name.into(), kind: "group".into(), x: a.x, y: a.y, w: a.w, h: a.h, fill_mode: "none".into(), size_mode: "auto".into(), children, ..Layer::default() }
}

fn backdrop(fill: &str, fill2: Option<&str>, angle: i64, opacity: i64, radius: i64) -> Layer {
    Layer {
        id: "b1".into(),
        name: "Box".into(),
        kind: "shape".into(),
        fill_mode: if fill2.is_some() { "gradient" } else { "solid" }.into(),
        fill: fill.into(),
        fill2: fill2.unwrap_or("#0b1d3a").into(),
        angle,
        fill_opacity: opacity,
        radius,
        box_shadow: "soft".into(),
        ..Layer::default()
    }
}

fn stage_item(id: &str, kind: &str, a: Area, size: f64, weight: i64, align: &str) -> Layer {
    Layer { id: id.into(), kind: kind.into(), x: a.x, y: a.y, w: a.w, h: a.h, size, weight: Some(weight), align: Some(align.into()), fill_mode: "none".into(), ..Layer::default() }
}

const BIBLE_TWO: &str = "Bible, two versions";

// The look of the starting themes: a few bold colors on dark, flat color blocks and gradients, white type.
const ACCENT: &str = "#f5c451";
const INK: &str = "#0b1220";
const NAVY: &str = "#16243d";
const MUTED: &str = "#9aa7bd";
const CORAL: &str = "#f26b5b";
const PURPLE: &str = "#9a4fd0";
const NEON: &str = "#d6ff3d";
const VIOLET: &str = "#7a58a8";

/// A rounded card with a fine edge, to sit behind text.
fn card(fill: &str, fill2: Option<&str>, opacity: i64, radius: i64) -> Layer {
    Layer { border_color: Some("#33425e".into()), border_width: 1, ..backdrop(fill, fill2, 160, opacity, radius) }
}

/// A flat rectangle of one color.
fn block(id: &str, name: &str, a: Area, fill: &str) -> Layer {
    Layer { id: id.into(), name: name.into(), kind: "shape".into(), x: a.x, y: a.y, w: a.w, h: a.h, fill: fill.into(), fill_mode: "solid".into(), ..Layer::default() }
}

/// A rectangle with a gradient, on the screen (not inside a group).
fn gradient_block(id: &str, name: &str, a: Area, (from, to): (&str, &str), angle: i64, radius: i64) -> Layer {
    Layer { fill_mode: "gradient".into(), fill2: to.into(), angle, radius, ..block(id, name, a, from) }
}

fn reference_in(color: &str, scale: i64) -> Layer {
    Layer { color: Some(color.into()), opacity: 100, scale, ..content("t3", "reference") }
}

/// The usual group: lyrics, the transliteration and the reference (first or last), and a card behind them if given.
/// `accent` is the color of the reference.
fn text_group(area: Area, pad: f64, back: Option<Layer>, reference_first: bool, accent: &str) -> Layer {
    let translit = Layer { scale: 60, opacity: 78, ..content("t2", "translit") };
    let mut kids = if reference_first {
        vec![reference_in(accent, 46), content("t1", "lyrics"), translit]
    } else {
        vec![content("t1", "lyrics"), translit, reference_in(accent, 46)]
    };
    kids.extend(back);
    let mut g = group("g1", "Text", area, kids);
    g.pad = pad;
    g.gap = 2.0;
    g
}

/// Each lyrics layer shows one Bible version, the first layer in the list the first version. So the two versions are
/// two lyrics layers side by side in a group, with a thin divider between them, the reference below, all over one card.
fn bible_two_versions() -> Theme {
    let mut back = card(INK, Some(NAVY), 88, 24);
    (back.x, back.y, back.w, back.h) = (4.0, 8.0, 92.0, 84.0);
    let mut verses = group("g1", "Verses", Area { x: 7.0, y: 12.0, w: 86.0, h: 64.0 }, vec![
        Layer { name: "Version 1".into(), ..content("t1", "lyrics") },
        Layer { name: "Version 2".into(), ..content("t2", "lyrics") },
    ]);
    verses.direction = "row".into();
    verses.gap = 6.0;
    let divider = Layer { opacity: 35, ..block("s1", "Divider", Area { x: 49.75, y: 16.0, w: 0.5, h: 56.0 }, "#ffffff") };
    let reference = Layer { text_fill: "gradient".into(), text_color2: "#4cc9f0".into(), text_angle: 90, color: Some(ACCENT.into()), weight: Some(700), ..stage_item("t3", "reference", Area { x: 6.0, y: 79.0, w: 88.0, h: 11.0 }, 4.2, 700, "center") };
    Theme { line_height: 1.55, layers: vec![back, divider, verses, reference], ..Theme::default() }
}

fn presets() -> Vec<(&'static str, Theme)> {
    let lower = |green: bool| Theme {
        align: "left".into(),
        shadow: "none".into(),
        background: if green { Background::color("#00b140") } else { Background::default() },
        layers: vec![
            block("s1", "Color block", Area { x: 4.0, y: 66.0, w: 1.6, h: 28.0 }, CORAL),
            text_group(Area { x: 5.6, y: 66.0, w: 90.4, h: 28.0 }, 2.5, Some(card(INK, None, 94, 0)), true, CORAL),
        ],
        ..Theme::default()
    };
    let songs = {
        let mut g = text_group(Area { x: 5.0, y: 6.0, w: 90.0, h: 88.0 }, 0.0, None, false, "#ffffff");
        g.children[1].color = Some(NEON.into());
        g.children[1].scale = 58;
        g.children[1].opacity = 100;
        g.children[2] = Layer { opacity: 70, scale: 42, ..reference_in("#ffffff", 42) };
        Theme { line_height: 1.6, weight: 700, layers: vec![g], ..Theme::default() }
    };
    let stage = Theme {
        background: Background::color("#0a0e16"),
        shadow: "none".into(),
        layers: vec![
            group("g1", "Lyrics", Area { x: 4.0, y: 14.0, w: 92.0, h: 58.0 }, vec![content("t1", "lyrics"), Layer { color: Some(NEON.into()), opacity: 100, ..content("t2", "translit") }]),
            Layer { text: "Next".into(), valign: Some("top".into()), color: Some(MUTED.into()), ..stage_item("n1", "next", Area { x: 4.0, y: 74.0, w: 92.0, h: 22.0 }, 4.0, 400, "left") },
            Layer { color: Some(MUTED.into()), ..stage_item("l1", "title", Area { x: 28.0, y: 3.0, w: 44.0, h: 8.0 }, 3.5, 500, "center") },
            stage_item("l2", "clock", Area { x: 78.0, y: 3.0, w: 19.0, h: 8.0 }, 5.0, 700, "right"),
            Layer { color: Some(ACCENT.into()), ..stage_item("l3", "timer", Area { x: 3.0, y: 3.0, w: 20.0, h: 8.0 }, 5.0, 700, "left") },
        ],
        ..Theme::default()
    };
    // Themes with a look of their own: they bring their own background.
    let bright_side = Theme {
        align: "left".into(),
        weight: 700,
        shadow: "none".into(),
        background: Background { mode: "gradient".into(), color: CORAL.into(), color2: PURPLE.into(), angle: 120, ..Background::default() },
        layers: vec![text_group(Area { x: 8.0, y: 10.0, w: 84.0, h: 80.0 }, 0.0, None, false, "#ffffff")],
        ..Theme::default()
    };
    let neon = Theme {
        weight: 700,
        color: NEON.into(),
        shadow: "none".into(),
        background: Background::color(VIOLET),
        layers: vec![text_group(Area { x: 6.0, y: 10.0, w: 88.0, h: 80.0 }, 0.0, None, false, "#ffffff")],
        ..Theme::default()
    };
    let line_gradient = {
        let mut g = text_group(Area { x: 9.0, y: 18.0, w: 84.0, h: 64.0 }, 0.0, None, false, MUTED);
        g.children[0] = Layer { text_fill: "gradient".into(), color: Some(ACCENT.into()), text_color2: "#4cc9f0".into(), text_angle: 90, weight: Some(700), ..content("t1", "lyrics") };
        Theme { align: "left".into(), shadow: "none".into(), background: Background::color("#0a0a0c"), layers: vec![block("s1", "Line", Area { x: 6.0, y: 18.0, w: 0.5, h: 64.0 }, "#4cc9f0"), g], ..Theme::default() }
    };
    let color_pop = Theme {
        align: "left".into(),
        weight: 700,
        shadow: "none".into(),
        background: Background::color("#151a33"),
        layers: vec![
            Layer { rotation: 20, ..gradient_block("s1", "Shape", Area { x: 76.0, y: 50.0, w: 16.0, h: 28.4 }, (CORAL, "#ffb347"), 135, 6) },
            text_group(Area { x: 6.0, y: 10.0, w: 62.0, h: 80.0 }, 0.0, None, false, CORAL),
        ],
        ..Theme::default()
    };
    vec![
        ("Default", Theme::default()),
        ("Boxed", Theme { align: "center".into(), layers: vec![text_group(Area { x: 8.0, y: 12.0, w: 84.0, h: 76.0 }, 4.0, Some(gradient_card()), false, "#ffffff")], ..Theme::default() }),
        ("Lower third", lower(false)),
        ("Lower third on green screen", lower(true)),
        ("Side panel", Theme {
            align: "left".into(),
            weight: 700,
            layers: vec![
                gradient_block("s1", "Panel", Area { x: 0.0, y: 0.0, w: 46.0, h: 100.0 }, (CORAL, PURPLE), 160, 0),
                text_group(Area { x: 4.0, y: 8.0, w: 38.0, h: 84.0 }, 0.0, None, false, "#ffffff"),
            ],
            ..Theme::default()
        }),
        (BIBLE_TWO, bible_two_versions()),
        ("Songs with transliteration", songs),
        ("Stage display", stage),
        ("Bright Side", bright_side),
        ("Neon", neon),
        ("Line Gradient", line_gradient),
        ("Color Pop", color_pop),
    ]
}

/// The coral to purple card behind the Boxed theme's text, as a layer of the group.
fn gradient_card() -> Layer {
    Layer { fill2: PURPLE.into(), ..backdrop(CORAL, Some(PURPLE), 135, 94, 30) }
}

/// The version of the starting themes. Raise it to replace them again on every computer (see `events::upgrade_content`).
pub const VERSION: i64 = 1;

/// The themes that were already there before the redesign: one the user deleted is not brought back.
const OLD_NAMES: [&str; 8] = ["Default", "Boxed", "Lower third", "Lower third on green screen", "Side panel", BIBLE_TWO, "Songs with transliteration", "Stage display"];

/// The built-in themes as they were before the redesign, to tell a changed theme from an untouched one.
const BEFORE_REDESIGN: &str = include_str!("themes_before_redesign.json");

/// Saves a copy of every theme of this name that is not the old built-in one: the user changed it, or made their own.
fn keep_changed(conn: &Connection, name: &str, old: &[(String, Theme)]) -> rusqlite::Result<()> {
    let rows: Vec<String> = conn.prepare("SELECT json FROM themes WHERE name=?1")?.query_map([name], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let builtin = old.iter().find(|(n, _)| n == name).map(|(_, theme)| theme);
    for json in rows {
        if serde_json::from_str::<Theme>(&json).ok().as_ref() != builtin {
            conn.execute("INSERT INTO themes (name, json) VALUES (?1, ?2)", params![format!("{name} (before update)"), json])?;
        }
    }
    Ok(())
}

/// The starting themes were redesigned. A computer that has the old ones gets the new ones once (the `upgrades` table
/// says it was done, see `events::upgrade_content`), even when the user had changed the old ones, but a copy of a changed one is kept.
/// Other themes the user made are not touched, and the new themes are added. A new computer already has the new themes and is not asked to replace them.
pub fn replace_starting_themes(conn: &Connection) -> rusqlite::Result<()> {
    let old: Vec<(String, Theme)> = serde_json::from_str(BEFORE_REDESIGN).expect("the old themes are valid");
    for (name, theme) in presets() {
        let json = serde_json::to_string(&theme).expect("themes serialize");
        if OLD_NAMES.contains(&name) {
            keep_changed(conn, name, &old)?;
            conn.execute("UPDATE themes SET json=?1 WHERE name=?2", params![json, name])?;
        } else {
            // A new theme is only added: one the user made with the same name is left as it is.
            conn.execute("INSERT INTO themes (name, json) SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM themes WHERE name=?1)", params![name, json])?;
        }
    }
    Ok(())
}

/// Creates the table and, the first time, the starting themes.
pub fn init(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS themes (id INTEGER PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL);")?;
    let count: i64 = conn.query_row("SELECT count(*) FROM themes", [], |r| r.get(0))?;
    if count == 0 {
        for (name, theme) in presets() {
            let json = serde_json::to_string(&theme).expect("themes serialize");
            conn.execute("INSERT INTO themes (name, json) VALUES (?1, ?2)", params![name, json])?;
        }
    }
    Ok(())
}

fn clean_name(name: &str) -> Result<String, String> {
    let n = nfc(name.trim());
    if n.is_empty() { Err("Give the theme a name.".into()) } else { Ok(n) }
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<ThemeRow>> {
    let mut st = conn.prepare("SELECT id, name, json FROM themes ORDER BY id")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (id, name, json) = row?;
        // A damaged row falls back to the default look instead of breaking the list.
        let theme = serde_json::from_str(&json).ok().and_then(|t: Theme| t.validate().ok()).unwrap_or_default();
        out.push(ThemeRow { id, name, theme });
    }
    Ok(out)
}

pub fn create(conn: &Connection, name: &str, theme: Theme) -> Result<i64, String> {
    let (name, theme) = (clean_name(name)?, theme.validate()?);
    let json = serde_json::to_string(&theme).map_err(|e| e.to_string())?;
    conn.execute("INSERT INTO themes (name, json) VALUES (?1, ?2)", params![name, json]).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

pub fn update(conn: &Connection, id: i64, name: &str, theme: Theme) -> Result<(), String> {
    let (name, theme) = (clean_name(name)?, theme.validate()?);
    let json = serde_json::to_string(&theme).map_err(|e| e.to_string())?;
    let n = conn.execute("UPDATE themes SET name=?1, json=?2 WHERE id=?3", params![name, json, id]).map_err(|e| e.to_string())?;
    if n == 0 { Err("Theme not found".into()) } else { Ok(()) }
}

/// Events and items that used the theme go back to the default. The last theme cannot be deleted.
pub fn delete(conn: &Connection, id: i64) -> Result<(), String> {
    let count: i64 = conn.query_row("SELECT count(*) FROM themes", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if count <= 1 {
        return Err("Keep at least one theme.".into());
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let run = |sql: &str| tx.execute(sql, [id]).map_err(|e| e.to_string());
    run("UPDATE events SET theme_id=NULL WHERE theme_id=?")?;
    run("UPDATE event_items SET theme_id=NULL WHERE theme_id=?")?;
    run("DELETE FROM themes WHERE id=?")?;
    tx.commit().map_err(|e| e.to_string())
}

/// Back to the original themes. Custom themes are deleted, and events and items that used any theme go back
/// to the default one. Nothing else (songs, events, run sheets, media) is touched.
pub fn reset(conn: &Connection) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for sql in ["UPDATE events SET theme_id=NULL", "UPDATE event_items SET theme_id=NULL", "DELETE FROM themes"] {
        tx.execute(sql, []).map_err(|e| e.to_string())?;
    }
    init(&tx).map_err(|e| e.to_string())?; // the table is empty again, so this adds the originals
    tx.commit().map_err(|e| e.to_string())
}

pub fn exists(conn: &Connection, id: i64) -> bool {
    conn.prepare("SELECT 1 FROM themes WHERE id=?").and_then(|mut st| st.exists([id])).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_qr_layer_is_made_from_its_text_and_can_sit_in_a_group() {
        let qr = |text: &str| Layer { text: text.into(), qr: "3:111".into(), ..layer("q", "qr") };
        let mut theme = theme_with(vec![Layer { children: vec![qr("https://example.org")], ..layer("g", "group") }]).validate().unwrap();
        let made = theme.layers[0].children[0].qr.clone();
        assert!(made.starts_with("25:"), "the squares come from the text, not from what the file said: {made}");
        theme.layers[0].children[0].text = "https://example.org/give".into();
        assert_ne!(theme.validate().unwrap().layers[0].children[0].qr, made);
    }

    #[test]
    fn a_qr_layer_gets_its_squares_from_its_text() {
        let q = super::qr_squares("https://example.org/give").unwrap();
        let (size, bits) = q.split_once(':').unwrap();
        let n: usize = size.parse().unwrap();
        assert!(n >= 21 && (n - 21).is_multiple_of(4), "a QR code is 21 squares plus a multiple of 4: {n}");
        assert_eq!(bits.len(), n * n);
        assert!(bits.chars().all(|c| c == '0' || c == '1'));
        // The top left corner holds a finder pattern: a dark 7 x 7 ring.
        assert!(bits[..7].chars().all(|c| c == '1'));
        assert_eq!(super::qr_squares("  ").unwrap(), "");
        assert!(super::qr_squares(&"x".repeat(5000)).is_err());
    }

    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE events (id INTEGER PRIMARY KEY, theme_id INTEGER);
             CREATE TABLE event_items (id INTEGER PRIMARY KEY, theme_id INTEGER);",
        )
        .unwrap();
        init(&c).unwrap();
        c
    }

    const NAMES: [&str; 12] = ["Default", "Boxed", "Lower third", "Lower third on green screen", "Side panel", "Bible, two versions", "Songs with transliteration", "Stage display", "Bright Side", "Neon", "Line Gradient", "Color Pop"];

    fn layer(id: &str, kind: &str) -> Layer {
        Layer { id: id.into(), kind: kind.into(), ..Layer::default() }
    }

    fn theme_with(layers: Vec<Layer>) -> Theme {
        Theme { layers, ..Theme::default() }
    }

    fn err(t: Theme) -> String {
        t.validate().unwrap_err()
    }

    #[test]
    fn starting_themes_are_created_once_and_are_valid() {
        let c = db();
        let names: Vec<String> = list(&c).unwrap().into_iter().map(|t| t.name).collect();
        assert_eq!(names, NAMES);
        init(&c).unwrap(); // opening again adds nothing
        assert_eq!(list(&c).unwrap().len(), NAMES.len());
        for (name, theme) in presets() {
            assert_eq!(theme.clone().validate().unwrap(), theme, "{name}");
        }
        let lower = &list(&c).unwrap()[3];
        assert_eq!((lower.theme.background.mode.as_str(), lower.theme.background.color.as_str()), ("color", "#00b140"));
        let g = lower.theme.layers.last().unwrap();
        // The box is a layer of its own, last in the group's list, so it is behind the text.
        let b = g.children.last().unwrap();
        assert!(g.y > 60.0 && b.kind == "shape" && b.fill_mode == "solid" && g.children[0].kind == "reference");
    }

    #[test]
    fn the_starting_themes_are_replaced_even_when_they_were_changed() {
        let c = db();
        let json = |c: &Connection, name: &str| c.query_row("SELECT json FROM themes WHERE name=?1", params![name], |r| r.get::<_, String>(0)).unwrap();
        let fresh = json(&c, "Boxed");
        // A computer from before: the user changed a theme, made one, deleted one, and has none of the new themes.
        c.execute("UPDATE themes SET json='{}' WHERE name='Boxed'", []).unwrap();
        c.execute("INSERT INTO themes (name, json) VALUES ('Mine', '{}')", []).unwrap();
        c.execute("DELETE FROM themes WHERE name IN ('Neon', 'Stage display')", []).unwrap();
        replace_starting_themes(&c).unwrap();
        assert_eq!(json(&c, "Boxed"), fresh, "the changed theme is replaced");
        assert_eq!(json(&c, "Mine"), "{}", "a theme the user made is left alone");
        let names: Vec<String> = list(&c).unwrap().into_iter().map(|t| t.name).collect();
        assert!(names.contains(&"Neon".to_string()), "a new theme is added");
        // A theme the user made with the name of a new theme is not overwritten.
        c.execute("UPDATE themes SET json='{}' WHERE name='Color Pop'", []).unwrap();
        replace_starting_themes(&c).unwrap();
        assert_eq!(json(&c, "Color Pop"), "{}");
        assert!(!names.contains(&"Stage display".to_string()), "a deleted old theme is not brought back");
    }

    #[test]
    fn the_bible_theme_has_a_lyrics_layer_for_each_version() {
        let t = bible_two_versions().validate().unwrap();
        let lyrics = t.layers.iter().flat_map(|l| l.children.iter()).filter(|l| l.kind == "lyrics").count();
        assert_eq!(lyrics, 2);
    }

    #[test]
    fn older_or_partial_json_still_loads_with_defaults() {
        let t: Theme = serde_json::from_str(r##"{"font":"serif","stacks":[{"id":"s1"}],"elements":[]}"##).unwrap();
        assert_eq!(t.font, "serif");
        // A theme saved before layers existed gets the usual text group.
        assert_eq!(t.layers, Theme::default().layers);
        assert!(t.validate().is_ok());
        let l: Layer = serde_json::from_str(r##"{"id":"a","kind":"text","text":"Hi"}"##).unwrap();
        assert_eq!((l.visible, l.size_mode.as_str(), l.fill_mode.as_str()), (true, "fixed", "none"));
    }

    #[test]
    fn theme_values_are_validated_and_normalized() {
        let ok = Theme { color: "#FFE066".into(), ..Theme::default() }.validate().unwrap();
        assert_eq!(ok.color, "#ffe066");
        assert_eq!(err(Theme { color: "white".into(), ..Theme::default() }), "Choose a valid text color.");
        assert_eq!(err(Theme { align: "diagonal".into(), ..Theme::default() }), "Unknown alignment.");
        assert_eq!(err(Theme { weight: 600, ..Theme::default() }), "Unknown font weight.");
        // A font is "sans" or the name of an installed font.
        assert!(Theme { font: "Chilanka".into(), ..Theme::default() }.validate().is_ok());
        assert!(Theme { font: "മീര Sans-2 (Pro)".into(), ..Theme::default() }.validate().is_ok());
        for bad in ["", "  ", "Evil\";color:red", "a{b}", "x;y", "back\\slash", "<b>", "tab\there"] {
            assert_eq!(err(Theme { font: bad.into(), ..Theme::default() }), "Unknown font.", "{bad:?}");
        }
        assert_eq!(err(Theme { font: "x".repeat(81), ..Theme::default() }), "Unknown font.");
        assert_eq!(Layer { font: Some("Chilanka".into()), ..layer("a", "lyrics") }.font.as_deref(), Some("Chilanka"));
        assert_eq!(err(Theme { line_height: 5.0, ..Theme::default() }), "Line spacing must be between 0.5 and 4.");
        assert_eq!(err(Theme { transition: "spin".into(), ..Theme::default() }), "Unknown transition.");
        // A text layer can have its own animation and delay; none follows the theme.
        let with = |l: Layer| Theme { layers: vec![l], ..Theme::default() };
        assert!(with(Layer { animation: Some("wordsfade".into()), animation_delay: 600, ..layer("a", "translit") }).validate().is_ok());
        for blur in ["blur", "wordsblur", "lettersblur", "linesblur"] {
            assert!(Theme { transition: blur.into(), ..Theme::default() }.validate().is_ok(), "{blur}");
        }
        assert_eq!(err(with(Layer { animation: Some("spin".into()), ..layer("a", "translit") })), "Unknown animation.");
        assert_eq!(err(with(Layer { animation_delay: 5000, ..layer("a", "translit") })), "Animation delay must be between 0 and 3000.");
        assert_eq!((layer("a", "lyrics").animation, layer("a", "lyrics").animation_delay, layer("a", "lyrics").animation_ms), (None, 0, None));
        // The bars behind the lines can have an animation of their own.
        assert!(with(Layer { bar_animation: Some("grow".into()), bar_animation_ms: Some(600), bar_animation_delay: 200, ..layer("a", "lyrics") }).validate().is_ok());
        assert_eq!(err(with(Layer { bar_animation: Some("words".into()), ..layer("a", "lyrics") })), "Unknown bar animation.");
        assert_eq!(err(with(Layer { bar_animation_ms: Some(9000), ..layer("a", "lyrics") })), "Bar animation speed must be between 0 and 3000.");
        assert_eq!(err(with(Layer { bar_animation_delay: -1, ..layer("a", "lyrics") })), "Bar animation delay must be between 0 and 3000.");
        assert_eq!((layer("a", "lyrics").bar_animation, layer("a", "lyrics").bar_animation_ms, layer("a", "lyrics").bar_animation_delay), (None, None, 0));
        assert!(with(Layer { animation_ms: Some(1200), ..layer("a", "lyrics") }).validate().is_ok());
        assert_eq!(err(with(Layer { animation_ms: Some(9000), ..layer("a", "lyrics") })), "Animation speed must be between 0 and 3000.");
        let bg = |b: Background| Theme { background: b, ..Theme::default() };
        assert_eq!(err(bg(Background { color: "green".into(), ..Background::default() })), "Choose a valid background color.");
        assert_eq!(err(bg(Background { mode: "video".into(), ..Background::default() })), "Unknown background.");
        assert_eq!(err(bg(Background { dim: 90, ..Background::default() })), "Dimming must be between 0 and 80.");
        assert_eq!(err(bg(Background { fit: "wide".into(), ..Background::default() })), "Unknown fit option.");
        let ok = bg(Background { mode: "gradient".into(), color: "#FFFFFF".into(), angle: 90, ..Background::default() }).validate().unwrap();
        assert_eq!(ok.background.color, "#ffffff");
        assert_eq!(Theme::default().background.mode, "inherit");
    }

    #[test]
    fn layers_are_validated_and_normalized() {
        let ok = theme_with(vec![
            Layer { fill: "#FF0000".into(), border_color: Some("#FFFFFF".into()), border_width: 3, border_style: "dashed".into(), shape: "arrow".into(), rotation: -45, ..layer("a", "shape") },
            Layer { fill_mode: "gradient".into(), angle: 90, ..layer("b", "shape") },
            Layer { text: "Grace Church".into(), name: "  Title  ".into(), ..layer("c", "text") },
            Layer { media_id: Some(3), ..layer("d", "image") },
        ])
        .validate()
        .unwrap();
        assert_eq!(ok.layers[0].fill, "#ff0000");
        assert_eq!(ok.layers[0].border_color.as_deref(), Some("#ffffff"));
        assert_eq!(ok.layers[2].name, "Title");
        let one = |l: Layer| err(theme_with(vec![l]));
        assert_eq!(one(layer("", "shape")), "Invalid layer id.");
        assert_eq!(one(layer("a b", "shape")), "Invalid layer id.");
        assert_eq!(one(layer("a", "video")), "Unknown layer type.");
        assert!(theme_with(vec![Layer { x: 99.0, w: 30.0, ..layer("a", "shape") }]).validate().is_ok(), "a layer may stick out past the edge");
        assert!(theme_with(vec![Layer { x: -60.0, w: 20.0, ..layer("a", "shape") }]).validate().is_ok(), "a layer may be fully off the screen");
        assert!(theme_with(vec![Layer { fill: "#FF000080".into(), line_bg: Some("#00000000".into()), ..layer("a", "shape") }]).validate().is_ok(), "colors may carry an opacity");
        assert_eq!(one(Layer { color: Some("#ffffff00".into()), ..layer("a", "text") }), "Choose a valid text color.");
        assert_eq!(one(Layer { outline_color: Some("#ffffff80".into()), ..layer("a", "text") }), "Choose a valid outline color.");
        assert!(theme_with(vec![Layer { text_fill: "gradient".into(), text_color2: "#FF8800".into(), ..layer("a", "text") }]).validate().is_ok());
        assert_eq!(one(Layer { text_fill: "rainbow".into(), ..layer("a", "text") }), "Unknown text fill.");
        assert_eq!(one(Layer { text_color2: "orange".into(), ..layer("a", "text") }), "Choose a valid second text color.");
        assert_eq!(one(Layer { marquee_speed: 0, ..layer("a", "marquee") }), "Scroll speed must be between 1 and 60.");
        assert_eq!(one(Layer { y: 120.0, ..layer("a", "shape") }), "A layer: top must be between -100 and 100.");
        // A layer may stick out past an edge.
        assert!(theme_with(vec![Layer { x: 90.0, w: 30.0, y: -10.0, ..layer("a", "shape") }]).validate().is_ok());
        assert_eq!(one(Layer { opacity: 150, ..layer("a", "shape") }), "Opacity must be between 0 and 100.");
        assert_eq!(one(Layer { shape: "star".into(), ..layer("a", "shape") }), "Unknown shape.");
        assert_eq!(one(Layer { fill_mode: "pattern".into(), ..layer("a", "shape") }), "Unknown fill.");
        assert_eq!(one(Layer { fill2: "blue".into(), ..layer("a", "shape") }), "Choose a valid fill color.");
        assert_eq!(one(Layer { angle: 400, ..layer("a", "shape") }), "Gradient angle must be between 0 and 360.");
        assert_eq!(one(Layer { border_style: "dotted".into(), ..layer("a", "shape") }), "Unknown border style.");
        assert_eq!(one(Layer { rotation: 200, ..layer("a", "shape") }), "Rotation must be between -180 and 180.");
        assert_eq!(one(Layer { fit: "wide".into(), ..layer("a", "image") }), "Unknown fit option.");
        assert_eq!(one(Layer { text: "x".repeat(501), ..layer("a", "text") }), "Layer text is limited to 500 characters.");
        assert_eq!(one(Layer { name: "n".repeat(41), ..layer("a", "text") }), "A layer name is limited to 40 characters.");
        assert_eq!(one(Layer { weight: Some(600), ..layer("a", "lyrics") }), "Unknown font weight.");
        assert_eq!(one(Layer { color: Some("red".into()), ..layer("a", "lyrics") }), "Choose a valid text color.");
        assert_eq!(one(Layer { size: 60.0, ..layer("a", "text") }), "Text size must be between 1 and 40.");
        assert_eq!(one(Layer { size_mode: "huge".into(), ..layer("a", "text") }), "Unknown size option.");
        assert_eq!(one(Layer { clock_format: "13h".into(), ..layer("a", "clock") }), "Unknown clock format.");
        assert_eq!(one(Layer { source: "song".into(), ..layer("a", "title") }), "Unknown title source.");
        assert_eq!(err(theme_with(vec![layer("a", "shape"), layer("a", "text")])), "Two layers have the same id.");
    }

    #[test]
    fn groups_hold_text_and_backgrounds_but_do_not_nest() {
        let g = |children: Vec<Layer>| Layer { children, ..layer("g", "group") };
        let ok = theme_with(vec![g(vec![layer("a", "lyrics"), layer("b", "translit"), layer("c", "reference"), layer("d", "text")])]).validate().unwrap();
        assert_eq!(ok.layers[0].children.len(), 4);
        // A shape or picture inside a group is its background.
        assert!(theme_with(vec![g(vec![layer("a", "shape"), layer("b", "image"), layer("c", "lyrics")])]).validate().is_ok());
        assert_eq!(err(theme_with(vec![g(vec![g(vec![layer("a", "lyrics")])])])), "A group can only hold text, shapes and pictures.");
        assert_eq!(err(theme_with(vec![Layer { children: vec![layer("a", "lyrics")], ..layer("t", "text") }])), "Only a group can hold layers.");
        assert_eq!(err(theme_with(vec![g((0..9).map(|i| layer(&format!("c{i}"), "text")).collect())])), "A group can hold at most 8 layers.");
        assert_eq!(err(theme_with(vec![g(vec![layer("g", "lyrics")])])), "Two layers have the same id.");
        let many = (0..61).map(|i| layer(&format!("e{i}"), "shape")).collect();
        assert_eq!(err(theme_with(many)), "A theme can have at most 60 layers.");
        // A theme may have no layers at all.
        assert!(theme_with(vec![]).validate().is_ok());
    }

    #[test]
    fn pictures_can_be_listed_and_renumbered() {
        let mut t = theme_with(vec![
            Layer { media_id: Some(7), ..layer("a", "image") },
            Layer { media_id: Some(9), ..layer("b", "image") },
            Layer { media_id: Some(7), ..layer("c", "image") },
            layer("d", "text"),
        ]);
        assert_eq!(t.media_ids(), vec![7, 9]);
        t.remap_media(|id| (id == 7).then_some(1));
        assert_eq!(t.layers.iter().map(|l| l.media_id).collect::<Vec<_>>(), vec![Some(1), None, Some(1), None]);
        // A picture inside a group counts too.
        let mut g = theme_with(vec![Layer { children: vec![Layer { media_id: Some(5), ..layer("p", "image") }], ..layer("g", "group") }]);
        assert_eq!(g.media_ids(), vec![5]);
        g.remap_media(|_| Some(0));
        assert_eq!(g.layers[0].children[0].media_id, Some(0));
        // So does the background picture.
        let mut bg = Theme { background: Background { mode: "image".into(), media_id: Some(8), ..Background::default() }, ..Theme::default() };
        assert_eq!(bg.media_ids(), vec![8]);
        bg.remap_media(|_| Some(2));
        assert_eq!(bg.background.media_id, Some(2));
    }

    #[test]
    fn layers_survive_saving_and_loading() {
        let c = db();
        let theme = theme_with(vec![Layer { text: "ഗ്രേസ്".into(), ..layer("e1", "text") }, Layer { fill_mode: "gradient".into(), ..layer("e2", "shape") }]);
        let id = create(&c, "With logo", theme.clone()).unwrap();
        let row = list(&c).unwrap().into_iter().find(|t| t.id == id).unwrap();
        assert_eq!(row.theme.layers, theme.layers);
    }

    #[test]
    fn create_update_and_delete() {
        let c = db();
        let id = create(&c, "  Mine ", Theme { font: "serif".into(), ..Theme::default() }).unwrap();
        assert_eq!(list(&c).unwrap().last().unwrap().name, "Mine");
        assert_eq!(create(&c, " ", Theme::default()).unwrap_err(), "Give the theme a name.");
        assert!(create(&c, "Bad", Theme { color: "x".into(), ..Theme::default() }).is_err());
        update(&c, id, "Renamed", Theme { weight: 700, ..Theme::default() }).unwrap();
        let row = list(&c).unwrap().into_iter().find(|t| t.id == id).unwrap();
        assert_eq!((row.name.as_str(), row.theme.weight), ("Renamed", 700));
        assert_eq!(update(&c, 999, "x", Theme::default()).unwrap_err(), "Theme not found");
        // Things that used the theme fall back to the default.
        c.execute("INSERT INTO events VALUES (1, ?)", [id]).unwrap();
        c.execute("INSERT INTO event_items VALUES (1, ?)", [id]).unwrap();
        delete(&c, id).unwrap();
        let used: Option<i64> = c.query_row("SELECT theme_id FROM event_items WHERE id=1", [], |r| r.get(0)).unwrap();
        assert_eq!(used, None);
        assert!(!exists(&c, id));
    }

    #[test]
    fn reset_restores_the_original_themes_and_keeps_everything_else() {
        let c = db();
        let custom = create(&c, "Mine", Theme { font: "serif".into(), ..Theme::default() }).unwrap();
        update(&c, 1, "Changed default", Theme { weight: 700, color: "#ffe066".into(), ..Theme::default() }).unwrap();
        c.execute("INSERT INTO events VALUES (1, ?)", [custom]).unwrap();
        c.execute("INSERT INTO event_items VALUES (1, ?)", [custom]).unwrap();
        c.execute("INSERT INTO event_items VALUES (2, 2)", []).unwrap();
        reset(&c).unwrap();
        let rows = list(&c).unwrap();
        let names: Vec<&str> = rows.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, NAMES);
        assert_eq!(rows[0].theme, Theme::default());
        // The events and items are still there; only their theme choice is cleared.
        let counts: (i64, i64) = (
            c.query_row("SELECT count(*) FROM events", [], |r| r.get(0)).unwrap(),
            c.query_row("SELECT count(*) FROM event_items WHERE theme_id IS NULL", [], |r| r.get(0)).unwrap(),
        );
        assert_eq!(counts, (1, 2));
        reset(&c).unwrap(); // doing it again is harmless
        assert_eq!(list(&c).unwrap().len(), NAMES.len());
    }

    #[test]
    fn the_upgrade_keeps_a_copy_of_a_changed_theme_only() {
        let c = db();
        c.execute("DELETE FROM themes", []).unwrap();
        let old: Vec<(String, Theme)> = serde_json::from_str(BEFORE_REDESIGN).unwrap();
        create(&c, "Default", old[0].1.clone()).unwrap();
        let mine = Theme { weight: 700, ..Theme::default() };
        create(&c, "Boxed", mine.clone()).unwrap();
        replace_starting_themes(&c).unwrap();
        let rows = list(&c).unwrap();
        assert!(!rows.iter().any(|t| t.name == "Default (before update)"));
        assert_eq!(rows.iter().find(|t| t.name == "Boxed (before update)").unwrap().theme, mine);
    }

    #[test]
    fn the_last_theme_cannot_be_deleted() {
        let c = db();
        let ids: Vec<i64> = list(&c).unwrap().into_iter().map(|t| t.id).collect();
        for id in &ids[1..] {
            delete(&c, *id).unwrap();
        }
        assert_eq!(delete(&c, ids[0]).unwrap_err(), "Keep at least one theme.");
        assert_eq!(list(&c).unwrap().len(), 1);
    }

    #[test]
    fn a_damaged_row_falls_back_to_the_default_look() {
        let c = db();
        c.execute("UPDATE themes SET json='not json' WHERE id=2", []).unwrap();
        let rows = list(&c).unwrap();
        assert_eq!(rows[1].theme, Theme::default());
        assert_eq!(rows.len(), NAMES.len());
    }
}

/// The squares of a QR code, for the preview in the designer. The saved layer gets the same squares from `Layer::validate`.
#[tauri::command]
pub async fn qr_squares_for(text: String) -> Result<String, String> {
    if text.chars().count() > 500 {
        return Err("Layer text is limited to 500 characters.".into());
    }
    qr_squares(&nfc(&text))
}
