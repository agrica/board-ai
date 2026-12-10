# Recipes

Collect with the shell (Bash or PowerShell), then build with one `board_apply` and keep it live with `board_patch_cards`. Always put the command in `source`, and set `staleAfter` on cards you plan to refresh.

## Git repository overview

Data:
- `git rev-parse --abbrev-ref HEAD`, `git status --porcelain` → branch and dirty files
- `git log --since="14 days ago" --pretty=format:"%h|%an|%ad|%s" --date=iso` → recent commits
- `git shortlog -sn --since="30 days ago"` → contributors
- commits per day: `git log --since="14 days ago" --date=short --pretty=format:%ad | sort | uniq -c` (POSIX shell), or in PowerShell `git log --since="14 days ago" --date=short --pretty=format:%ad | Group-Object | Select-Object Name,Count`

Board `repo`, sections `now`, `activity`:
- kpi `branch` (span 3), kpi `dirty-files` (tone warning when > 0), kpi `commits-14d` with sparkline per day, kpi `contributors-30d`
- chart `commits-per-day` (bar, span 8, size lg)
- table `recent-commits` (hash, author, date format date, subject; span 12, density compact)

### Keep it fresh with git hooks

When the user wants the board to follow the repository without asking you each time, suggest the board CLI shipped with board-ai (run it from the board-ai folder, the server must be running for refreshes to land):

```bash
node scripts/board.mjs hook install --dir /path/to/repo --board repo
node scripts/board.mjs hook uninstall --dir /path/to/repo
```

It installs `post-commit`, `post-merge` and `post-checkout` hooks that run `git-refresh`: cards `git-branch` (kpi), `git-status` (status) and `git-commits` (table), creating the board on first run. A hook never fails or slows a git command noticeably (3 s timeout, errors ignored), and an existing shell hook is kept. Use different card ids for your own cards on that board so the hook does not overwrite them. The hook stores the absolute path of the CLI: reinstall it if board-ai moves.

## Project health (Node / TypeScript)

Data: `pnpm test` / `npm test` summary, `pnpm typecheck` error count, `pnpm lint` warnings, `pnpm outdated --format json`, `npm audit --json`.

Board `health`, sections `checks`, `details`:
- status `checks`: Tests / Types / Lint / Audit with ok | warning | error and a one-line detail (span 4)
- kpi per check with the count (span 2 or 3)
- table `outdated` (package, current, wanted, latest)
- code `last-failure` with the first failing test output (language from the tool)

## This machine

### One-off snapshot

Data, by system (only show a value you actually read; leave a measure out rather than guess it):

| measure | Windows (PowerShell) | Linux | macOS |
|---|---|---|---|
| CPU % | `(Get-CimInstance Win32_Processor \| Measure-Object LoadPercentage -Average).Average` | `top -bn1 \| head -5` (100 − `id`) or two reads of `/proc/stat` | `top -l 2 -n 0 \| grep "CPU usage"` (second line) |
| memory | `Get-CimInstance Win32_OperatingSystem` (TotalVisibleMemorySize, FreePhysicalMemory) | `free -m` | `vm_stat` and `sysctl hw.memsize` |
| disks | `Get-PSDrive -PSProvider FileSystem` | `df -h` | `df -h` |
| top processes | `Get-Process \| Sort-Object CPU -Descending \| Select-Object -First 10` | `ps aux --sort=-%cpu \| head` | `ps -Ao pid,pcpu,rss,comm -r \| head` |
| uptime | `(Get-CimInstance Win32_OperatingSystem).LastBootUpTime` | `uptime` | `uptime` |

Board `machine` (the same card ids and types as the live sources example below, so the user can switch it to live metrics without rebuilding):
- gauge `cpu` (one item, CPU %, thresholds warning 80 / error 95)
- gauge `memory` (one item, memory used %, thresholds warning 85)
- gauge, table or status `disks` (used % per disk, status warning ≥ 80, error ≥ 95)
- kpi `uptime`
- table `top-processes` (name, cpu, memory MB)
- metadata `system` (OS, node/pnpm versions)

### Live metrics with sources.json

For values that should stay current without you, the server can refresh cards itself from a `sources.json` file. **Only the user writes this file**: no tool can create or change it, and the server never runs a command from it (fixed readings from the OS, and reads of files inside declared `roots`). If the user wants live metrics, propose the content and let them save it; it lives at `data/sources.json` in the server's working folder by default (or `BOARD_SOURCES`), and the server must be restarted to read it.

The runner only patches cards that already exist, so build the board first with the card types the entries target:

