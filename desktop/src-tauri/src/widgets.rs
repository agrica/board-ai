//! Widget state: which card widgets are open and where, saved as widgets.json in the app config folder
//! so they come back at the same place on the next start.

use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Size of a new widget, in logical pixels (the drag strip included), by card type: the page draws the card to fill
/// the window, so the window's size is the card's. Chosen from the type alone, never measured from the content, so
/// a page can never drive the window into a resize loop.
pub fn default_size(kind: &str) -> (f64, f64) {
    match kind {
        "kpi" | "progress" | "math" => (320.0, 220.0),
        "gauge" => (340.0, 300.0),
        "alert" | "metadata" | "prompt" | "quiz" => (380.0, 280.0),
        "chart" | "figure" => (560.0, 380.0),
        "timeline" | "kanban" => (600.0, 400.0),
        "table" | "list" | "status" | "log" | "tree" | "markdown" | "code" => (460.0, 420.0),
        _ => (400.0, 300.0),
    }
}

/// How a widget's background looks. Opaque: the ordinary card. Translucent: the system blurs what is behind the
/// window (Windows 11 acrylic) and the card surface lets it show. Transparent: no blur, no surface by default.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Style {
    #[default]
    Opaque,
    Translucent,
    Transparent,
}

impl Style {
    /// The strip's button cycles Opaque → Translucent → Transparent → Opaque.
    pub fn next(self) -> Self {
        match self {
            Self::Opaque => Self::Translucent,
            Self::Translucent => Self::Transparent,
            Self::Transparent => Self::Opaque,
        }
    }

    /// The page's ?bg= value; none for an opaque widget (the page as usual).
    pub fn background(self) -> Option<&'static str> {
        match self {
            Self::Opaque => None,
            Self::Translucent => Some("translucent"),
            Self::Transparent => Some("transparent"),
        }
    }

    /// The card surface's opacity when the user has not chosen one, in percent.
    pub fn default_alpha(self) -> u8 {
        match self {
            Self::Opaque => 100,
            Self::Translucent => 60,
            Self::Transparent => 0,
        }
    }

    fn is_opaque(&self) -> bool {
        *self == Self::Opaque
    }
}

/// Unknown values (a newer version's style, a typo) read as opaque instead of making the whole file unreadable.
impl<'de> Deserialize<'de> for Style {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(
            match Option::<String>::deserialize(deserializer)?.as_deref() {
                Some("translucent") => Self::Translucent,
                Some("transparent") => Self::Transparent,
                _ => Self::Opaque,
            },
        )
    }
}

/// The strip's − and + change the surface opacity by this much.
pub const ALPHA_STEP: i32 = 10;

/// `alpha` moved by `steps` steps, on the 0, 10, 20 … 100 grid and within 0..=100.
pub fn step_alpha(alpha: u8, steps: i32) -> u8 {
    let snapped = (i32::from(alpha.min(100)) + ALPHA_STEP / 2) / ALPHA_STEP * ALPHA_STEP;
    (snapped + steps * ALPHA_STEP).clamp(0, 100) as u8
}

/// One card widget. Position and size are physical pixels, as Windows reports them, so a widget comes
/// back exactly where it was on a mixed-DPI setup.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Widget {
    pub board: String,
    pub card: String,
    #[serde(default)]
    pub open: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    /// Missing in files written before backgrounds existed: opaque.
    #[serde(default, skip_serializing_if = "Style::is_opaque")]
    pub style: Style,
    /// The card surface's opacity in percent; missing means the style's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alpha: Option<u8>,
}

impl Widget {
    fn new(board: &str, card: &str) -> Self {
        Self {
            board: board.to_owned(),
            card: card.to_owned(),
            open: false,
            x: None,
            y: None,
            width: None,
            height: None,
            style: Style::Opaque,
            alpha: None,
        }
    }

    /// The surface opacity actually used: the user's choice, or the style's default.
    pub fn effective_alpha(&self) -> u8 {
        self.alpha.unwrap_or(self.style.default_alpha()).min(100)
    }

    /// What the page is told (?bg= and ?alpha=): nothing for an opaque widget.
    pub fn look(&self) -> Option<(&'static str, u8)> {
        self.style
            .background()
            .map(|bg| (bg, self.effective_alpha()))
    }
}

/// Every widget ever opened, closed ones included (they keep their place for next time).
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Widgets {
    #[serde(default)]
    pub widgets: Vec<Widget>,
}

impl Widgets {
    /// A missing file is an empty state; an unreadable one too (it is set aside as widgets.json.bad).
    pub fn load(path: &Path) -> Self {
        let Ok(text) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        serde_json::from_str(&text).unwrap_or_else(|e| {
            eprintln!(
                "[board-ai-desktop] unreadable {}: {e}; starting with no widgets",
                path.display()
            );
            let _ = std::fs::rename(path, path.with_extension("json.bad"));
            Self::default()
        })
    }

    /// Writes a temporary file then renames it over the old one: a crash never leaves half a file.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(self)? + "\n")?;
        std::fs::rename(&tmp, path)
    }

    pub fn get(&self, board: &str, card: &str) -> Option<&Widget> {
        self.widgets
            .iter()
            .find(|w| w.board == board && w.card == card)
    }

    /// The widget of a card, created closed and unplaced the first time.
    pub fn entry(&mut self, board: &str, card: &str) -> &mut Widget {
        let at = match self
            .widgets
            .iter()
            .position(|w| w.board == board && w.card == card)
        {
            Some(at) => at,
            None => {
                self.widgets.push(Widget::new(board, card));
                self.widgets.len() - 1
            }
        };
        &mut self.widgets[at]
    }

    pub fn is_open(&self, board: &str, card: &str) -> bool {
        self.get(board, card).is_some_and(|w| w.open)
    }

    /// The widgets to reopen at start.
    pub fn open(&self) -> impl Iterator<Item = &Widget> {
        self.widgets.iter().filter(|w| w.open)
    }
}

