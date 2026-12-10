//! The Tauri shell: tray icon and menu, the main window (the board's home page) and one frameless widget
//! window per card. Every page comes from the board server on 127.0.0.1; this app only reads from it (web
//! manifest, board list, cards) and never writes to a board. When no board answers it can start one (the
//! installed board-ai command, else npx on the release tarball) and stops it on "Quitter".

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::Duration;

use tauri::menu::{
    CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize,
    RunEvent, Url, Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent, Wry,
};

use crate::autostart;
use crate::board::{self, BoardSummary, CardSummary, Probe};
use crate::launch::{self, Via};
use crate::server::Server;
use crate::settings::{self, Settings};
use crate::updater;
use crate::widgets::{self, Rect, Style, Widget, Widgets};

const TRAY_ID: &str = "board-ai";
const MAIN: &str = "main";
/// Height of the drag strip on top of a widget (drag area, background and opacity controls), in logical pixels.
const STRIP_HEIGHT: f64 = 20.0;
/// How to run the board without installing it (README, "Avec npx").
const HELP_URL: &str = "https://github.com/agrica/board-ai#avec-npx";
/// Output of the board server this app starts, in the config folder.
const SERVER_LOG: &str = "board-ai-server.log";
/// First update check after the start, then this often.
const UPDATE_FIRST_CHECK: Duration = Duration::from_secs(30);
const UPDATE_EVERY: Duration = Duration::from_secs(12 * 3600);

/// A board and its cards, as last read from the server.
#[derive(Clone, Debug, PartialEq)]
struct BoardEntry {
    summary: BoardSummary,
    cards: Result<Vec<CardSummary>, String>,
}

/// What the tray shows; the menu is rebuilt only when this changes.
#[derive(Clone, Debug, PartialEq)]
struct Snapshot {
    probe: Probe,
    boards: Result<Vec<BoardEntry>, String>,
}

/// The board server this app started, if it did.
#[derive(Clone, Debug, Default, PartialEq)]
enum Launch {
    /// Nothing started, or what was started has stopped.
    #[default]
    Idle,
    /// Started; the board does not answer yet (npx may be downloading the package).
    Starting(Via),
    /// Started and answering.
    Running(Via),
    /// Started, then exited before the board ever answered: see the log.
    Failed(String),
}

struct Shared {
    port: u16,
    config_dir: PathBuf,
    settings: Mutex<Settings>,
    widgets: Mutex<Widgets>,
    dirty: AtomicBool,
    quitting: AtomicBool,
    snapshot: Mutex<Option<Snapshot>>,
    /// The board server process this app started, while it runs.
    server: Mutex<Option<Server>>,
    launch: Mutex<Launch>,
    /// Start the board as soon as the port is free: set at start, and again when a board this app started
    /// stops after it had answered (a crash); cleared once any board answers.
    auto_pending: AtomicBool,
    /// "Masquer tous les widgets" (not saved: the next start shows them).
    hidden: AtomicBool,
    /// Widgets opened before their card type was known, with the generic size they were given: resized to
    /// their type's size once it is known, unless the user resized them meanwhile.
    generic: Mutex<HashMap<String, PhysicalSize<u32>>>,
    /// A newer version found by the updater.
    update: Mutex<Option<String>>,
    /// Wakes the monitor thread before its next poll (Réessayer, Démarrer le board).
    wake: (Mutex<bool>, Condvar),
}

impl Shared {
    fn widgets_path(&self) -> PathBuf {
        self.config_dir.join("widgets.json")
    }

    fn settings_path(&self) -> PathBuf {
        self.config_dir.join("settings.json")
    }

    fn log_path(&self) -> PathBuf {
        self.config_dir.join(SERVER_LOG)
    }

    fn is_up(&self) -> bool {
        lock(&self.snapshot)
            .as_ref()
            .is_some_and(|s| s.probe == Probe::Board)
    }

    fn is_starting(&self) -> bool {
        matches!(*lock(&self.launch), Launch::Starting(_))
    }

    fn wake(&self) {
        *lock(&self.wake.0) = true;
        self.wake.1.notify_all();
    }

    fn save_widgets(&self) {
        if self.dirty.swap(false, Ordering::SeqCst) {
            let state = lock(&self.widgets).clone();
            if let Err(e) = state.save(&self.widgets_path()) {
                eprintln!("[board-ai-desktop] could not save widgets: {e}");
            }
        }
    }

    /// Changes the settings and writes settings.json.
    fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Settings {
        let mut settings = lock(&self.settings);
        change(&mut settings);
        if let Err(e) = settings.save(&self.settings_path()) {
            eprintln!("[board-ai-desktop] could not save settings: {e}");
        }
        settings.clone()
    }
}

/// A poisoned lock only means another thread panicked mid-update; the data is still the best we have.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Menu text: '&' marks a keyboard accelerator in Windows menus, so a title's own '&' is doubled; very long
/// titles are cut so the menu stays narrow.
fn menu_text(text: &str) -> String {
    const MAX: usize = 60;
    let cut: String = if text.chars().count() > MAX {
        text.chars().take(MAX - 1).chain(['…']).collect()
    } else {
        text.to_owned()
    };
    cut.replace('&', "&&")
}

