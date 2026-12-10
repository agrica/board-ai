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
  "owner": "ci-agent",           // optional id of who maintains the card, shown in the footer ("Responsable : …")
  "detail": { "board": "ci-details", "card": "failures" },  // optional drill-down: the card shows "Détails →"
  "group": "pipeline",           // optional: cards of one section sharing a group show as one block of tabs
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
`ordered: true` numbers the items. `href` must be `http(s)://…`, `/path`, `#anchor`, `card:<id>` (scrolls to a card of this board) or `board:<id>` / `board:<id>#<card>` (opens another board, at a card). The same link forms work in kanban items and tree nodes.

## chart

```json
{ "type": "chart", "kind": "line", "x": "day", "unit": "ms",
  "series": [ { "key": "p50", "label": "p50" }, { "key": "p95", "label": "p95" } ],
  "data": [ { "day": "Mon", "p50": 42, "p95": 160 }, { "day": "Tue", "p50": 45, "p95": 171 } ] }
```
`x` and every series `key` must be fields of the `data` rows. `kind`: `line` (trends), `area` (volumes, use `stacked` for parts of a whole), `bar` (comparisons, `stacked` allowed, `horizontal: true` for long labels and rankings), `composed` (bars, lines and areas on one axis), `scatter` (correlation), `radar` (profiles across several criteria), `radialBar`, `pie` and `funnel` (one series), `treemap` and `sunburst` (hierarchies), `sankey` (flows). Use `size: "lg"` and `span` ≥ 6 for readable charts.

Every kind with its data shape:

| kind | rows | series | extra fields |
|---|---|---|---|
| `line`, `area`, `bar` | one per x category | 1-10 values | `stacked`; bar: `horizontal` |
| `composed` | one per x category | 1-10, each with `type` `bar`/`line`/`area` (default line) | `stacked` (each type stacks with its own) |
| `scatter` | one per point, `x` a number | 1-10 y values | `sizeKey`: point size (bubbles) |
| `radar` | one per axis (criterion) | 1-10 shapes | |
| `radialBar`, `pie`, `funnel` | one per item, named by `x` | exactly 1 | funnel: rows in stage order |
| `treemap`, `sunburst` | one per node, named by `x` (unique) | exactly 1, the leaf size | `parentKey`: the parent row's `x`, empty at the top; a parent's size is the sum of its children |
| `sankey` | one per flow, from `x` | exactly 1, the flow value (> 0) | `targetKey` (required): where the flow goes; no cycles |

`annotations` and `yDomain` work on line, area, bar, composed and scatter (`yDomain` also on radialBar: `[0, 100]` makes a full turn 100 %); `zoom` and `stacked` on line, area, bar and composed.

```json
{ "type": "chart", "kind": "composed", "x": "month", "unit": "k€",
  "series": [ { "key": "sales", "label": "Ventes", "type": "bar" }, { "key": "target", "label": "Objectif", "type": "line" } ],
  "data": [ { "month": "Jan", "sales": 120, "target": 110 }, { "month": "Fév", "sales": 98, "target": 115 }, { "month": "Mar", "sales": 140, "target": 120 } ] }
```

```json
{ "type": "chart", "kind": "bar", "horizontal": true, "x": "service",
  "series": [ { "key": "errors", "label": "Erreurs" } ],
  "data": [ { "service": "API facturation", "errors": 42 }, { "service": "Authentification", "errors": 17 }, { "service": "Recherche", "errors": 9 } ] }
```

```json
{ "type": "chart", "kind": "scatter", "x": "latency", "sizeKey": "calls",
  "series": [ { "key": "errors", "label": "Taux d'erreur" } ],
  "data": [ { "latency": 120, "errors": 0.4, "calls": 900 }, { "latency": 340, "errors": 1.8, "calls": 300 }, { "latency": 80, "errors": 0.2, "calls": 1500 } ] }
```

```json
{ "type": "chart", "kind": "radar", "x": "criterion",
  "series": [ { "key": "a", "label": "Option A" }, { "key": "b", "label": "Option B" } ],
  "data": [ { "criterion": "Coût", "a": 4, "b": 2 }, { "criterion": "Délai", "a": 3, "b": 5 }, { "criterion": "Risque", "a": 2, "b": 4 },
            { "criterion": "Qualité", "a": 5, "b": 3 } ] }
```

