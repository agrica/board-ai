//! Everything about the board server that does not need Tauri: its URLs, how to recognise it, and the
//! read-only HTTP calls the tray makes (web manifest, board list, cards of one board).

use std::io::{BufRead, BufReader, Read};
use std::time::Duration;

use serde::Deserialize;
use url::Url;

/// The "name" of the board's web manifest (src/app/manifest.ts), as checked by scripts/lib/launcher.mjs.
pub const BOARD_NAME: &str = "Board AI";
/// The port `pnpm dev`, `node start.mjs` and the npx launcher listen on by default.
pub const DEFAULT_PORT: u16 = 3333;
/// The board only answers requests addressed to a loopback host (src/proxy.ts).
pub const HOST: &str = "127.0.0.1";

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// A stream sends its snapshot at once; this only bounds a server that accepts but never answers.
const STREAM_TIMEOUT: Duration = Duration::from_secs(10);

/// Board and card ids, as in src/lib/board/schema-plain.ts: `^[a-z0-9][a-z0-9_-]{0,63}$`.
pub fn is_valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

/// http://127.0.0.1:<port>/
pub fn base_url(port: u16) -> Url {
    Url::parse(&format!("http://{HOST}:{port}/")).expect("a loopback URL with a port is valid")
}

/// The board page, /b/<id>; None for an id the server would refuse anyway.
pub fn board_url(port: u16, board: &str) -> Option<Url> {
    is_valid_id(board).then(|| {
        base_url(port)
            .join(&format!("b/{board}"))
            .expect("a valid id makes a valid path")
    })
}

/// One card in desktop mode (src/components/board/board-view.tsx: read-only, calm, pauses when hidden, the card
/// alone filling the window): /b/<board>?desktop=1&cards=<card>, plus &bg=<background>&alpha=<0..100> for a
/// see-through widget (`look`: None for an opaque one).
pub fn widget_url(port: u16, board: &str, card: &str, look: Option<(&str, u8)>) -> Option<Url> {
    if !is_valid_id(card) {
        return None;
    }
    let mut url = board_url(port, board)?;
    url.query_pairs_mut()
        .append_pair("desktop", "1")
        .append_pair("cards", card);
    if let Some((background, alpha)) = look {
        url.query_pairs_mut()
            .append_pair("bg", background)
            .append_pair("alpha", &alpha.min(100).to_string());
    }
    Some(url)
}

/// True for a URL on the board's own origin. localhost is accepted too: the board answers it (src/proxy.ts),
/// and a page may link to it. Anything else (another port, another host, https, file:) is not the board.
pub fn is_board_origin(url: &Url, port: u16) -> bool {
    url.scheme() == "http"
        && matches!(
            url.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("[::1]")
        )
        && url.port_or_known_default() == Some(port)
}

/// True for a URL the default browser may be asked to open: plain web links only, never file:, custom
/// protocols or javascript:, which a page could otherwise use to launch a local program.
pub fn is_web_link(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

/// True for the app's own bundled pages (ui/: the drag strip, the offline page): tauri://localhost on
/// macOS and Linux, http(s)://tauri.localhost on Windows.
pub fn is_app_asset(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

/// What answers on the board's port.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Probe {
    /// A board-ai: its web manifest names it.
    Board,
    /// Connection refused: nothing listens.
    Free,
    /// Something else: another server, no answer in time, an unreadable manifest.
    Other,
}

/// The launcher's test (probeBoard in scripts/lib/launcher.mjs): a 2xx manifest whose "name" is "Board AI".
pub fn is_board_manifest(status: u16, body: &str) -> bool {
    #[derive(Deserialize)]
    struct Manifest {
        name: Option<String>,
    }
    (200..300).contains(&status)
        && serde_json::from_str::<Manifest>(body)
            .is_ok_and(|m| m.name.as_deref() == Some(BOARD_NAME))
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .max_redirects(0)
        .http_status_as_error(false)
        .build()
        .into()
}

fn is_refused(error: &ureq::Error) -> bool {
    match error {
        ureq::Error::Io(e) => e.kind() == std::io::ErrorKind::ConnectionRefused,
        ureq::Error::ConnectionFailed => true,
        _ => false,
    }
}

/// GET /manifest.webmanifest, like the npx launcher does before reusing a running board.
pub fn probe(port: u16) -> Probe {
    let url = base_url(port)
        .join("manifest.webmanifest")
        .expect("static path");
    match agent(PROBE_TIMEOUT).get(url.as_str()).call() {
        Ok(mut response) => {
            let status = response.status().as_u16();
            match response
                .body_mut()
                .with_config()
                .limit(64 * 1024)
                .read_to_string()
            {
                Ok(body) if is_board_manifest(status, &body) => Probe::Board,
                _ => Probe::Other,
            }
        }
        Err(e) if is_refused(&e) => Probe::Free,
        Err(_) => Probe::Other,
    }
}

/// The data of the first Server-Sent Event named `name` (several data lines joined by newlines), or None
/// if the stream ends first. Comments (": ping"), "retry:" and other events are skipped.
pub fn first_event(reader: impl BufRead, name: &str) -> Option<String> {
    let mut event = String::new();
    let mut data: Vec<String> = Vec::new();
    for line in reader.lines() {
        let line = line.ok()?;
        let line = line.strip_suffix('\r').unwrap_or(&line);
        if line.is_empty() {
            if event == name && !data.is_empty() {
                return Some(data.join("\n"));
            }
            event.clear();
            data.clear();
            continue;
        }
        if line.starts_with(':') {
            continue;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => value.clone_into(&mut event),
            "data" => data.push(value.to_owned()),
            _ => {}
        }
    }
    None
}

/// One entry of the board list (BoardSummary in src/lib/board/schema.ts).
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BoardSummary {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub updated_at: String,
}

/// The id, title and type of a card (the type picks a new widget's size); the rest is the page's business.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardSummary {
    pub id: String,
    pub title: String,
    pub kind: String,
}