pub fn run() {
    let mut builder = tauri::Builder::default()
        // First, so a second launch hands over before anything else starts: it shows the running app's window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main(app, None)
        }));
    // Only in builds that embed the updater's public key (release.yml): no key, no updater.
    if let Some(plugin) = updater::plugin() {
        builder = builder.plugin(plugin);
    }
    let app = builder
        // Allowed only to the local strip webviews (capabilities/widget-strip.json, build.rs).
        .invoke_handler(tauri::generate_handler![
            widget_look,
            cycle_widget_style,
            step_widget_alpha
        ])
        .setup(|app| {
            let default_dir = app.path().app_config_dir()?;
            let config_dir = settings::config_dir(
                std::env::var("BOARD_DESKTOP_CONFIG_DIR").ok().as_deref(),
                default_dir,
            );
            let file_settings = Settings::load(&config_dir.join("settings.json"));
            let port =
                settings::resolve_port(std::env::var("BOARD_PORT").ok().as_deref(), &file_settings);
            let shared = Shared {
                port,
                widgets: Mutex::new(Widgets::load(&config_dir.join("widgets.json"))),
                settings: Mutex::new(file_settings),
                config_dir,
                dirty: AtomicBool::new(false),
                quitting: AtomicBool::new(false),
                snapshot: Mutex::new(None),
                server: Mutex::new(None),
                launch: Mutex::new(Launch::Idle),
                auto_pending: AtomicBool::new(true),
                hidden: AtomicBool::new(false),
                generic: Mutex::new(HashMap::new()),
                update: Mutex::new(None),
                wake: (Mutex::new(false), Condvar::new()),
            };
            eprintln!(
                "[board-ai-desktop] board at {} (config: {})",
                board::base_url(port),
                shared.config_dir.display()
            );
            app.manage(shared);
            // An installed copy keeps "Démarrer avec Windows" pointing at itself (moved, reinstalled).
            autostart::sync_registered_path();

            let handle = app.handle().clone();
            TrayIconBuilder::with_id(TRAY_ID)
                .icon(app.default_window_icon().cloned().ok_or("no app icon")?)
                .tooltip("Board AI")
                .menu(&build_menu(&handle)?)
                .show_menu_on_left_click(false)
                .on_menu_event(on_menu)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle(), None);
                    }
                })
                .build(app)?;

            let monitor_handle = handle.clone();
            std::thread::spawn(move || monitor(monitor_handle));
            if updater::pubkey().is_some() {
                let update_handle = handle.clone();
                std::thread::spawn(move || check_updates(update_handle));
            }
            std::thread::spawn(move || saver(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Tauri application");

    app.run(|app, event| match event {
        // A tray app keeps running with no window open; only "Quitter" (or the system) ends it.
        RunEvent::ExitRequested {
            api, code: None, ..
        } if !app.state::<Shared>().quitting.load(Ordering::SeqCst) => {
            api.prevent_exit();
        }
        // Ending without "Quitter" (session end): still stop the board this app started.
        RunEvent::Exit => {
            let shared = app.state::<Shared>();
            shared.save_widgets();
            if let Some(server) = lock(&shared.server).take() {
                server.stop();
            }
        }
        _ => {}
    });
}

/// Polls the board: every 15 s while it answers, every 5 s while it does not (1 s while a board this app started
/// is coming up). Starts the board when the port is free and "Démarrer le board automatiquement" is on.
fn monitor(app: AppHandle) {
    let mut reopened = false;
    let mut was_up = false;
    let mut was_down = false;
    loop {
        let shared = app.state::<Shared>();
        if shared.quitting.load(Ordering::SeqCst) {
            return;
        }
        let probe = board::probe(shared.port);
        let up = probe == Probe::Board;
        track_server(&shared, up);
        // Widgets come back as soon as the board answers, before the card list is read (several seconds on a big
        // board): a widget without a saved size gets its type's size once that list is in (fit_generic_widgets).
        if up && !reopened {
            reopened = true;
            reopen_widgets(&app);
        }
        let snapshot = read_snapshot(shared.port, probe);
        let changed = {
            let mut last = lock(&shared.snapshot);
            let changed = last.as_ref() != Some(&snapshot);
            *last = Some(snapshot);
            changed
        };
        if up {
            fit_generic_widgets(&app);
        }
        if probe == Probe::Free
            && lock(&shared.settings).auto_start_board
            && shared.auto_pending.swap(false, Ordering::SeqCst)
        {
            eprintln!(
                "[board-ai-desktop] no board on port {}: starting one",
                shared.port
            );
            start_board(&app);
        } else if changed {
            refresh_tray(&app);
        }
        // The main window opened while the board was down shows the offline page: bring the board in.
        if up
            && !was_up
            && let Some(main) = app.get_webview_window(MAIN)
            && main
                .url()
                .is_ok_and(|u| !board::is_board_origin(&u, shared.port))
        {
            let _ = main.navigate(board::base_url(shared.port));
        }
        // Back after an outage: pages that failed to load meanwhile show WebView2's error page, still on the
        // board's URL; reload them (a page that stayed loaded reconnects by itself, a reload is harmless).
        if up && was_down {
            reload_board_pages(&app);
        }
        was_up = up;
        was_down = !up;

        let wait = if up {
            Duration::from_secs(15)
        } else if shared.is_starting() {
            Duration::from_secs(1)
        } else {
            Duration::from_secs(5)
        };
        let (flag, cvar) = &shared.wake;
        let mut woken = lock(flag);
        if !*woken {
            woken = cvar
                .wait_timeout(woken, wait)
                .map(|(g, _)| g)
                .unwrap_or_else(|e| e.into_inner().0);
        }
        *woken = false;
    }
}

/// Follows the board server this app started: Starting until the board answers, then Running; Failed if it
/// exits before answering (no retry loop: the menu offers the log and a new try); a crash after it had answered
/// allows one more automatic start.
fn track_server(shared: &Shared, up: bool) {
    let mut server = lock(&shared.server);
    let mut launch = lock(&shared.launch);
    if let Some(process) = server.as_mut()
        && !process.is_running()
    {
        eprintln!(
            "[board-ai-desktop] board server (pid {}) exited",
            process.pid()
        );
        *server = None;
        *launch = match &*launch {
            Launch::Running(_) => {
                shared.auto_pending.store(true, Ordering::SeqCst);
                Launch::Idle
            }
            Launch::Starting(_) => {
                Launch::Failed("le processus s'est arrêté avant de répondre".to_owned())
            }
            other => other.clone(),
        };
    }
    if up {
        shared.auto_pending.store(false, Ordering::SeqCst);
        if let Launch::Starting(via) = *launch {
            *launch = Launch::Running(via);
        }
    }
}

/// Writes widgets.json at most once a second while widgets move.
fn saver(app: AppHandle) {
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let shared = app.state::<Shared>();
        if shared.quitting.load(Ordering::SeqCst) {
            return;
        }
        shared.save_widgets();
    }
}

/// Looks for a newer release now and then; the menu then offers to install it.
fn check_updates(app: AppHandle) {
    std::thread::sleep(UPDATE_FIRST_CHECK);
    loop {
        if app.state::<Shared>().quitting.load(Ordering::SeqCst) {
            return;
        }
        let found = updater::updater(&app)
            .and_then(|u| tauri::async_runtime::block_on(u.check()).map_err(|e| e.to_string()));
        match found {
            Ok(Some(update)) => {
                eprintln!("[board-ai-desktop] update available: {}", update.version);
                *lock(&app.state::<Shared>().update) = Some(update.version.clone());
                refresh_tray(&app);
            }
            Ok(None) => {}
            Err(e) => eprintln!("[board-ai-desktop] update check failed: {e}"),
        }
        std::thread::sleep(UPDATE_EVERY);
    }
}

