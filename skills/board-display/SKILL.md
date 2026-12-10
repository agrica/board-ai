---
name: board-display
description: Build and update a live local information board (KPIs, tables, statuses, charts, logs, gauges, kanban, math, figures) with the board-ai MCP tools. Use when the user wants to see information visually, follow a task or a system over time, have something explained with formulas and diagrams, or asks for a board, dashboard, wall or overview.
---

# Board display

The board-ai server shows boards in the user's browser; write results carry each board's URL, so use it rather than guessing one. Every write is pushed live: the page updates in place. Everything stays on the user's machine (one JSON file per board, previous versions in a local history).

## Tools

| tool | use it to |
|---|---|
| `board_apply` | **Default to create or rebuild a board**: title, subtitle, sections and every card in one atomic call. Listed cards come first in that order; unlisted cards stay after them unless `prune: true` (opt-in) removes them. Board id required. |
| `board_patch_cards` | **Default for live updates**: several cards in one write. Envelope fields, a shallow `content` merge, and `ops` to edit arrays in place. One invalid patch writes nothing. |
| `board_patch_card` | Same as above for one card. |
| `board_put_cards` | Add or replace up to 50 whole cards by id, keeping their position. |
| `board_get` | Read a board. `summary` (default) lists cards without content; add `cards: [...]` for some full cards, or `mode: "full"`. |
| `board_configure` | Change settings only (title, subtitle, columns, sections). |
| `board_move_cards`, `board_remove_cards`, `board_clear`, `board_delete` | Reorder, remove, empty, delete. Destructive ones need the board id. `board_delete` with `purge: true` also erases the board's saved versions (only when the user asks). |
| `board_history` / `board_restore` | List saved versions (`limit`, default 20, up to 100 kept); put one back (also after a delete, or on a file broken by hand). A restore is itself undoable. |

Write results are compact: `{board, url, version, changed, removed?, cardCount, warnings?}`. Read `warnings` (e.g. cards moved to the top group because their section disappeared). A write that changes nothing keeps the same `version` and adds no history entry.

**expectedVersion**: pass the `version` from your last result or `board_get` when the board may change behind you on the cards you edit (the user, a git hook, another agent). On mismatch nothing is written; `board_get` again and redo the change. `0` means "the board must not exist yet". Do not pass it on a board fed by `sources.json`: every refresh (as often as every 5 s) bumps the version, so your write would conflict every time, although the feed only rewrites its own cards.

## Workflow

1. **Gather facts first**, locally: run the commands, read the files. Real values only, never placeholders. Put the command, file or URL in `source`.
2. **Build in one call**: `board_apply` with 2-5 sections ordered by importance and all cards. Stable, meaningful card ids (`build-status`, `open-prs`): ids are how you update later.
3. **Show it**: give the user the URL. Open it with a browser tool if you have one and check the result (formula and figure errors only show there). For a screen on the wall, add `?wall=1`.
4. **Keep it live**: `board_patch_cards` with only what changed. Append to logs, timelines, sparklines and tables with `ops` instead of resending arrays.
5. **Board you did not build in this session**: `board_get` (summary) first, then fetch only the cards you will edit.

## Patch ops

`"ops": [{"op": "append"|"prepend"|"upsert"|"remove", "path": "<array field>", "values": [...], "key"?: "<field>", "keep"?: N}]`

- `path` is a top-level array of the card's content: `rows`, `items`, `events`, `data`, `sparkline`, `lines`, `shapes`, `columns`...
- `append`/`prepend` + `keep`: rolling window (keep the last/first N).
- `upsert` needs `key`: replaces the element with the same key, else appends. `remove` drops elements equal to `values`, or whose `key` is in `values`.
- Ops run after the `content` merge, in order. `null` on an optional field or content key removes it.

```json
{"board": "deploy", "patches": [
  {"card": "build-log", "ops": [{"op": "append", "path": "lines", "values": [{"level": "info", "text": "step 3/5 done"}], "keep": 300}]},
  {"card": "progress", "content": {"items": [{"label": "Steps", "value": 3, "max": 5}]}},
  {"card": "services", "ops": [{"op": "upsert", "path": "rows", "key": "name", "values": [{"name": "api", "state": "ok"}]}]}]}
```

## Layout rules

