//! The Tauri shell: tray icon and menu, the main window (the board's home page) and one frameless widget
//! window per card. Every page comes from the board server already running on 127.0.0.1; this app only
//! reads from it (web manifest, board list, cards) and never writes to a board.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::menu::{
    CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, RunEvent,
    Url, Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent, Wry,
};

use crate::autostart;
use crate::board::{self, BoardSummary, CardSummary, Probe};
use crate::launch;
use crate::settings::{self, Settings};
use crate::widgets::{self, Style, Widget, Widgets};

const TRAY_ID: &str = "board-ai";
const MAIN: &str = "main";
/// Height of the drag strip on top of a widget (drag area, background and opacity controls), in logical pixels.
const STRIP_HEIGHT: f64 = 20.0;
/// How to run the board without installing it (README, "Avec npx").
const HELP_URL: &str = "https://github.com/agrica/board-ai#avec-npx";
/// How long after "Démarrer le board" the tray polls fast and says it is starting.
const STARTING_FOR: Duration = Duration::from_secs(60);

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

struct Shared {
    port: u16,
    config_dir: PathBuf,
    launcher: Option<PathBuf>,
    widgets: Mutex<Widgets>,
    dirty: AtomicBool,
    quitting: AtomicBool,
    snapshot: Mutex<Option<Snapshot>>,
    starting: Mutex<Option<Instant>>,
    /// Wakes the monitor thread before its next poll (Réessayer, Démarrer le board).
    wake: (Mutex<bool>, Condvar),
}

impl Shared {
    fn widgets_path(&self) -> PathBuf {
        self.config_dir.join("widgets.json")
    }

    fn is_up(&self) -> bool {
        lock(&self.snapshot)
            .as_ref()
            .is_some_and(|s| s.probe == Probe::Board)
    }