/// Downloads and runs the new installer (passive: a progress window, no questions), after saving the widgets and
/// stopping the board this app started; the installer closes this app and starts the new version.
fn install_update(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let updater = updater::updater(&app)?;
            let Some(update) =
                tauri::async_runtime::block_on(updater.check()).map_err(|e| e.to_string())?
            else {
                return Ok(());
            };
            let bytes = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
                .map_err(|e| e.to_string())?;
            let shared = app.state::<Shared>();
            shared.quitting.store(true, Ordering::SeqCst);
            shared.dirty.store(true, Ordering::SeqCst);
            shared.save_widgets();
            if let Some(server) = lock(&shared.server).take() {
                server.stop();
            }
            update.install(bytes).map_err(|e| e.to_string())
        })();
        if let Err(e) = result {
            eprintln!("[board-ai-desktop] update failed: {e}");
            app.state::<Shared>()
                .quitting
                .store(false, Ordering::SeqCst);
        }
    });
}

fn reload_board_pages(app: &AppHandle) {
    let port = app.state::<Shared>().port;
    for webview in app.webviews().into_values() {
        let label = webview.label();
        if (label == MAIN || label.starts_with("card-"))
            && webview
                .url()
                .is_ok_and(|u| board::is_board_origin(&u, port))
        {
            let _ = webview.reload();
        }
    }
}

fn read_snapshot(port: u16, probe: Probe) -> Snapshot {
    if probe != Probe::Board {
        return Snapshot {
            probe,
            boards: Ok(Vec::new()),
        };
    }
    let boards = board::list_boards(port).map(|list| {
        list.into_iter()
            .map(|summary| BoardEntry {
                cards: board::list_cards(port, &summary.id),
                summary,
            })
            .collect()
    });
    Snapshot { probe, boards }
}

fn refresh_tray(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_menu(app) {
        Ok(menu) => {
            let _ = tray.set_menu(Some(menu));
        }
        Err(e) => eprintln!("[board-ai-desktop] could not build the tray menu: {e}"),
    }
    let shared = app.state::<Shared>();
    let tooltip = if shared.is_up() {
        format!("Board AI – 127.0.0.1:{}", shared.port)
    } else if shared.is_starting() {
        "Board AI – démarrage du board…".to_owned()
    } else {
        "Board AI ne répond pas".to_owned()
    };
    let _ = tray.set_tooltip(Some(tooltip));
}

/// What a widget's tray menu entry does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WidgetAction {
    Toggle,
    Style(Style),
    Alpha(u8),
    Below,
    ClickThrough,
}

/// Menu id of a widget entry: w:<board>:<card>:<action>. Ids are [a-z0-9_-], so ':' is unambiguous.
fn widget_menu_id(board_id: &str, card: &str, action: WidgetAction) -> String {
    let action = match action {
        WidgetAction::Toggle => "open".to_owned(),
        WidgetAction::Style(style) => format!("style:{}", style.background().unwrap_or("opaque")),
        WidgetAction::Alpha(alpha) => format!("alpha:{alpha}"),
        WidgetAction::Below => "below".to_owned(),
        WidgetAction::ClickThrough => "through".to_owned(),
    };
    format!("w:{board_id}:{card}:{action}")
}

fn parse_widget_menu_id(id: &str) -> Option<(String, String, WidgetAction)> {
    let mut parts = id.strip_prefix("w:")?.split(':');
    let (board_id, card) = (parts.next()?, parts.next()?);
    if !board::is_valid_id(board_id) || !board::is_valid_id(card) {
        return None;
    }
    let action = match (parts.next()?, parts.next()) {
        ("open", None) => WidgetAction::Toggle,
        ("below", None) => WidgetAction::Below,
        ("through", None) => WidgetAction::ClickThrough,
        ("style", Some("opaque")) => WidgetAction::Style(Style::Opaque),
        ("style", Some("translucent")) => WidgetAction::Style(Style::Translucent),
        ("style", Some("transparent")) => WidgetAction::Style(Style::Transparent),
        ("alpha", Some(n)) => WidgetAction::Alpha(n.parse::<u8>().ok().filter(|a| *a <= 100)?),
        _ => return None,
    };
    parts
        .next()
        .is_none()
        .then(|| (board_id.to_owned(), card.to_owned(), action))
}

fn item(app: &AppHandle, id: &str, text: &str, enabled: bool) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, text, enabled, None::<&str>)
}

fn info(app: &AppHandle, text: impl AsRef<str>) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::new(app, text, false, None::<&str>)
}

fn check(
    app: &AppHandle,
    id: impl AsRef<str>,
    text: impl AsRef<str>,
    enabled: bool,
    checked: bool,
) -> tauri::Result<CheckMenuItem<Wry>> {
    CheckMenuItem::with_id(app, id.as_ref(), text, enabled, checked, None::<&str>)
}