- 12 columns by default. `span`: kpi 3, status/list/progress/gauge 4-6, table/chart/log/kanban 6-12, markdown/math/figure 4-12. Default 4.
- The top answers "is everything OK?": kpis, statuses, gauges first; details (tables, logs, code) lower.
- One idea per card, 2-5 word title, optional subtitle for scope ("last 7 days").
- `tone` = the card's overall state; `status` inside content = per item. `neutral` for plain information: color must mean something.
- Dense records in a `table`, not many cards. More than ~12 cards: sections or a second board.
- `size` sm/md/lg sets the height of charts and long content.
- `staleAfter` (seconds, 10-2592000) on every live card: past it the card shows "Périmé depuis …" and turns warning, so a forgotten refresh is visible. Resending an unchanged card that carries `staleAfter` counts as a refresh.

## Card types (content.type)

| type | for | key fields |
|---|---|---|
| `kpi` | one figure | `value`, `unit`, `caption`, `delta` {value, direction, sentiment}, `status`, `sparkline` |
| `gauge` | 1-6 bounded measures | `items`: {label, value, min, max, unit, thresholds [{at, status}], caption} |
| `status` | health of several things | `items`: {label, status, detail, updatedAt} |
| `progress` | completion, quotas | `items`: {label, value, max, status, valueLabel} |
| `table` | records | `columns`: {key, header, align, format}, `rows`, `density` |
| `list` | short items, links | `items`: {label, description, meta, status, href}, `ordered` |
| `kanban` | work items by stage | `columns` (2-6): {id, label, status}, `items`: {label, column, description, meta, status, href} |
| `chart` | trends, comparisons | `kind` line/area/bar/pie, `x`, `series`, `data`, `stacked`, `unit` |
| `timeline` | events, steps | `events`: {time, label, description, status} |
| `log` | streaming output | `lines`: {text, level debug/info/warn/error, time}, `follow` |
| `metadata` | key/value facts | `items`: {label, value}, `columns` |
| `markdown` | notes, explanations | `markdown` (GFM, math with `$…$` / `$$…$$`) |
| `math` | one featured formula | `latex` (no `$`), `caption` |
| `figure` | geometry, diagrams | `view` {xMin, xMax, yMin, yMax, grid, axes, equalAspect}, `shapes`, `description` |
| `code` | snippets, diffs | `code`, `language`, `filename`, `diff`, `lineNumbers`, `startLine`, `highlightLines` |
| `alert` | one message to notice | `status` info/success/warning/error, `message`, `description` |

`status` values: `ok`, `warning`, `error`, `info`, `unknown`.

Full schemas with a JSON example of each type: [references/card-types.md](references/card-types.md).
Ready-made boards (git repo, project health, machine, test run, long task, lesson): [references/recipes.md](references/recipes.md).

## Limits

The server rejects a call that breaks one, with an error saying which.

- Ids (boards, cards, sections, kanban columns): `^[a-z0-9][a-z0-9_-]{0,63}$`; unique within their board or card.
- Per board: 200 cards, 30 sections. `board_apply`: 200 cards; `board_put_cards`: 50; `board_patch_cards`: 50 patches, 50 ops each, 2000 values per op.
- `table` 20 columns / 1000 rows; `chart` 10 series / 2000 points; `list`/`status`/`timeline`/`kanban` 200 items; `progress` 50; `gauge` 6; `log` 2000 lines; `figure` 200 shapes, 10000 polygon/polyline points; `math` 5000 chars.
- `href`: `http(s)://…`, `/path` or `#anchor`.

## Pitfalls

- A card's `section` must exist: declare it in the same `board_apply` or with `board_configure`. Giving `sections` replaces the whole list.
- A `content` merge replaces arrays: use `ops` to change one element; resend a whole array only to replace it.
- Unknown fields are rejected, not ignored (the error names them), in cards and in the top-level tool arguments alike. The card type cannot be changed by a patch.
- `board_apply` without `prune` keeps unlisted cards; with `prune` it deletes them. Do not prune, clear or delete a board the user did not ask you to rebuild.
- Chart `data` rows hold `x` and every series key; a `pie` takes one series. Table numbers stay numbers; `percent` expects 0.42 for 42 %.
- LaTeX in JSON: escape every backslash (`"\\frac{a}{b}"`). In markdown, math needs `$…$`; a literal dollar is `\\$` in JSON. A KaTeX error does not fail the call: look at the card.
- `gauge` thresholds are strictly ascending; `min` < `max` (defaults 0 and 100).
- A `kanban` item's `column` must be an existing column id, also after a patch that removes a column.
- `figure`: `y` points up; colors are a palette index 0-9 or a status, never a CSS color; a `line` needs two distinct points.
- Cards fed by the user's `sources.json` (system metrics, files) are rewritten by the server: change their layout, not their values.