    fn is_starting(&self) -> bool {
        lock(&self.starting).is_some_and(|at| at.elapsed() < STARTING_FOR)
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
    let app = tauri::Builder::default()
        // First, so a second launch hands over before anything else starts: it shows the running app's window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main(app, None)
        }))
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
                config_dir,
                launcher: launch::board_ai(),
                dirty: AtomicBool::new(false),
                quitting: AtomicBool::new(false),
                snapshot: Mutex::new(None),
                starting: Mutex::new(None),
                wake: (Mutex::new(false), Condvar::new()),
            };
            eprintln!(
                "[board-ai-desktop] board at {} (config: {})",
                board::base_url(port),
                shared.config_dir.display()
            );
            app.manage(shared);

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
            std::thread::spawn(move || saver(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Tauri application");

    app.run(|app, event| {
        // A tray app keeps running with no window open; only "Quitter" (or the system) ends it.
        if let RunEvent::ExitRequested {
            api, code: None, ..
        } = event
            && !app.state::<Shared>().quitting.load(Ordering::SeqCst)
        {
            api.prevent_exit();
        }
    });
}

/// Polls the board: every 15 s while it answers, every 5 s while it does not (1 s just after a start).
fn monitor(app: AppHandle) {
    let mut reopened = false;
    let mut was_up = false;
    let mut was_down = false;
    loop {
        let shared = app.state::<Shared>();
        if shared.quitting.load(Ordering::SeqCst) {
            return;
        }
        let snapshot = read_snapshot(shared.port);
        let up = snapshot.probe == Probe::Board;
        if up {
            *lock(&shared.starting) = None;
        }
        let changed = {
            let mut last = lock(&shared.snapshot);
            let changed = last.as_ref() != Some(&snapshot);
            *last = Some(snapshot);
            changed
        };
        if changed {
            refresh_tray(&app);
        }
        if up && !reopened {
            reopened = true;
            reopen_widgets(&app);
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

fn read_snapshot(port: u16) -> Snapshot {
    let probe = board::probe(port);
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
    } else {
        "Board AI ne répond pas".to_owned()
    };
    let _ = tray.set_tooltip(Some(tooltip));
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let shared = app.state::<Shared>();
    let snapshot = lock(&shared.snapshot).clone();
    let port = shared.port;
    let mut items: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();

    match snapshot {
        None => items.push(Box::new(MenuItem::new(
            app,
            "Recherche du board…",
            false,
            None::<&str>,
        )?)),
        Some(Snapshot {
            probe: Probe::Board,
            boards,
        }) => {
            items.push(Box::new(MenuItem::with_id(
                app,
                "open",
                "Ouvrir le board",
                true,
                None::<&str>,
            )?));
            match boards {
                Ok(boards) => {
                    let boards_menu = Submenu::new(app, "Tableaux", !boards.is_empty())?;
                    let widgets_menu = Submenu::new(app, "Widgets", !boards.is_empty())?;
                    let state = lock(&shared.widgets).clone();
                    for entry in &boards {
                        let id = &entry.summary.id;
                        let title = menu_text(&entry.summary.title);
                        boards_menu.append(&MenuItem::with_id(
                            app,
                            format!("board:{id}"),
                            &title,
                            true,
                            None::<&str>,
                        )?)?;
                        let cards_menu = Submenu::new(app, &title, true)?;
                        match &entry.cards {
                            Ok(cards) if cards.is_empty() => {
                                cards_menu.append(&MenuItem::new(
                                    app,
                                    "Aucune carte",
                                    false,
                                    None::<&str>,
                                )?)?;
                            }
                            Ok(cards) => {
                                for card in cards {
                                    let open = state.is_open(id, &card.id)
                                        || app
                                            .get_window(&widgets::label("widget", id, &card.id))
                                            .is_some();
                                    cards_menu.append(&CheckMenuItem::with_id(
                                        app,
                                        format!("widget:{id}:{}", card.id),
                                        menu_text(&card.title),
                                        true,
                                        open,
                                        None::<&str>,
                                    )?)?;
                                }
                            }
                            Err(_) => cards_menu.append(&MenuItem::new(
                                app,
                                "Cartes indisponibles",
                                false,
                                None::<&str>,
                            )?)?,
                        }
                        widgets_menu.append(&cards_menu)?;
                    }
                    items.push(Box::new(boards_menu));
                    items.push(Box::new(widgets_menu));
                }
                Err(_) => items.push(Box::new(MenuItem::new(
                    app,
                    "Liste des tableaux indisponible",
                    false,
                    None::<&str>,
                )?)),
            }
        }
        Some(Snapshot { probe, .. }) => {
            let status = if probe == Probe::Free {
                "Board AI ne répond pas".to_owned()
            } else {
                format!("Le port {port} répond, mais ce n'est pas Board AI")
            };
            items.push(Box::new(MenuItem::new(app, status, false, None::<&str>)?));
            if shared.is_starting() {
                items.push(Box::new(MenuItem::new(
                    app,
                    "Démarrage du board…",
                    false,
                    None::<&str>,
                )?));
            } else if probe == Probe::Free && shared.launcher.is_some() {
                items.push(Box::new(MenuItem::with_id(
                    app,
                    "start",
                    "Démarrer le board (board-ai)",
                    true,
                    None::<&str>,
                )?));
            } else if probe == Probe::Free {
                items.push(Box::new(MenuItem::with_id(
                    app,
                    "help",
                    "Comment démarrer le board (npx)…",
                    true,
                    None::<&str>,
                )?));
            }
            items.push(Box::new(MenuItem::with_id(
                app,
                "retry",
                "Réessayer",
                true,
                None::<&str>,
            )?));
            items.push(Box::new(MenuItem::with_id(
                app,
                "open",
                "Ouvrir la fenêtre",
                true,
                None::<&str>,
            )?));
        }
    }

    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    let autostart = autostart::is_enabled();
    items.push(Box::new(CheckMenuItem::with_id(
        app,
        "autostart",
        "Démarrer avec Windows",
        true,
        autostart,
        None::<&str>,
    )?));
    items.push(Box::new(MenuItem::with_id(
        app,
        "quit",
        "Quitter",
        true,
        None::<&str>,
    )?));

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
        "start" => start_board(app),
        "autostart" => {
            if let Err(e) = autostart::set_enabled(!autostart::is_enabled()) {
                eprintln!("[board-ai-desktop] autostart: {e}");
            }
            refresh_tray(app);
        }
        _ => {
            if let Some(board_id) = id.strip_prefix("board:") {
                show_main(app, board::board_url(shared.port, board_id));
            } else if let Some((board_id, card)) = id
                .strip_prefix("widget:")
                .and_then(|rest| rest.split_once(':'))
            {
                toggle_widget(app, board_id, card);
            }
        }
    }
}

fn quit(app: &AppHandle) {
    let shared = app.state::<Shared>();
    shared.quitting.store(true, Ordering::SeqCst);
    shared.wake();
    shared.save_widgets();
    app.exit(0);
}

/// Runs "board-ai start --no-open --port <port>" in the background, its output in board-ai-server.log.
fn start_board(app: &AppHandle) {
    let shared = app.state::<Shared>();
    let Some(command) = shared.launcher.clone() else {
        return;
    };
    let log = std::fs::create_dir_all(&shared.config_dir)
        .and_then(|()| std::fs::File::create(shared.config_dir.join("board-ai-server.log")));
    let mut cmd = std::process::Command::new(&command);
    cmd.args(launch::start_args(shared.port))
        .stdin(std::process::Stdio::null());
    if let Ok(log) = log {
        if let Ok(err) = log.try_clone() {
            cmd.stderr(err);
        }
        cmd.stdout(log);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    match cmd.spawn() {
        Ok(_) => {
            *lock(&shared.starting) = Some(Instant::now());
            refresh_tray(app);
            shared.wake();
        }
        Err(e) => eprintln!(
            "[board-ai-desktop] could not run {}: {e}",
            command.display()
        ),
    }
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

/// Changes a widget's look, saves it and applies it to its open window.
fn change_look(webview: &Webview, change: impl FnOnce(&mut Widget)) -> Result<Look, String> {
    let (board_id, card) = strip_target(webview)?;
    let app = webview.app_handle();
    let shared = app.state::<Shared>();
    let widget = {
        let mut state = lock(&shared.widgets);
        let widget = state.entry(&board_id, &card);
        change(widget);
        widget.clone()
    };
    shared.dirty.store(true, Ordering::SeqCst);
    if let Some(window) = app.get_window(&widgets::label("widget", &board_id, &card)) {
        apply_look(&window, &widget);
    }
    Ok(Look::from(&widget))
}

#[tauri::command]
fn widget_look(webview: Webview) -> Result<Look, String> {
    change_look(&webview, |_| {})
}

#[tauri::command]
fn cycle_widget_style(webview: Webview) -> Result<Look, String> {
    change_look(&webview, |widget| {
        widget.style = widget.style.next();
        // Each style starts from its own default opacity.
        widget.alpha = None;
    })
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
    for webview in window.webviews() {
        if webview.label().starts_with("card-") {
            let _ = webview.eval(&script);
        }
    }
}

fn card_title(app: &AppHandle, board_id: &str, card: &str) -> String {
    card_summary(app, board_id, card).map_or_else(|| card.to_owned(), |c| c.title)
}

fn toggle_widget(app: &AppHandle, board_id: &str, card: &str) {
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
    for (board_id, card) in open {
        if let Err(e) = open_widget(app, &board_id, &card) {
            eprintln!("[board-ai-desktop] could not reopen widget {board_id}/{card}: {e}");
        }
    }
    refresh_tray(app);
}

/// True when a widget placed at (x, y) would show its strip on one of the current monitors (a monitor may
/// have been unplugged since it was saved).
fn is_on_screen(app: &AppHandle, x: i32, y: i32) -> bool {
    let monitors = app.available_monitors().unwrap_or_default();
    monitors.iter().any(|m| {
        let (p, s) = (m.position(), m.size());
        let (px, py) = (x.saturating_add(40), y.saturating_add(8));
        px >= p.x && py >= p.y && px < p.x + s.width as i32 && py < p.y + s.height as i32
    })
}

/// A minimized window reports -32000 and a zero size on Windows: not a place to remember.
fn is_real_position(x: i32, y: i32) -> bool {
    x > -30000 && y > -30000
}

/// The drag strip on top, the card below it, both as wide as the window.
fn layout(window: &Window) {
    let (Ok(scale), Ok(size)) = (window.scale_factor(), window.inner_size()) else {
        return;
    };
    let size = size.to_logical::<f64>(scale);
    for webview in window.webviews() {
        let label = webview.label();
        if label.starts_with("strip-") {
            let _ = webview.set_position(LogicalPosition::new(0.0, 0.0));
            let _ = webview.set_size(LogicalSize::new(size.width, STRIP_HEIGHT));
        } else if label.starts_with("card-") {
            let _ = webview.set_position(LogicalPosition::new(0.0, STRIP_HEIGHT));
            let _ = webview.set_size(LogicalSize::new(
                size.width,
                (size.height - STRIP_HEIGHT).max(1.0),
            ));
        }
    }
}

fn open_widget(app: &AppHandle, board_id: &str, card: &str) -> tauri::Result<()> {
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

    let window = WindowBuilder::new(app, &label)
        .title(format!("{} – Board AI", card_title(app, board_id, card)))
        .decorations(false)
        .shadow(true)
        .skip_taskbar(true)
        .resizable(true)
        .always_on_top(false)
        // Always see-through: the page paints its own background when the widget is opaque, and the
        // style can change later without recreating the window.
        .transparent(true)
        .inner_size(width, height)
        .min_inner_size(160.0, 80.0)
        .visible(false)
        .build()?;
    if let (Some(width), Some(height)) = (saved.width, saved.height) {
        window.set_size(PhysicalSize::new(width, height))?;
    }
    match (saved.x, saved.y) {
        (Some(x), Some(y)) if is_on_screen(app, x, y) => {
            window.set_position(PhysicalPosition::new(x, y))?
        }
        _ => window.center()?,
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

    let app_handle = app.clone();
    let (board_id, card) = (board_id.to_owned(), card.to_owned());
    window.on_window_event(move |event| {
        let shared = app_handle.state::<Shared>();
        match event {
            WindowEvent::Moved(p) if is_real_position(p.x, p.y) => {
                let mut state = lock(&shared.widgets);
                let widget = state.entry(&board_id, &card);
                (widget.x, widget.y) = (Some(p.x), Some(p.y));
                shared.dirty.store(true, Ordering::SeqCst);
            }
            WindowEvent::Resized(s) if s.width > 0 && s.height > 0 => {
                {
                    let mut state = lock(&shared.widgets);
                    let widget = state.entry(&board_id, &card);
                    (widget.width, widget.height) = (Some(s.width), Some(s.height));
                    shared.dirty.store(true, Ordering::SeqCst);
                }
                if let Some(window) =
                    app_handle.get_window(&widgets::label("widget", &board_id, &card))
                {
                    layout(&window);
                }
            }
            WindowEvent::Destroyed if !shared.quitting.load(Ordering::SeqCst) => {
                lock(&shared.widgets).entry(&board_id, &card).open = false;
                shared.dirty.store(true, Ordering::SeqCst);
                refresh_tray(&app_handle);
            }
            _ => {}
        }
    });
    window.show()?;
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
    fn minimized_positions_are_not_remembered() {
        assert!(is_real_position(-1920, 0));
        assert!(!is_real_position(-32000, -32000));
    }
}