/// One card's submenu: show or close its widget, its background, opacity, layer and click-through.
fn widget_menu(
    app: &AppHandle,
    board_id: &str,
    card: &CardSummary,
    widget: Option<&Widget>,
    open: bool,
    global_below: bool,
) -> tauri::Result<Submenu<Wry>> {
    let title = menu_text(&card.title);
    let menu = Submenu::new(app, if open { format!("✓ {title}") } else { title }, true)?;
    let id = |action| widget_menu_id(board_id, &card.id, action);
    let style = widget.map_or(Style::Opaque, |w| w.style);
    menu.append(&check(
        app,
        id(WidgetAction::Toggle),
        "Afficher le widget",
        true,
        open,
    )?)?;

    let backgrounds = Submenu::new(app, "Fond", true)?;
    for (choice, text) in [
        (Style::Opaque, "Opaque"),
        (Style::Translucent, "Translucide"),
        (Style::Transparent, "Transparent"),
    ] {
        backgrounds.append(&check(
            app,
            id(WidgetAction::Style(choice)),
            text,
            true,
            style == choice,
        )?)?;
    }
    menu.append(&backgrounds)?;

    let alpha = widget.map_or(style.default_alpha(), Widget::effective_alpha);
    let opacity = Submenu::new(
        app,
        if style == Style::Opaque {
            "Opacité (fond opaque)".to_owned()
        } else {
            format!("Opacité : {alpha} %")
        },
        style != Style::Opaque,
    )?;
    for preset in widgets::alpha_presets() {
        opacity.append(&check(
            app,
            id(WidgetAction::Alpha(preset)),
            format!("{preset} %"),
            true,
            alpha == preset,
        )?)?;
    }
    menu.append(&opacity)?;

    menu.append(&PredefinedMenuItem::separator(app)?)?;
    let below = widget.map_or(global_below, |w| w.is_below(global_below));
    menu.append(&check(
        app,
        id(WidgetAction::Below),
        "Rester sous les fenêtres",
        true,
        below,
    )?)?;
    let through = widget.is_some_and(Widget::ignores_cursor);
    menu.append(&check(
        app,
        id(WidgetAction::ClickThrough),
        if style == Style::Transparent {
            "Clics traversants"
        } else {
            "Clics traversants (fond transparent seulement)"
        },
        style == Style::Transparent,
        through,
    )?)?;
    Ok(menu)
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let shared = app.state::<Shared>();
    let snapshot = lock(&shared.snapshot).clone();
    let settings = lock(&shared.settings).clone();
    let launch = lock(&shared.launch).clone();
    let port = shared.port;
    let mut items: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();

    match snapshot {
        None => items.push(Box::new(info(app, "Recherche du board…")?)),
        Some(Snapshot {
            probe: Probe::Board,
            boards,
        }) => {
            items.push(Box::new(item(app, "open", "Ouvrir le board", true)?));
            match boards {
                Ok(boards) => {
                    let boards_menu = Submenu::new(app, "Tableaux", !boards.is_empty())?;
                    let widgets_menu = Submenu::new(app, "Widgets", !boards.is_empty())?;
                    let state = lock(&shared.widgets).clone();
                    for entry in &boards {
                        let id = &entry.summary.id;
                        let title = menu_text(&entry.summary.title);
                        boards_menu.append(&item(app, &format!("board:{id}"), &title, true)?)?;
                        let cards_menu = Submenu::new(app, &title, true)?;
                        match &entry.cards {
                            Ok(cards) if cards.is_empty() => {
                                cards_menu.append(&info(app, "Aucune carte")?)?;
                            }
                            Ok(cards) => {
                                for card in cards {
                                    let open = app
                                        .get_window(&widgets::label("widget", id, &card.id))
                                        .is_some()
                                        || state.is_open(id, &card.id);
                                    cards_menu.append(&widget_menu(
                                        app,
                                        id,
                                        card,
                                        state.get(id, &card.id),
                                        open,
                                        settings.below_windows,
                                    )?)?;
                                }
                            }
                            Err(_) => cards_menu.append(&info(app, "Cartes indisponibles")?)?,
                        }
                        widgets_menu.append(&cards_menu)?;
                    }
                    items.push(Box::new(boards_menu));
                    items.push(Box::new(widgets_menu));
                }
                Err(_) => items.push(Box::new(info(app, "Liste des tableaux indisponible")?)),
            }
            if let Launch::Running(via) = launch {
                items.push(Box::new(info(
                    app,
                    format!("Board démarré par l'application ({})", via.label()),
                )?));
                items.push(Box::new(item(app, "log", "Journal du board…", true)?));
            }
        }
        Some(Snapshot { probe, .. }) => {
            let status = if probe == Probe::Free {
                "Board AI ne répond pas".to_owned()
            } else {
                format!("Le port {port} répond, mais ce n'est pas Board AI")
            };
            items.push(Box::new(info(app, status)?));
            let command = (probe == Probe::Free)
                .then(|| launch::find_board_command(port))
                .flatten();
            match (&launch, &command) {
                (Launch::Starting(via), _) => {
                    items.push(Box::new(info(
                        app,
                        format!("Démarrage du board ({})…", via.label()),
                    )?));
                    items.push(Box::new(item(app, "log", "Journal du board…", true)?));
                }
                (failed, Some(command)) => {
                    if let Launch::Failed(why) = failed {
                        items.push(Box::new(info(
                            app,
                            format!("Le board n'a pas démarré : {why}"),
                        )?));
                        items.push(Box::new(item(app, "log", "Journal du board…", true)?));
                    }
                    items.push(Box::new(item(
                        app,
                        "start",
                        &format!("Démarrer le board ({})", command.via.label()),
                        true,
                    )?));
                }
                (_, None) if probe == Probe::Free => {
                    items.push(Box::new(item(
                        app,
                        "help",
                        "Comment démarrer le board (npx)…",
                        true,
                    )?));
                }
                _ => {}
            }
            items.push(Box::new(item(app, "retry", "Réessayer", true)?));
            items.push(Box::new(item(app, "open", "Ouvrir la fenêtre", true)?));
        }
    }

    // Every widget at once: the way back from click-through, hiding them for a screen share, locking them.
    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    let (any_open, any_through) = {
        let state = lock(&shared.widgets);
        (
            state.open().next().is_some(),
            state.open().any(Widget::ignores_cursor),
        )
    };
    let hidden = shared.hidden.load(Ordering::SeqCst);
    items.push(Box::new(item(
        app,
        "show-all",
        "Afficher tous les widgets",
        any_open && hidden,
    )?));
    items.push(Box::new(item(
        app,
        "hide-all",
        "Masquer tous les widgets",
        any_open && !hidden,
    )?));
    items.push(Box::new(check(
        app,
        "lock",
        "Verrouiller les widgets",
        true,
        settings.locked,
    )?));
    items.push(Box::new(check(
        app,
        "below-all",
        "Widgets sous les fenêtres",
        true,
        settings.below_windows,
    )?));
    if any_through {
        items.push(Box::new(item(
            app,
            "through-off",
            "Rétablir les clics sur les widgets",
            true,
        )?));
    }

    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    items.push(Box::new(check(
        app,
        "autoboard",
        "Démarrer le board automatiquement",
        true,
        settings.auto_start_board,
    )?));
    let autostart = autostart::is_enabled();
    match autostart::unavailable_reason() {
        // From a development build the option can only be turned off (an entry left by an installed copy).
        Some(reason) => {
            items.push(Box::new(check(
                app,
                "autostart",
                "Démarrer avec Windows",
                autostart,
                autostart,
            )?));
            items.push(Box::new(info(app, format!("    indisponible : {reason}"))?));
        }
        None => items.push(Box::new(check(
            app,
            "autostart",
            "Démarrer avec Windows",
            true,
            autostart,
        )?)),
    }
    if let Some(version) = lock(&shared.update).clone() {
        items.push(Box::new(item(
            app,
            "update",
            &format!("Installer la mise à jour {version}"),
            true,
        )?));
    }
    items.push(Box::new(info(
        app,
        format!("Board AI {}", app.package_info().version),
    )?));
    items.push(Box::new(item(app, "quit", "Quitter", true)?));

    let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|i| i.as_ref()).collect();
    Menu::with_items(app, &refs)
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    let shared = app.state::<Shared>();
    match id {
        "open" => show_main(app, None),
        "quit" => quit(app),
        "retry" => shared.wake(),
        "help" => open_in_browser(&Url::parse(HELP_URL).expect("static URL")),
        "start" => {
            *lock(&shared.launch) = Launch::Idle;
            start_board(app);
        }
        "log" => {
            if let Err(e) = open::that_detached(shared.log_path()) {
                eprintln!("[board-ai-desktop] could not open the log: {e}");
            }
        }
        "autoboard" => {
            shared.change_settings(|s| s.auto_start_board = !s.auto_start_board);
            refresh_tray(app);
        }
        "autostart" => {
            if let Err(e) = autostart::set_enabled(!autostart::is_enabled()) {
                eprintln!("[board-ai-desktop] autostart: {e}");
            }
            refresh_tray(app);
        }
        "show-all" | "hide-all" => set_widgets_hidden(app, id == "hide-all"),
        "lock" => {
            shared.change_settings(|s| s.locked = !s.locked);
            apply_to_all_widgets(app);
        }
        "below-all" => {
            // The global choice applies to every widget: per-widget choices are dropped.
            shared.change_settings(|s| s.below_windows = !s.below_windows);
            for widget in &mut lock(&shared.widgets).widgets {
                widget.below = None;
            }
            shared.dirty.store(true, Ordering::SeqCst);
            apply_to_all_widgets(app);
        }
        "through-off" => {
            for widget in &mut lock(&shared.widgets).widgets {
                widget.click_through = false;
            }
            shared.dirty.store(true, Ordering::SeqCst);
            apply_to_all_widgets(app);
        }
        "update" => install_update(app),
        _ => {
            if let Some(board_id) = id.strip_prefix("board:") {
                show_main(app, board::board_url(shared.port, board_id));
            } else if let Some((board_id, card, action)) = parse_widget_menu_id(id) {
                widget_action(app, &board_id, &card, action);
            }
        }
    }
}