#[derive(Deserialize)]
struct RawCard {
    id: String,
    title: String,
    #[serde(default)]
    content: Option<RawContent>,
}

#[derive(Deserialize)]
struct RawContent {
    #[serde(rename = "type", default)]
    kind: String,
}

#[derive(Deserialize)]
struct BoardCards {
    cards: Vec<RawCard>,
}

/// Parses the "boards" event of /api/boards/stream.
pub fn parse_boards(data: &str) -> Result<Vec<BoardSummary>, String> {
    serde_json::from_str(data).map_err(|e| format!("unreadable board list: {e}"))
}

/// Parses the first "board" event of /api/boards/<id>/stream; null (no such board) gives no cards.
pub fn parse_cards(data: &str) -> Result<Vec<CardSummary>, String> {
    let board: Option<BoardCards> =
        serde_json::from_str(data).map_err(|e| format!("unreadable board: {e}"))?;
    Ok(board
        .map(|b| b.cards)
        .unwrap_or_default()
        .into_iter()
        .map(|c| CardSummary {
            id: c.id,
            title: c.title,
            kind: c.content.map(|k| k.kind).unwrap_or_default(),
        })
        .collect())
}

/// Reads the first `event` of an SSE route, then drops the connection. The server has no JSON route for
/// the board list or a board: the pages read these same streams, so the tray needs no new server route.
fn read_stream(port: u16, path: &str, event: &str) -> Result<String, String> {
    let url = base_url(port).join(path).map_err(|e| e.to_string())?;
    let mut response = agent(STREAM_TIMEOUT)
        .get(url.as_str())
        .header("Accept", "text/event-stream")
        .call()
        .map_err(|e| format!("{url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url}: HTTP {}", response.status()));
    }
    let reader: Box<dyn Read + '_> = Box::new(response.body_mut().as_reader());
    first_event(BufReader::new(reader), event).ok_or_else(|| format!("{url}: no \"{event}\" event"))
}

/// The boards, most recently updated first.
pub fn list_boards(port: u16) -> Result<Vec<BoardSummary>, String> {
    parse_boards(&read_stream(port, "api/boards/stream", "boards")?)
}