```json
{ "type": "chart", "kind": "radialBar", "x": "team", "unit": "%", "yDomain": [0, 100],
  "series": [ { "key": "done", "label": "Avancement" } ],
  "data": [ { "team": "Front", "done": 80 }, { "team": "Back", "done": 65 }, { "team": "Data", "done": 40 } ] }
```

```json
{ "type": "chart", "kind": "funnel", "x": "stage",
  "series": [ { "key": "users", "label": "Utilisateurs" } ],
  "data": [ { "stage": "Visite", "users": 1000 }, { "stage": "Inscription", "users": 420 }, { "stage": "Achat", "users": 95 } ] }
```

```json
{ "type": "chart", "kind": "treemap", "x": "name", "parentKey": "parent", "unit": "Go",
  "series": [ { "key": "size", "label": "Taille" } ],
  "data": [ { "name": "src", "parent": "" }, { "name": "components", "parent": "src", "size": 12 }, { "name": "lib", "parent": "src", "size": 8 },
            { "name": "data", "parent": "", "size": 30 }, { "name": "docs", "parent": "", "size": 5 } ] }
```
`sunburst` takes the same rows as `treemap` and draws the levels as rings.

```json
{ "type": "chart", "kind": "sankey", "x": "from", "targetKey": "to", "unit": "€",
  "series": [ { "key": "amount", "label": "Montant" } ],
  "data": [ { "from": "Salaire", "to": "Budget", "amount": 3000 }, { "from": "Budget", "to": "Loyer", "amount": 1100 },
            { "from": "Budget", "to": "Courses", "amount": 600 }, { "from": "Budget", "to": "Épargne", "amount": 1300 } ] }
```

```json
{ "type": "chart", "kind": "line", "x": "t", "unit": "%", "yDomain": [0, 100], "zoom": true,
  "series": [ { "key": "cpu", "label": "CPU" }, { "key": "mem", "label": "Mémoire", "hidden": true } ],
  "annotations": [
    { "kind": "line", "axis": "y", "value": 90, "label": "seuil", "status": "error" },
    { "kind": "line", "axis": "x", "value": "10:05", "label": "déploiement" },
    { "kind": "band", "from": "10:10", "to": "10:20", "label": "incident", "status": "warning" } ],
  "data": [ { "t": "10:00", "cpu": 40, "mem": 61 }, { "t": "10:05", "cpu": 72, "mem": 63 }, { "t": "10:10", "cpu": 95, "mem": 70 },
            { "t": "10:15", "cpu": 91, "mem": 72 }, { "t": "10:20", "cpu": 55, "mem": 66 } ] }
```
Interactivity: the user toggles series (their choice survives live patches); `hidden: true` starts a series switched off. A range slider appears past 60 points or with `zoom: true` (never on a wall). `annotations` (at most 20, on line, area, bar, composed and scatter): `line` at a y value (threshold) or an x category (event), `band` from/to on x (default, a window) or `"axis": "y"` (a value range); y positions are numbers. `yDomain` fixes the y range ([min, max]). Line and area charts with more than ~300 points are thinned for drawing (extremes kept); screen readers get a text summary (min, max, last value per series).

## timeline

```json
{ "type": "timeline", "events": [
  { "time": "2026-12-10T08:02:00Z", "label": "Deploy v2.4.1", "status": "ok" },
  { "time": "2026-12-10T08:15:00Z", "label": "Error spike", "description": "checkout 5xx", "status": "error" } ] }
```
Most recent last. `time` can be free text ("J-3", "Sprint 12").

```json
{ "type": "timeline", "scale": "time", "events": [
  { "time": "2026-12-08T09:00:00Z", "end": "2026-12-09T18:00:00Z", "label": "Build", "lane": "CI", "status": "ok" },
  { "time": "2026-12-09T10:00:00Z", "start": "2026-12-09T10:00:00Z", "end": "2026-12-11T12:00:00Z", "label": "Recette", "lane": "QA", "status": "warning" },
  { "time": "2026-12-11T14:00:00Z", "label": "Mise en prod", "lane": "Ops" } ] }
```
`"scale": "time"` draws the events on a time axis with a live "maintenant" marker: an event with `end` is a bar from `start` (default `time`) to `end`, without `end` a milestone. Every start and end must then be ISO, with start ≤ end. `lane` puts events on named rows (at most 12 lanes); overlapping events in a lane stack. Use `size: "lg"` for many events.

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