fn widget_action(app: &AppHandle, board_id: &str, card: &str, action: WidgetAction) {
    if action == WidgetAction::Toggle {
        return toggle_widget(app, board_id, card);
    }
    let global_below = lock(&app.state::<Shared>().settings).below_windows;
    change_widget(app, board_id, card, |widget| match action {
        WidgetAction::Style(style) => widget.set_style(style),
        WidgetAction::Alpha(alpha) => {
            if widget.style != Style::Opaque {
                widget.alpha = Some(alpha);
            }
        }
        WidgetAction::Below => widget.below = Some(!widget.is_below(global_below)),
        WidgetAction::ClickThrough => {
            widget.click_through = widget.style == Style::Transparent && !widget.click_through;
        }
        WidgetAction::Toggle => {}
    });
    refresh_tray(app);
}

fn quit(app: &AppHandle) {
    let shared = app.state::<Shared>();
    shared.quitting.store(true, Ordering::SeqCst);
    shared.wake();
    shared.save_widgets();
    let server = lock(&shared.server).take();
    // A clean stop of the board takes a few seconds: nothing stays on screen meanwhile.
    for window in app.windows().into_values() {
        let _ = window.hide();
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_visible(false);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(server) = server {
            server.stop();
        }
        app.exit(0);
    });
}

/// Starts the board on this app's port (the installed board-ai, else npx on the release tarball), hidden, its
/// output in board-ai-server.log. Only a board this app started is stopped on "Quitter".
fn start_board(app: &AppHandle) {
    let shared = app.state::<Shared>();
    let Some(command) = launch::find_board_command(shared.port) else {
        eprintln!("[board-ai-desktop] neither board-ai nor npx on PATH: cannot start the board");
        refresh_tray(app);
        return;
    };
    {
        let mut server = lock(&shared.server);
        let mut launch = lock(&shared.launch);
        if server.as_mut().is_some_and(Server::is_running) {
            return;
        }
        match Server::start(&command, &shared.log_path()) {
            Ok(process) => {
                eprintln!(
                    "[board-ai-desktop] started {} {} (pid {})",
                    command.program.display(),
                    command.args.join(" "),
                    process.pid()
                );
                *server = Some(process);
                *launch = Launch::Starting(command.via);
            }
            Err(e) => {
                eprintln!(
                    "[board-ai-desktop] could not run {}: {e}",
                    command.program.display()
                );
                *launch = Launch::Failed(e.to_string());
            }
        }
    }
    refresh_tray(app);
    shared.wake();
}

fn open_in_browser(url: &Url) {
    if board::is_web_link(url)
        && let Err(e) = open::that_detached(url.as_str())
    {
        eprintln!("[board-ai-desktop] could not open {url}: {e}");
    }
}

/// Navigation policy of every webview showing the board: it stays on the board's origin (plus the app's own
/// pages when `local` is set); a web link elsewhere opens in the default browser instead.
fn navigation_guard(port: u16, local: bool) -> impl Fn(&Url) -> bool + Send + 'static {
    move |url| {
        if board::is_board_origin(url, port) || (local && board::is_app_asset(url)) {
            return true;
        }
        open_in_browser(url);
        false
    }
}

/// target=_blank and window.open: never a new webview. A board link goes to the main window, a web link to the
/// default browser, anything else nowhere.
fn new_window_guard(
    app: &AppHandle,
    port: u16,
) -> impl Fn(Url, tauri::webview::NewWindowFeatures) -> NewWindowResponse<Wry> + Send + 'static {
    let app = app.clone();
    move |url, _features| {
        if board::is_board_origin(&url, port) {
            let app = app.clone();
            // Not from inside the webview's own callback: showing a window may need the main thread.
            std::thread::spawn(move || show_main(&app, Some(url)));
        } else {
            open_in_browser(&url);
        }
        NewWindowResponse::Deny
    }
}

/// Shows the main window (created on first use), on `target` or else on the page it already shows.
fn show_main(app: &AppHandle, target: Option<Url>) {
    let shared = app.state::<Shared>();
    let port = shared.port;
    let up = shared.is_up();
    if let Some(main) = app.get_webview_window(MAIN) {
        if up {
            let on_board = main.url().is_ok_and(|u| board::is_board_origin(&u, port));
            if let Some(url) = target.or_else(|| (!on_board).then(|| board::base_url(port))) {
                let _ = main.navigate(url);
            }
        }
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
        return;
    }
    let url = if up {
        WebviewUrl::External(target.unwrap_or_else(|| board::base_url(port)))
    } else {
        WebviewUrl::App("offline.html".into())
    };
    let built = WebviewWindowBuilder::new(app, MAIN, url)
        .title("Board AI")
        .inner_size(1280.0, 860.0)
        .min_inner_size(480.0, 360.0)
        .on_navigation(navigation_guard(port, true))
        .on_new_window(new_window_guard(app, port))
        .build();
    match built {
        Ok(main) => {
            let window = main.clone();
            // Closing hides: the page keeps its live connection and comes back instantly from the tray.
            main.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            });
            let _ = main.set_focus();
        }
        Err(e) => eprintln!("[board-ai-desktop] could not open the main window: {e}"),
    }
}