/// The cards of one board, in board order.
pub fn list_cards(port: u16, board: &str) -> Result<Vec<CardSummary>, String> {
    if !is_valid_id(board) {
        return Err(format!("invalid board id {board:?}"));
    }
    parse_cards(&read_stream(
        port,
        &format!("api/boards/{board}/stream"),
        "board",
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_follow_the_server_pattern() {
        assert!(is_valid_id("main"));
        assert!(is_valid_id("0-cpu_load"));
        assert!(is_valid_id(&"a".repeat(64)));
        assert!(!is_valid_id(""));
        assert!(!is_valid_id("-main"));
        assert!(!is_valid_id("Main"));
        assert!(!is_valid_id("a/b"));
        assert!(!is_valid_id("a?b"));
        assert!(!is_valid_id(&"a".repeat(65)));
    }

    #[test]
    fn builds_board_and_widget_urls() {
        assert_eq!(base_url(3333).as_str(), "http://127.0.0.1:3333/");
        assert_eq!(
            board_url(3400, "main").unwrap().as_str(),
            "http://127.0.0.1:3400/b/main"
        );
        assert_eq!(
            widget_url(3333, "ops", "cpu-load", None).unwrap().as_str(),
            "http://127.0.0.1:3333/b/ops?desktop=1&cards=cpu-load"
        );
        assert_eq!(
            widget_url(3333, "ops", "cpu", Some(("translucent", 40)))
                .unwrap()
                .as_str(),
            "http://127.0.0.1:3333/b/ops?desktop=1&cards=cpu&bg=translucent&alpha=40"
        );
        assert!(
            widget_url(3333, "ops", "cpu", Some(("transparent", 250)))
                .unwrap()
                .as_str()
                .ends_with("&alpha=100")
        );
        assert!(board_url(3333, "../api").is_none());
        assert!(widget_url(3333, "main", "a&b=c", None).is_none());
        assert!(widget_url(3333, "Main", "cpu", None).is_none());
    }

    #[test]
    fn recognises_the_board_origin_only() {
        let ok = |s: &str| is_board_origin(&Url::parse(s).unwrap(), 3333);
        assert!(ok("http://127.0.0.1:3333/b/main"));
        assert!(ok("http://localhost:3333/"));
        assert!(!ok("http://127.0.0.1:3334/"));
        assert!(!ok("https://127.0.0.1:3333/"));
        assert!(!ok("http://example.com:3333/"));
        assert!(!ok("http://127.0.0.1.example.com:3333/"));
        assert!(!ok("http://tauri.localhost/strip.html"));
        assert!(!ok("file:///C:/Windows/"));
    }

    #[test]
    fn recognises_bundled_pages() {
        assert!(is_app_asset(
            &Url::parse("http://tauri.localhost/strip.html").unwrap()
        ));
        assert!(is_app_asset(
            &Url::parse("tauri://localhost/offline.html").unwrap()
        ));
        assert!(!is_app_asset(
            &Url::parse("http://localhost:3333/").unwrap()
        ));
        assert!(!is_app_asset(
            &Url::parse("http://tauri.localhost.example.com/").unwrap()
        ));
    }

    #[test]
    fn opens_only_web_links_in_the_browser() {
        assert!(is_web_link(&Url::parse("https://example.com/").unwrap()));
        assert!(is_web_link(&Url::parse("http://example.com/").unwrap()));
        assert!(!is_web_link(
            &Url::parse("file:///C:/Windows/System32/calc.exe").unwrap()
        ));
        assert!(!is_web_link(&Url::parse("ms-settings:display").unwrap()));
        assert!(!is_web_link(&Url::parse("javascript:alert(1)").unwrap()));
    }

    #[test]
    fn checks_the_manifest_like_the_launcher() {
        assert!(is_board_manifest(
            200,
            r#"{"name":"Board AI","short_name":"Board AI"}"#
        ));
        assert!(!is_board_manifest(200, r#"{"name":"Other app"}"#));
        assert!(!is_board_manifest(200, r#"{"short_name":"Board AI"}"#));
        assert!(!is_board_manifest(404, r#"{"name":"Board AI"}"#));
        assert!(!is_board_manifest(
            200,
            "<!doctype html><title>Board AI</title>"
        ));
        assert!(!is_board_manifest(200, r#"{"name":42}"#));
    }

    #[test]
    fn reads_the_first_named_event() {
        let stream = "retry: 2000\n\n: ping\n\nevent: other\ndata: 1\n\nevent: boards\r\ndata: [1,\r\ndata: 2]\r\n\r\nevent: boards\ndata: [3]\n\n";
        assert_eq!(
            first_event(stream.as_bytes(), "boards").as_deref(),
            Some("[1,\n2]")
        );
        assert_eq!(
            first_event("event: boards\ndata: [1]".as_bytes(), "boards"),
            None
        );
        assert_eq!(first_event("".as_bytes(), "boards"), None);
    }

    #[test]
    fn parses_boards_and_cards() {
        let boards = parse_boards(
            r#"[{"id":"main","title":"Accueil","subtitle":"x","updatedAt":"2026-12-10T10:00:00Z","cardCount":2}]"#,
        )
        .unwrap();
        assert_eq!(
            boards,
            vec![BoardSummary {
                id: "main".into(),
                title: "Accueil".into(),
                updated_at: "2026-12-10T10:00:00Z".into()
            }]
        );
        let cards = parse_cards(
            r#"{"id":"main","title":"Accueil","cards":[{"id":"cpu","title":"CPU","content":{"type":"kpi"}},{"id":"x","title":"X"}]}"#,
        )
        .unwrap();
        assert_eq!(
            cards,
            vec![
                CardSummary {
                    id: "cpu".into(),
                    title: "CPU".into(),
                    kind: "kpi".into()
                },
                CardSummary {
                    id: "x".into(),
                    title: "X".into(),
                    kind: String::new()
                }
            ]
        );
        assert_eq!(parse_cards("null").unwrap(), vec![]);
        assert!(parse_boards("{").is_err());
    }
}