```json
{
  "system": [
    { "board": "machine", "card": "cpu", "metric": "cpu", "every": 10, "warnAt": 80, "errorAt": 95 },
    { "board": "machine", "card": "memory", "metric": "memory", "every": 30, "warnAt": 85 },
    { "board": "machine", "card": "disks", "metric": "disks", "every": 300, "warnAt": 80, "errorAt": 95, "paths": ["C:\\", "D:\\"] },
    { "board": "machine", "card": "uptime", "metric": "uptime", "every": 600 }
  ],
  "roots": ["../my-project"],
  "files": [
    { "board": "health", "card": "coverage", "file": "../my-project/coverage/coverage-summary.json", "parse": "json", "select": "total.lines.pct" },
    { "board": "health", "card": "tests", "file": "../my-project/reports/junit.xml", "parse": "junit" },
    { "board": "health", "card": "server-log", "file": "../my-project/logs/server.log", "parse": "tail", "lines": 200 }
  ]
}
```

- Metrics: `cpu`, `memory`, `disks`, `uptime`, `load` (no load on Windows), `every` 5-3600 s. A metric fills only a `kpi`, `gauge`, `table` or `status` card; any other type (progress, metadata...) shows an error on the card. A kpi card gets the value and a sparkline (`keep`, default 60); a gauge card its first item (one item per disk for `disks`); a table or status card one row or item (one per disk). A gauge needs a numeric reading, so use a kpi, table or status card for `uptime`.
- Every `board`/`card` pair must already exist: an entry whose card is missing only logs an error on the server, with no card to show it.
- Files: `json` (`select` a dotted path), `text`, `tail` (last lines, a log card gets leveled lines), `junit` (kpi, status, table or progress). The value goes to the card's main field unless `into` names another. Paths are relative to `sources.json` and must be inside a root.
- A failing source shows on its card (tone error, French subtitle) and recovers by itself. Do not write values to these cards yourself; change their title, span or section only.

## Follow a long task

When you run a long job for the user (migration, batch, test campaign), keep a board `task` open. Build it once with `board_apply`:
- progress `overall` (span 6) and status `checks` (span 6) for what must stay green
- log `output` (span 12, size lg, `follow: true`, `staleAfter` a bit above your update interval)
- timeline `steps` for the milestones
- alert at the top only when something needs the user

Then at each step one `board_patch_cards` with `expectedVersion` from the previous result:

```json
{"board": "task", "expectedVersion": 12, "patches": [
  {"card": "output", "ops": [{"op": "append", "path": "lines", "keep": 500, "values": [
    {"time": "10:42:07", "level": "info", "text": "Migrated 4000/10000 rows"},
    {"time": "10:42:09", "level": "warn", "text": "Row 4211 skipped: duplicate key"}]}]},
  {"card": "overall", "content": {"items": [{"label": "Rows", "value": 4000, "max": 10000, "valueLabel": "4000 / 10000"}]}},
  {"card": "steps", "ops": [{"op": "append", "path": "events", "values": [{"time": "10:42", "label": "Batch 4 done", "status": "ok"}]}]}]}
```

Send a few lines per call (batch them), not one call per line. When the task ends, set the final tone and drop `staleAfter` (`null`) so the finished board does not turn stale.

## Explain a lesson or a concept

When the user asks to understand something (a theorem, an algorithm, a physics law), a board can hold the explanation next to the conversation. Board `lesson`, sections `idea`, `steps`, `practice`:
- math `key-formula` (span 12): the one formula to remember, with a caption naming it
- figure `picture` (span 6, `equalAspect` for geometry, `description` for screen readers): the drawing that makes it obvious; labels on points and vectors
- markdown `intuition` (span 6): the explanation in a few sentences, with inline math (`$a^2+b^2=c^2$`)
- timeline `derivation` (span 12): one event per step of the reasoning, `time` as "Étape 1", "Étape 2"…, the formula of each step in `description` as plain text
- list or markdown `exercises`: one or two questions to try

```json
{"id": "key-formula", "title": "Pythagore", "span": 12, "content": {"type": "math", "latex": "a^2 + b^2 = c^2", "caption": "Triangle rectangle d'hypoténuse c"}}
{"id": "picture", "title": "Figure", "span": 6, "content": {"type": "figure", "description": "Right triangle with legs 3 and 4",
  "view": {"xMin": -1, "xMax": 5, "yMin": -1, "yMax": 4, "grid": true, "equalAspect": true},
  "shapes": [{"kind": "polygon", "points": [[0, 0], [4, 0], [0, 3]], "fill": true, "color": 0},
             {"kind": "text", "x": 2, "y": -0.5, "text": "a = 4"}, {"kind": "text", "x": -0.7, "y": 1.5, "text": "b = 3"},
             {"kind": "text", "x": 2.3, "y": 1.9, "text": "c = 5"}]}}
```

Write the text in the user's language. Check the page after writing: a LaTeX error only shows on the card. To go step by step, append to `derivation` with an op as you explain instead of sending every step at once.