/// The card as last read from the server, if it was.
fn card_summary(app: &AppHandle, board_id: &str, card: &str) -> Option<CardSummary> {
    let shared = app.state::<Shared>();
    let snapshot = lock(&shared.snapshot);
    snapshot
        .as_ref()
        .and_then(|s| s.boards.as_ref().ok())
        .and_then(|boards| boards.iter().find(|b| b.summary.id == board_id))
        .and_then(|b| b.cards.as_ref().ok())
        .and_then(|cards| cards.iter().find(|c| c.id == card))
        .cloned()
}

/// What the strip shows and changes: the widget's background style and its card surface opacity.
#[derive(Clone, Debug, serde::Serialize)]
struct Look {
    style: Style,
    alpha: u8,
}

impl From<&Widget> for Look {
    fn from(widget: &Widget) -> Self {
        Look {
            style: widget.style,
            alpha: widget.effective_alpha(),
        }
    }
}

/// The board and card of the widget a strip webview (label strip-<board>:<card>) sits on.
fn strip_target(webview: &Webview) -> Result<(String, String), String> {
    parse_strip_label(webview.label()).ok_or_else(|| "not a widget strip".to_owned())
}

fn parse_strip_label(label: &str) -> Option<(String, String)> {
    label
        .strip_prefix("strip-")
        .and_then(|rest| rest.split_once(':'))
        .filter(|(b, c)| board::is_valid_id(b) && board::is_valid_id(c))
        .map(|(b, c)| (b.to_owned(), c.to_owned()))
}

/// Changes a widget's settings, saves them and applies them to its open window.
fn change_widget(
    app: &AppHandle,
    board_id: &str,
    card: &str,
    change: impl FnOnce(&mut Widget),
) -> Widget {
    let shared = app.state::<Shared>();
    let widget = {
        let mut state = lock(&shared.widgets);
        let widget = state.entry(board_id, card);
        change(widget);
        widget.clone()
    };
    shared.dirty.store(true, Ordering::SeqCst);
    if let Some(window) = app.get_window(&widgets::label("widget", board_id, card)) {
        apply_look(&window, &widget);
        apply_window_state(app, &window, &widget);
    }
    widget
}

/// A strip command: changes the look of the strip's own widget and refreshes the tray's copy of it.
fn change_look(webview: &Webview, change: impl FnOnce(&mut Widget)) -> Result<Look, String> {
    let (board_id, card) = strip_target(webview)?;
    let app = webview.app_handle();
    let widget = change_widget(app, &board_id, &card, change);
    refresh_tray(app);
    Ok(Look::from(&widget))
}

#[tauri::command]
fn widget_look(webview: Webview) -> Result<Look, String> {
    let (board_id, card) = strip_target(&webview)?;
    let shared = webview.app_handle().state::<Shared>();
    let state = lock(&shared.widgets);
    Ok(state.get(&board_id, &card).map_or(
        Look {
            style: Style::Opaque,
            alpha: 100,
        },
        Look::from,
    ))
}

#[tauri::command]
fn cycle_widget_style(webview: Webview) -> Result<Look, String> {
    change_look(&webview, |widget| widget.set_style(widget.style.next()))
}

#[tauri::command]
fn step_widget_alpha(webview: Webview, steps: i32) -> Result<Look, String> {
    change_look(&webview, |widget| {
        if widget.style != Style::Opaque {
            widget.alpha = Some(widgets::step_alpha(
                widget.effective_alpha(),
                steps.clamp(-10, 10),
            ));
        }
    })
}

/// Applies a new look to an open widget without reloading its page: on the page the
/// same attribute and variable that ?bg= and ?alpha= set (useDesktopBackground), with the address updated so a later
/// reload keeps the look. The script is sent by this app (Webview::eval), the page itself gets no IPC.
fn apply_look(window: &Window, widget: &Widget) {
    let look = widget.look();
    let script = match look {
        Some((background, alpha)) => format!(
            "(() => {{ const r = document.documentElement, u = new URL(location.href); \
             r.setAttribute('data-desktop-bg', '{background}'); r.style.setProperty('--desktop-alpha', '{alpha}%'); \
             u.searchParams.set('bg', '{background}'); u.searchParams.set('alpha', '{alpha}'); \
             history.replaceState(history.state, '', u); }})()"
        ),
        None => "(() => { const r = document.documentElement, u = new URL(location.href); \
                 r.removeAttribute('data-desktop-bg'); r.style.removeProperty('--desktop-alpha'); \
                 u.searchParams.delete('bg'); u.searchParams.delete('alpha'); \
                 history.replaceState(history.state, '', u); })()"
            .to_owned(),
    };
    // The strip (a local page of this app) shows the same look: a change made from the tray reaches it too.
    let strip = serde_json::to_string(&Look::from(widget))
        .map(|look| format!("window.showLook && window.showLook({look})"));
    for webview in window.webviews() {
        let label = webview.label();
        if label.starts_with("card-") {
            let _ = webview.eval(&script);
        } else if label.starts_with("strip-")
            && let Ok(strip) = &strip
        {
            let _ = webview.eval(strip);
        }
    }
}

fn card_title(app: &AppHandle, board_id: &str, card: &str) -> String {
    card_summary(app, board_id, card).map_or_else(|| card.to_owned(), |c| c.title)
}

/// The window side of a widget's settings: its layer (under normal windows or not), click-through, and the
/// lock (no resize, no drag strip).
fn apply_window_state(app: &AppHandle, window: &Window, widget: &Widget) {
    let shared = app.state::<Shared>();
    let (locked, global_below) = {
        let settings = lock(&shared.settings);
        (settings.locked, settings.below_windows)
    };
    let _ = window.set_always_on_bottom(widget.is_below(global_below));
    let _ = window.set_ignore_cursor_events(widget.ignores_cursor());
    let _ = window.set_resizable(!locked);
    layout(window, locked);
}

fn apply_to_all_widgets(app: &AppHandle) {
    let state = lock(&app.state::<Shared>().widgets).clone();
    for widget in state.open() {
        if let Some(window) = app.get_window(&widgets::label("widget", &widget.board, &widget.card))
        {
            apply_window_state(app, &window, widget);
        }
    }
    refresh_tray(app);
}

fn set_widgets_hidden(app: &AppHandle, hidden: bool) {
    app.state::<Shared>().hidden.store(hidden, Ordering::SeqCst);
    for (label, window) in app.windows() {
        if label.starts_with("widget-") {
            let _ = if hidden { window.hide() } else { window.show() };
        }
    }
    refresh_tray(app);
}

