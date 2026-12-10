---
name: board-display
description: Build and update a live local information board (KPIs, tables, statuses, charts, notes) with the board-ai MCP tools. Use when the user wants to see information visually, follow a task or a system over time, or asks for a board, dashboard, wall or overview.
---

# Board display

The board-ai server shows boards in the user's browser; the tools return each board's URL, so use that rather than guessing one. Every tool call is pushed live: the page updates in place, nothing to reload. Everything stays on the user's machine (one JSON file per board).

## Workflow

1. **Gather the facts first**, locally: run the commands, read the files, query what the user named. Put real values on the board, never placeholders. Write `source` on each card (the command, file or URL the data came from).
2. **Shape the board**: `board_configure` with a title, a one-line subtitle and 2–5 sections ordered by importance.
3. **Fill it in one call**: `board_put_cards` with all cards. Give each card a stable, meaningful id (`build-status`, `open-prs`), because ids are how you update it later.
4. **Show it**: give the user the board URL (`board_configure` returns it). If a browser tool is available, open it and check the result.
5. **Keep it live**: when a value changes, `board_patch_card` the field (a KPI value, a status, table rows) instead of rebuilding. `board_put_cards` with an existing id replaces that card in place.

Read an existing board with `board_get` before editing one you did not build in this session.

## Layout rules

- With the default 12 columns, `span`: KPI 3 (four per row), status/list/progress 4–6, table and chart 6–12, markdown notes 4–12. A card without `span` takes 4. If you set `columns` with `board_configure`, scale spans to it.
- The top of the board answers "is everything OK?": KPIs and statuses first, details (tables, logs, code) lower.
- One idea per card, a short title (2–5 words) and an optional subtitle for scope or period ("last 7 days").
- Use `tone` for the overall state of a card (success, warning, error) and `status` inside content for each item. Keep `neutral` for plain information: color must mean something.
- Dense records go in a `table`, not in many cards. More than ~12 cards on one board: split into sections or a second board.
- `size`: `sm` / `md` / `lg` sets the height of charts and long content.

## Card types (content.type)

| type | for | key fields |
|---|---|---|
| `kpi` | one figure | `value`, `unit`, `caption`, `delta` {value, direction, sentiment}, `status`, `sparkline` |
| `status` | health of several things | `items`: {label, status, detail, updatedAt} |
| `progress` | completion, quotas | `items`: {label, value, max, status, valueLabel} |
| `table` | records | `columns`: {key, header, align, format}, `rows` |
| `list` | short items, links | `items`: {label, description, meta, status, href} |
| `chart` | trends, comparisons | `kind` line/area/bar/pie, `x`, `series`, `data`, `stacked`, `unit` |
| `timeline` | events in time | `events`: {time, label, description, status} |
| `metadata` | key/value facts | `items`: {label, value}, `columns` |
| `markdown` | notes, explanations | `markdown` |
| `code` | snippets, logs | `code`, `language`, `filename` |
| `alert` | one message to notice | `status` info/success/warning/error, `message`, `description` |

`status` values: `ok`, `warning`, `error`, `info`, `unknown`.

Full schemas with a JSON example of each type: [references/card-types.md](references/card-types.md).
Ready-made boards built from local sources (git repo, project health, machine, test run): [references/recipes.md](references/recipes.md).

## Limits

The server rejects a call that breaks one of these, with an error saying which.