/// Window label of a card widget. Ids are `[a-z0-9_-]` so ':' separates them without ambiguity, and labels
/// accept it. The prefixes are what capabilities/widget-strip.json matches on.
pub fn label(kind: &str, board: &str, card: &str) -> String {
    format!("{kind}-{board}:{card}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("board-ai-desktop-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn saves_and_reloads_positions() {
        let dir = temp("widgets");
        let path = dir.join("widgets.json");
        assert_eq!(Widgets::load(&path), Widgets::default());

        let mut state = Widgets::default();
        let w = state.entry("main", "cpu");
        w.open = true;
        w.x = Some(-1200);
        w.y = Some(40);
        w.width = Some(400);
        w.height = Some(300);
        state.entry("main", "disk");
        state.save(&path).unwrap();

        let back = Widgets::load(&path);
        assert_eq!(back, state);
        assert!(back.is_open("main", "cpu"));
        assert!(!back.is_open("main", "disk"));
        assert!(!back.is_open("other", "cpu"));
        assert_eq!(
            back.open().map(|w| w.card.as_str()).collect::<Vec<_>>(),
            ["cpu"]
        );
        assert!(!path.with_extension("json.tmp").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn entry_is_created_once() {
        let mut state = Widgets::default();
        state.entry("a", "b").open = true;
        state.entry("a", "b").x = Some(5);
        assert_eq!(state.widgets.len(), 1);
        assert_eq!(state.get("a", "b").unwrap().x, Some(5));
        assert!(state.get("a", "b").unwrap().open);
    }

    #[test]
    fn a_corrupt_file_is_set_aside() {
        let dir = temp("corrupt");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("widgets.json");
        std::fs::write(&path, "{\"widgets\": [").unwrap();
        assert_eq!(Widgets::load(&path), Widgets::default());
        assert!(path.with_extension("json.bad").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn old_files_without_optional_fields_load() {
        let state: Widgets =
            serde_json::from_str(r#"{"widgets":[{"board":"main","card":"cpu"}]}"#).unwrap();
        assert!(!state.is_open("main", "cpu"));
        assert_eq!(state.get("main", "cpu").unwrap().width, None);
    }

    #[test]
    fn default_sizes_follow_the_card_type() {
        let (kw, kh) = default_size("kpi");
        let (cw, ch) = default_size("chart");
        assert!(kw < cw && kh < ch, "a KPI widget is smaller than a chart's");
        assert!(default_size("table").1 > default_size("kpi").1);
        assert_eq!(default_size("something-new"), default_size(""));
        for kind in ["kpi", "gauge", "chart", "table", "timeline", "alert", ""] {
            let (w, h) = default_size(kind);
            assert!(
                (200.0..=800.0).contains(&w) && (150.0..=600.0).contains(&h),
                "{kind}"
            );
        }
    }

    #[test]
    fn styles_cycle_and_persist() {
        assert_eq!(Style::Opaque.next(), Style::Translucent);
        assert_eq!(Style::Translucent.next(), Style::Transparent);
        assert_eq!(Style::Transparent.next(), Style::Opaque);

        let dir = temp("styles");
        let path = dir.join("widgets.json");
        let mut state = Widgets::default();
        let w = state.entry("main", "cpu");
        w.style = Style::Translucent;
        w.alpha = Some(40);
        state.entry("main", "disk").style = Style::Transparent;
        state.entry("main", "plain");
        state.save(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"style\": \"translucent\""));
        assert!(
            !text.contains("opaque"),
            "opaque is the default and is not written"
        );

        let back = Widgets::load(&path);
        assert_eq!(back, state);
        assert_eq!(
            back.get("main", "cpu").unwrap().look(),
            Some(("translucent", 40))
        );
        assert_eq!(
            back.get("main", "disk").unwrap().look(),
            Some(("transparent", 0))
        );
        assert_eq!(back.get("main", "plain").unwrap().look(), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn unknown_or_missing_styles_read_as_opaque() {
        let state: Widgets = serde_json::from_str(
            r#"{"widgets":[{"board":"a","card":"b","style":"holographic"},{"board":"a","card":"c","style":null}]}"#,
        )
        .unwrap();
        assert!(state.widgets.iter().all(|w| w.style == Style::Opaque));
    }

    #[test]
    fn alpha_steps_stay_on_the_grid() {
        assert_eq!(step_alpha(60, 1), 70);
        assert_eq!(step_alpha(60, -1), 50);
        assert_eq!(step_alpha(95, 1), 100);
        assert_eq!(step_alpha(100, 1), 100);
        assert_eq!(step_alpha(0, -1), 0);
        assert_eq!(step_alpha(43, 1), 50);
        assert_eq!(step_alpha(200, -1), 90);
    }

    #[test]
    fn labels_are_unambiguous() {
        assert_eq!(
            label("widget", "my-board", "cpu_load-1"),
            "widget-my-board:cpu_load-1"
        );
        assert_ne!(label("strip", "a-b", "c"), label("strip", "a", "b-c"));
    }
}