fn toggle_widget(app: &AppHandle, board_id: &str, card: &str) {
    // Opening one while all are hidden shows them all again: the new one would be the only one on screen.
    if app.state::<Shared>().hidden.load(Ordering::SeqCst)
        && app
            .get_window(&widgets::label("widget", board_id, card))
            .is_none()
    {
        set_widgets_hidden(app, false);
    }
    if let Some(window) = app.get_window(&widgets::label("widget", board_id, card)) {
        // The Destroyed handler marks it closed and refreshes the menu.
        let _ = window.close();
    } else if let Err(e) = open_widget(app, board_id, card) {
        eprintln!("[board-ai-desktop] could not open widget {board_id}/{card}: {e}");
        refresh_tray(app);
    }
}

fn reopen_widgets(app: &AppHandle) {
    let open: Vec<(String, String)> = lock(&app.state::<Shared>().widgets)
        .open()
        .map(|w| (w.board.clone(), w.card.clone()))
        .collect();
    let mut displaced = 0;
    for (board_id, card) in open {
        if let Err(e) = open_widget_at(app, &board_id, &card, &mut displaced) {
            eprintln!("[board-ai-desktop] could not reopen widget {board_id}/{card}: {e}");
        }
    }
    refresh_tray(app);
}

/// Widgets opened before the card list was read got the generic size: now that their type is known, give them
/// their type's size, unless the user resized them meanwhile.
fn fit_generic_widgets(app: &AppHandle) {
    let pending: Vec<(String, PhysicalSize<u32>)> = lock(&app.state::<Shared>().generic)
        .iter()
        .map(|(label, size)| (label.clone(), *size))
        .collect();
    for (label, given) in pending {
        let Some((board_id, card)) = label
            .strip_prefix("widget-")
            .and_then(|rest| rest.split_once(':'))
        else {
            continue;
        };
        let Some(kind) = card_summary(app, board_id, card).map(|c| c.kind) else {
            continue;
        };
        lock(&app.state::<Shared>().generic).remove(&label);
        let Some(window) = app.get_window(&label) else {
            continue;
        };
        if window.inner_size().is_ok_and(|now| now == given) {
            let (width, height) = widgets::default_size(&kind);
            eprintln!("[board-ai-desktop] widget {board_id}/{card}: {kind} size {width}x{height}");
            let _ = window.set_size(LogicalSize::new(width, height));
        }
    }
}

fn monitor_rect(monitor: &Monitor) -> Rect {
    let (p, s) = (monitor.position(), monitor.size());
    Rect {
        x: p.x,
        y: p.y,
        width: s.width,
        height: s.height,
    }
}

fn work_rect(monitor: &Monitor) -> Rect {
    let area = monitor.work_area();
    Rect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    }
}

/// Where and how big a widget comes back, in physical pixels. Its position: where it was if that is still on a
/// monitor, else on the primary monitor (the `displaced`-th such widget, so they do not pile up), else none (a
/// widget never placed: centred). Its size: the saved one with its logical size kept across scale factors.
type Frame = (Option<(i32, i32)>, Option<(u32, u32)>);

fn restore_frame(app: &AppHandle, saved: &Widget, displaced: &mut u32) -> Frame {
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.first().cloned());
    let size = saved.width.zip(saved.height);
    let rescaled = |monitor: Option<&Monitor>| {
        size.map(|s| widgets::rescale(s, saved.scale, monitor.map_or(1.0, Monitor::scale_factor)))
    };
    let Some((x, y)) = saved.x.zip(saved.y) else {
        return (None, rescaled(primary.as_ref()));
    };
    let rects: Vec<Rect> = monitors.iter().map(monitor_rect).collect();
    let (width, height) = size.unwrap_or((400, 300));
    if widgets::is_reachable(
        Rect {
            x,
            y,
            width,
            height,
        },
        &rects,
    ) {
        let home = monitors
            .iter()
            .find(|m| monitor_rect(m).contains(x.saturating_add(24), y.saturating_add(8)))
            .or(primary.as_ref());
        return (Some((x, y)), rescaled(home));
    }
    let Some(primary) = primary else {
        return (None, size);
    };
    let new_size = rescaled(Some(&primary));
    let position = widgets::fallback_position(
        new_size.unwrap_or((width, height)),
        work_rect(&primary),
        *displaced,
    );
    *displaced += 1;
    eprintln!(
        "[board-ai-desktop] widget {}/{} was off screen at {x},{y}: moved to the primary monitor",
        saved.board, saved.card
    );
    (Some(position), new_size)
}

/// A minimized window reports -32000 and a zero size on Windows: not a place to remember.
fn is_real_position(x: i32, y: i32) -> bool {
    x > -30000 && y > -30000
}

/// The drag strip on top, the card below it, both as wide as the window; locked, the card alone fills it.
fn layout(window: &Window, locked: bool) {
    let (Ok(scale), Ok(size)) = (window.scale_factor(), window.inner_size()) else {
        return;
    };
    let size = size.to_logical::<f64>(scale);
    let top = if locked { 0.0 } else { STRIP_HEIGHT };
    for webview in window.webviews() {
        let label = webview.label();
        if label.starts_with("strip-") {
            let _ = if locked {
                webview.hide()
            } else {
                webview.show()
            };
            let _ = webview.set_position(LogicalPosition::new(0.0, 0.0));
            let _ = webview.set_size(LogicalSize::new(size.width, STRIP_HEIGHT));
        } else if label.starts_with("card-") {
            let _ = webview.set_position(LogicalPosition::new(0.0, top));
            let _ = webview.set_size(LogicalSize::new(size.width, (size.height - top).max(1.0)));
        }
    }
}

fn open_widget(app: &AppHandle, board_id: &str, card: &str) -> tauri::Result<()> {
    open_widget_at(app, board_id, card, &mut 0)
}

