# Card types

Every card has the same envelope, then a `content` object whose `type` picks the renderer.

```jsonc
{
  "id": "build-status",          // stable slug, reuse it to update the card
  "title": "Build",              // 2-5 words
  "subtitle": "main branch",     // optional
  "section": "health",           // optional, declared with board_apply or board_configure
  "span": 4,                     // 1 to the board's columns (12 by default), default 4
  "size": "md",                  // sm | md | lg height hint, default md
  "tone": "success",             // optional: neutral | info | success | warning | error
  "source": "pnpm test",         // optional provenance, shown in the footer
  "staleAfter": 900,             // optional, seconds (10 to 2592000): past it the card says "Périmé depuis …"
  "content": { "type": "..." }
}
```

## kpi

```json
{ "type": "kpi", "value": 1284, "unit": "tests", "caption": "all suites",
  "delta": { "value": "+12", "direction": "up", "sentiment": "positive" },
  "status": "ok", "sparkline": [1201, 1230, 1255, 1270, 1284] }
```
`value` may be a pre-formatted string ("98.6 %"). `sentiment` defaults to positive for up, negative for down: set it when "up" is bad (errors, latency).

## status

```json
{ "type": "status", "items": [
  { "label": "API", "status": "ok", "detail": "200 in 84 ms", "updatedAt": "2026-12-10T09:12:00Z" },
  { "label": "Database", "status": "warning", "detail": "replica lag 4 s" },
  { "label": "Queue", "status": "error", "detail": "312 messages stuck" } ] }
```

## progress

```json
{ "type": "progress", "items": [
  { "label": "Sprint", "value": 21, "max": 34, "valueLabel": "21 / 34 pts" },
  { "label": "Disk C:", "value": 87, "status": "warning" } ] }
```
`max` defaults to 100.

## table

```json
{ "type": "table", "density": "compact",
  "columns": [
    { "key": "name", "header": "Service" },
    { "key": "state", "header": "State", "format": "status" },
    { "key": "p95", "header": "p95 (ms)", "align": "end", "format": "number" },
    { "key": "errors", "header": "Error rate", "align": "end", "format": "percent" },
    { "key": "deployed", "header": "Deployed", "format": "date" } ],
  "rows": [
    { "name": "api", "state": "ok", "p95": 182, "errors": 0.004, "deployed": "2026-12-09T16:40:00Z" } ] }
```
Formats: `text` (default), `number` (localized), `percent` (0.42 → 42 %), `date` (ISO → relative time), `status` (dot + label).

## list

```json
{ "type": "list", "items": [
  { "label": "Fix login redirect", "description": "#482 · review requested", "meta": "2 h", "status": "warning", "href": "https://example.com/pr/482" } ] }
```
`ordered: true` numbers the items. `href` must be `http(s)://…`, `/path` or `#anchor`.

## chart

```json
{ "type": "chart", "kind": "line", "x": "day", "unit": "ms",
  "series": [ { "key": "p50", "label": "p50" }, { "key": "p95", "label": "p95" } ],
  "data": [ { "day": "Mon", "p50": 42, "p95": 160 }, { "day": "Tue", "p50": 45, "p95": 171 } ] }
```
`x` and every series `key` must be fields of the `data` rows. `kind`: `line` (trends), `area` (volumes, use `stacked` for parts of a whole), `bar` (comparisons, `stacked` allowed), `pie` (exactly one series, at most ~6 slices). Use `size: "lg"` and `span` ≥ 6 for readable charts.

## timeline

```json
{ "type": "timeline", "events": [
  { "time": "2026-12-10T08:02:00Z", "label": "Deploy v2.4.1", "status": "ok" },
  { "time": "2026-12-10T08:15:00Z", "label": "Error spike", "description": "checkout 5xx", "status": "error" } ] }
```
Most recent last. `time` can be free text ("J-3", "Sprint 12").

## metadata

```json
{ "type": "metadata", "columns": 2, "items": [ { "label": "Branch", "value": "main" }, { "label": "Node", "value": "26.12" } ] }
```

## markdown

```json
{ "type": "markdown", "markdown": "### Next steps\n- Ship **v2.5**\n- Review the `auth` module" }
```
GitHub-flavored markdown: headings, lists, tables, code, links. Math: `$…$` inline and `$$…$$` on its own lines, LaTeX rendered by KaTeX; in JSON escape each backslash (`"$\\frac{a}{b}$"`). A literal dollar sign is written `\$` (`\\$` in JSON). Links in formulas (`\\href`, `\\url`) and HTML macros are disabled.

```json
{ "type": "markdown", "markdown": "The roots of $ax^2+bx+c$ are\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\n$$" }
```

## math