- Ids (boards, cards, sections): lowercase `^[a-z0-9][a-z0-9_-]{0,63}---
name: board-display
description: Build and update a live local information board (KPIs, tables, statuses, charts, notes) with the board-ai MCP tools. Use when the user wants to see information visually, follow a task or a system over time, or asks for a board, dashboard, wall or overview.
---

# Board display

The board-ai server shows boards in the user's browser; the tools return each board's URL, so use that rather than guessing one. Every tool call is pushed live: the page updates in place, nothing to reload. Everything stays on the user's machine (one JSON file per board).

## Workflow

1. **Gather the facts first**, locally: run the commands, read the files, query what the user named. Put real values on the board, never placeholders. Write `source` on each card (the command, file or URL the data came from).
2. **Shape the board**: `board_configure` with a title, a one-line subtitle and 2–5 sections ordered by importance.
3. **Fill it in one call**: `board_put_cards` with all cards. Give each card a stable, meaningful id (`build-status`, `open-prs`), because ids are how you update it later.
4. **Show it**: give the user the board URL (`board_configure` returns it). If a browser tool is available, open it and check the result.
5. **Keep it live**: when a value changes, `board_patch_card` the field (a KPI value, a status, table rows) instead of rebuilding. `board_put_cards` with an existing id replaces that card in place.

Read an existing board with `board_get` before editing one you did not build in this session.

## Layout rules

- With the default 12 columns, `span`: KPI 3 (four per row), status/list/progress 4–6, table and chart 6–12, markdown notes 4–12. A card without `span` takes 4. If you set `columns` with `board_configure`, scale spans to it.
- The top of the board answers "is everything OK?": KPIs and statuses first, details (tables, logs, code) lower.
- One idea per card, a short title (2–5 words) and an optional subtitle for scope or period ("last 7 days").
- Use `tone` for the overall state of a card (success, warning, error) and `status` inside content for each item. Keep `neutral` for plain information: color must mean something.
- Dense records go in a `table`, not in many cards. More than ~12 cards on one board: split into sections or a second board.
- `size`: `sm` / `md` / `lg` sets the height of charts and long content.

## Card types (content.type)

| type | for | key fields |
|---|---|---|
| `kpi` | one figure | `value`, `unit`, `caption`, `delta` {value, direction, sentiment}, `status`, `sparkline` |
| `status` | health of several things | `items`: {label, status, detail, updatedAt} |
| `progress` | completion, quotas | `items`: {label, value, max, status, valueLabel} |
| `table` | records | `columns`: {key, header, align, format}, `rows` |
| `list` | short items, links | `items`: {label, description, meta, status, href} |
| `chart` | trends, comparisons | `kind` line/area/bar/pie, `x`, `series`, `data`, `stacked`, `unit` |
| `timeline` | events in time | `events`: {time, label, description, status} |
| `metadata` | key/value facts | `items`: {label, value}, `columns` |
| `markdown` | notes, explanations | `markdown` |
| `code` | snippets, logs | `code`, `language`, `filename` |
| `alert` | one message to notice | `status` info/success/warning/error, `message`, `description` |

`status` values: `ok`, `warning`, `error`, `info`, `unknown`.

Full schemas with a JSON example of each type: [references/card-types.md](references/card-types.md).
; card and section ids unique in a board.
- Per board: 200 cards, 30 sections. Per `board_put_cards` call: 50 cards.
- `table`: 20 columns, 1000 rows. `chart`: 10 series, 2000 data points. `list` / `status` / `timeline`: 200 items. `progress`: 50 items.
- List item `href`: `http(s)://…`, `/path` or `#anchor`.

## Pitfalls

- A card's `section` must be declared first with `board_configure` (the error lists the known sections).
- `board_configure` with `sections` replaces the whole list: send every section you want to keep.
- `board_patch_card` merges content one level deep and replaces arrays: send the whole `rows` / `items` / `data` array when you change it.
- To remove a field with `board_patch_card`, send `null`: on `subtitle`, `section`, `tone` or `source`, or on a top-level content key. Omitting a field keeps it.
- Unknown fields are rejected, not ignored (the error names them): check the spelling against the table above before retrying.
- `board_clear` and `board_remove_cards` need the board id explicitly; there is no default board for destructive calls.
- Chart `data` rows must hold the `x` field and every series key: `{"day": "Mon", "errors": 3}` with `x: "day"`, `series: [{"key": "errors"}]`. A `pie` takes exactly one series.
- Numbers stay numbers in `table` rows (`format: "number"` / `"percent"` formats them); `percent` expects 0.42 for 42 %.
- Do not delete or clear a board the user did not ask you to remove.