fn open_widget_at(
    app: &AppHandle,
    board_id: &str,
    card: &str,
    displaced: &mut u32,
) -> tauri::Result<()> {
    let shared = app.state::<Shared>();
    let port = shared.port;
    if !board::is_valid_id(card) {
        return Ok(());
    }
    let label = widgets::label("widget", board_id, card);
    if let Some(window) = app.get_window(&label) {
        let _ = window.show();
        return window.set_focus();
    }
    let saved = {
        let mut state = lock(&shared.widgets);
        let widget = state.entry(board_id, card);
        widget.open = true;
        widget.clone()
    };
    shared.dirty.store(true, Ordering::SeqCst);
    let Some(url) = board::widget_url(port, board_id, card, saved.look()) else {
        return Ok(());
    };
    // A new widget's size follows its card type (never the page's content: no resize loop).
    let kind = card_summary(app, board_id, card).map(|c| c.kind);
    let (width, height) = widgets::default_size(kind.as_deref().unwrap_or(""));
    let (locked, global_below) = {
        let settings = lock(&shared.settings);
        (settings.locked, settings.below_windows)
    };

    let window = WindowBuilder::new(app, &label)
        .title(format!("{} – Board AI", card_title(app, board_id, card)))
        .decorations(false)
        .shadow(true)
        .skip_taskbar(true)
        .resizable(!locked)
        .always_on_top(false)
        .always_on_bottom(saved.is_below(global_below))
        // Always see-through: the page paints its own background when the widget is opaque, and the
        // style can change later without recreating the window.
        .transparent(true)
        .inner_size(width, height)
        .min_inner_size(160.0, 80.0)
        .visible(false)
        .build()?;
    let (position, size) = restore_frame(app, &saved, displaced);
    if let Some((w, h)) = size {
        window.set_size(PhysicalSize::new(w, h))?;
    } else if kind.is_none() {
        lock(&shared.generic).insert(label.clone(), window.inner_size()?);
    }
    match position {
        Some((x, y)) => window.set_position(PhysicalPosition::new(x, y))?,
        None => window.center()?,
    }
    // Where it actually is now (moved off a missing monitor, centred, rescaled): the window events that would
    // record it come before the handler below is installed.
    if let (Ok(p), Ok(s), Ok(scale)) = (
        window.outer_position(),
        window.inner_size(),
        window.scale_factor(),
    ) {
        let mut state = lock(&shared.widgets);
        let widget = state.entry(board_id, card);
        (widget.x, widget.y) = (Some(p.x), Some(p.y));
        (widget.width, widget.height) = (Some(s.width), Some(s.height));
        widget.scale = Some(widgets::scale_percent(scale));
    }

    let size = window
        .inner_size()?
        .to_logical::<f64>(window.scale_factor()?);
    let strip = WebviewBuilder::new(
        widgets::label("strip", board_id, card),
        WebviewUrl::App("strip.html".into()),
    )
    .transparent(true)
    .on_navigation(board::is_app_asset)
    .on_new_window(|_, _| NewWindowResponse::Deny);
    window.add_child(
        strip,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(size.width, STRIP_HEIGHT),
    )?;
    let content = WebviewBuilder::new(
        widgets::label("card", board_id, card),
        WebviewUrl::External(url),
    )
    .transparent(true)
    .on_navigation(navigation_guard(port, false))
    .on_new_window(new_window_guard(app, port));
    window.add_child(
        content,
        LogicalPosition::new(0.0, STRIP_HEIGHT),
        LogicalSize::new(size.width, (size.height - STRIP_HEIGHT).max(1.0)),
    )?;
    apply_window_state(app, &window, &saved);

    let app_handle = app.clone();
    let (board_id, card) = (board_id.to_owned(), card.to_owned());
    window.on_window_event(move |event| {
        let shared = app_handle.state::<Shared>();
        let window = || app_handle.get_window(&widgets::label("widget", &board_id, &card));
        let scale = || {
            window()
                .and_then(|w| w.scale_factor().ok())
                .map(widgets::scale_percent)
        };
        match event {
            WindowEvent::Moved(p) if is_real_position(p.x, p.y) => {
                let scale = scale();
                let mut state = lock(&shared.widgets);
                let widget = state.entry(&board_id, &card);
                (widget.x, widget.y) = (Some(p.x), Some(p.y));
                widget.scale = scale.or(widget.scale);
                shared.dirty.store(true, Ordering::SeqCst);
            }
            WindowEvent::Resized(s) if s.width > 0 && s.height > 0 => {
                let scale = scale();
                {
                    let mut state = lock(&shared.widgets);
                    let widget = state.entry(&board_id, &card);
                    (widget.width, widget.height) = (Some(s.width), Some(s.height));
                    widget.scale = scale.or(widget.scale);
                    shared.dirty.store(true, Ordering::SeqCst);
                }
                if let Some(window) = window() {
                    layout(&window, lock(&shared.settings).locked);
                }
            }
            // Moved to a monitor with another scale, or the scale changed in the display settings: Windows
            // resizes the window to keep its logical size; the webviews follow.
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                lock(&shared.widgets).entry(&board_id, &card).scale =
                    Some(widgets::scale_percent(*scale_factor));
                shared.dirty.store(true, Ordering::SeqCst);
                if let Some(window) = window() {
                    layout(&window, lock(&shared.settings).locked);
                }
            }
            WindowEvent::Destroyed if !shared.quitting.load(Ordering::SeqCst) => {
                lock(&shared.widgets).entry(&board_id, &card).open = false;
                lock(&shared.generic).remove(&widgets::label("widget", &board_id, &card));
                shared.dirty.store(true, Ordering::SeqCst);
                refresh_tray(&app_handle);
            }
            _ => {}
        }
    });
    if !shared.hidden.load(Ordering::SeqCst) {
        window.show()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_text_escapes_ampersands_and_cuts_long_titles() {
        assert_eq!(menu_text("CPU & mémoire"), "CPU && mémoire");
        let long = "é".repeat(80);
        let cut = menu_text(&long);
        assert_eq!(cut.chars().count(), 60);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn strip_labels_name_their_widget() {
        assert_eq!(
            parse_strip_label("strip-ops:cpu-load"),
            Some(("ops".into(), "cpu-load".into()))
        );
        assert_eq!(parse_strip_label("card-ops:cpu"), None);
        assert_eq!(parse_strip_label("strip-ops"), None);
        assert_eq!(parse_strip_label("strip-ops:a:b"), None);
        assert_eq!(parse_strip_label("strip-Ops:cpu"), None);
    }

    #[test]
    fn widget_menu_ids_round_trip() {
        for action in [
            WidgetAction::Toggle,
            WidgetAction::Style(Style::Opaque),
            WidgetAction::Style(Style::Translucent),
            WidgetAction::Style(Style::Transparent),
            WidgetAction::Alpha(0),
            WidgetAction::Alpha(100),
            WidgetAction::Below,
            WidgetAction::ClickThrough,
        ] {
            let id = widget_menu_id("ops", "cpu-load", action);
            assert_eq!(
                parse_widget_menu_id(&id),
                Some(("ops".into(), "cpu-load".into(), action)),
                "{id}"
            );
        }
        assert_eq!(
            widget_menu_id("a", "b", WidgetAction::Alpha(40)),
            "w:a:b:alpha:40"
        );
        for bad in [
            "w:a:b",
            "w:a:b:open:x",
            "w:a:b:alpha:101",
            "w:a:b:alpha:-1",
            "w:a:b:style:holo",
            "w:A:b:open",
            "w:a:b:c:open",
            "widget:a:b",
        ] {
            assert_eq!(parse_widget_menu_id(bad), None, "{bad}");
        }
    }

    #[test]
    fn minimized_positions_are_not_remembered() {
        assert!(is_real_position(-1920, 0));
        assert!(!is_real_position(-32000, -32000));
    }
}