```json
{ "type": "math", "latex": "e^{i\\pi} + 1 = 0", "caption": "Euler's identity" }
```
One featured formula, without `$` delimiters, centered in display style. A syntax error shows the source and the parser's message instead of failing the call: check the card after writing it.

## code

```json
{ "type": "code", "language": "bash", "filename": "last-failure.log", "code": "FAIL src/auth.test.ts\n  expected 200, got 401" }
```

```json
{ "type": "code", "language": "ts", "filename": "src/auth.ts", "diff": true, "lineNumbers": true, "startLine": 40, "highlightLines": [42],
  "code": "@@ -40,3 +40,3 @@\n export function login(user: User) {\n-  return check(user);\n+  return check(user, { strict: true });\n }" }
```
`diff: true` colors `+`/`-` lines of a unified diff. `lineNumbers` shows a gutter starting at `startLine` (default 1); `highlightLines` (at most 500) uses the same numbering.

## alert

```json
{ "type": "alert", "status": "warning", "message": "Certificate expires in 6 days", "description": "api.internal – renew before 2026-12-16" }
```
Use sparingly, at most one or two per board, at the top.

## gauge

```json
{ "type": "gauge", "items": [
  { "label": "CPU", "value": 72, "unit": "%", "thresholds": [ { "at": 0, "status": "ok" }, { "at": 70, "status": "warning" }, { "at": 90, "status": "error" } ] },
  { "label": "Latency p95", "value": 180, "min": 0, "max": 500, "unit": "ms", "caption": "target < 250 ms" } ] }
```
Up to 6 half-circle gauges. `min` defaults to 0, `max` to 100, and `min` must be below `max`. `thresholds` are in strictly ascending `at` order; the gauge takes the status of the last one at or below the value (written as text under it). Out-of-range values print as is, with the arc clamped.

## log

```json
{ "type": "log", "follow": true, "lines": [
  { "time": "09:12:01", "level": "info", "text": "Server listening on :8080" },
  { "time": "09:12:07", "level": "warn", "text": "Slow query (1.2 s): SELECT * FROM orders" },
  { "time": "09:12:09", "level": "error", "text": "Connection reset by peer" } ] }
```
Oldest first, at most 2000 lines. `level`: `debug` | `info` | `warn` | `error`. `follow: true` keeps the newest line in view unless the user scrolled up. To stream, append with a patch op on `lines` and `keep` the last few hundred.

## kanban

```json
{ "type": "kanban",
  "columns": [ { "id": "todo", "label": "To do" }, { "id": "doing", "label": "In progress", "status": "info" }, { "id": "done", "label": "Done", "status": "ok" } ],
  "items": [
    { "label": "Fix login redirect", "column": "doing", "meta": "Alice", "href": "https://example.com/pr/482" },
    { "label": "Write release notes", "column": "todo", "status": "warning", "description": "due Friday" },
    { "label": "Upgrade Node", "column": "done" } ] }
```
2 to 6 columns with unique slug ids; every item's `column` must be one of them. At most 200 items, read-only. Each column header shows its item count.

## figure

```json
{ "type": "figure", "description": "Unit circle with the vector (0.8, 0.6)",
  "view": { "xMin": -1.5, "xMax": 1.5, "yMin": -1.5, "yMax": 1.5, "grid": true, "axes": true, "equalAspect": true },
  "shapes": [
    { "kind": "circle", "center": [0, 0], "r": 1, "color": 0 },
    { "kind": "vector", "from": [0, 0], "to": [0.8, 0.6], "label": "u", "color": 1 },
    { "kind": "segment", "from": [0.8, 0], "to": [0.8, 0.6], "dashed": true, "color": "unknown" },
    { "kind": "point", "x": 0.8, "y": 0.6, "label": "M" },
    { "kind": "line", "through": [[-1.5, -1], [1.5, 1]], "color": "warning" },
    { "kind": "polygon", "points": [[0, 0], [0.8, 0], [0.8, 0.6]], "fill": true, "color": 3 },
    { "kind": "polyline", "points": [[-1, -1.2], [-0.5, -0.9], [0, -1.1], [0.5, -0.8]], "color": 2 },
    { "kind": "text", "x": -1, "y": 1.3, "text": "cos² + sin² = 1" } ] }
```
Declarative geometry in data coordinates (y up). `view` sets the visible range (`xMin < xMax`, `yMin < yMax`); `equalAspect` keeps circles round. Shapes (at most 200, drawn in order): `point` {x, y}, `segment` / `vector` (arrow) {from, to}, `line` (infinite) {through: two distinct points}, `circle` {center, r}, `polygon` {points ≥ 3, fill}, `polyline` {points 2-2000}, `text` {x, y, text}; most take an optional `label`. `color` is a palette index 0-9 or a status, never a CSS color. At most 10000 polygon/polyline points in total. Set `description` for screen readers.