```json
{ "type": "figure", "description": "Taux de couverture par pays",
  "view": { "geo": { "projection": "mercator", "region": "europe" } },
  "shapes": [
    { "kind": "region", "iso": "FRA", "color": "ok", "label": "98 %" },
    { "kind": "region", "iso": "DEU", "color": "warning", "label": "81 %" },
    { "kind": "region", "iso": "ESP", "color": 2 },
    { "kind": "point", "x": 2.35, "y": 48.86, "label": "Paris", "color": "info" } ] }
```
Maps: `view.geo` draws country borders (Natural Earth 1:110m) and makes coordinates `[longitude, latitude]` in degrees (point `x` = longitude, `y` = latitude). `projection`: `equirect` or `mercator` (latitudes within ±85). Omit the four bounds to frame `region` (`world`, default, or `europe`), or give all four in degrees. `region` shapes fill a country by ISO 3166-1 alpha-3 code (`FRA`, `DEU`, …) and are only valid with `view.geo`; an unknown code draws nothing.

## prompt

```json
{ "type": "prompt", "question": "Quelle stratégie de **migration** voulez-vous ?",
  "fields": [
    { "id": "strategy", "kind": "choice", "label": "Stratégie", "options": ["Big bang", "Progressive", "Reporter"], "required": true },
    { "id": "targets", "kind": "choice", "label": "Environnements", "options": ["dev", "staging", "prod"], "multiple": true },
    { "id": "backup", "kind": "checkbox", "label": "Sauvegarder avant" },
    { "id": "window", "kind": "number", "label": "Fenêtre (heures)", "min": 1, "max": 12 },
    { "id": "notes", "kind": "text", "label": "Remarques", "max": 500 } ],
  "submitLabel": "Valider" }
```
Asks the user a question in the board: 1 to 10 fields; `choice` needs `options` (2-20, `multiple` for several), `min`/`max` bound a number or a text length, a required `checkbox` must be checked. The user's answer is stored in the card (`state: "answered"`, `answer: { values, at }`) and the form turns read-only; wait for it with `board_await_answer`. Do not write `state` or `answer` yourself (they are dropped with a warning, and a patch setting them is refused). Sending the same question again keeps the answer; to ask again, use a new card id, change the question, or patch `{"content": {"state": null, "answer": null}}`.

## quiz

```json
{ "type": "quiz", "reveal": "one-by-one", "questions": [
  { "id": "q1", "prompt": "Dérivée de $x^2$ ?", "choices": ["$x$", "$2x$", "$x^3/3$"], "answer": "$2x$", "explanation": "$(x^n)' = n x^{n-1}$" },
  { "id": "q2", "prompt": "Que vaut $\\int_0^1 x\\,dx$ ?", "answer": "$\\frac{1}{2}$" } ] }
```
At most 50 questions; markdown and LaTeX in prompts, answers and explanations. With `choices` the answer must be one of them and the user picks before revealing; without, the answer is simply revealed. `reveal`: `all` (default, every question with its own button) or `one-by-one` (one question at a time, with a score).

## tree

```json
{ "type": "tree", "nodes": [
  { "id": "src", "label": "src", "meta": "128 fichiers" },
  { "id": "lib", "parent": "src", "label": "lib", "status": "ok" },
  { "id": "api", "parent": "src", "label": "api", "isOpen": false },
  { "id": "auth", "parent": "api", "label": "auth.ts", "status": "error", "meta": "3 tests en échec", "href": "card:failures" },
  { "id": "users", "parent": "api", "label": "users.ts", "status": "ok" } ] }
```
A hierarchy (files, services, a work breakdown): a flat list where `parent` names another node (it must exist; no cycles), at most 1000 nodes. Roots start open, other nodes closed unless `isOpen: true`; a collapsed node shows the worst status below it ("En dessous : Erreur"). Keyboard: arrows move and open/close, Enter follows `href`.
