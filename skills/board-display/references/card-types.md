# Card types

Every card has the same envelope, then a `content` object whose `type` picks the renderer.

```jsonc
{
  "id": "build-status",          // stable slug, reuse it to update the card
  "title": "Build",              // 2-5 words
  "subtitle": "main branch",     // optional
  "section": "health",           // optional, declared with board_configure
  "span": 4,                     // 1 to the board's columns (12 by default), default 4
  "size": "md",                  // sm | md | lg height hint, default md
  "tone": "success",             // optional: neutral | info | success | warning | error
  "source": "pnpm test",         // optional provenance, shown in the footer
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
GitHub-flavored markdown: headings, lists, tables, code, links.

## code

```json
{ "type": "code", "language": "bash", "filename": "last-failure.log", "code": "FAIL src/auth.test.ts\n  expected 200, got 401" }
```

## alert

```json
{ "type": "alert", "status": "warning", "message": "Certificate expires in 6 days", "description": "api.internal – renew before 2026-12-16" }
```
Use sparingly, at most one or two per board, at the top.
