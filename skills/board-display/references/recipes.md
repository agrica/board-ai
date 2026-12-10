# Recipes: boards from local sources

Collect with the shell (Bash or PowerShell), then push with one `board_configure` and one `board_put_cards`. Always put the command in `source`.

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

## Project health (Node / TypeScript)

Data: `pnpm test` / `npm test` summary, `pnpm typecheck` error count, `pnpm lint` warnings, `pnpm outdated --format json`, `npm audit --json`.

Board `health`, sections `checks`, `details`:
- status `checks`: Tests / Types / Lint / Audit with ok | warning | error and a one-line detail (span 4)
- kpi per check with the count (span 2 or 3)
- table `outdated` (package, current, wanted, latest)
- code `last-failure` with the first failing test output (language from the tool)

## This machine

Data (PowerShell): `Get-CimInstance Win32_OperatingSystem` (memory), `Get-PSDrive -PSProvider FileSystem` (disks), `Get-Process | Sort-Object CPU -Descending | Select-Object -First 10`.
Data (POSIX): `df -h`, `free -m`, `ps aux --sort=-%cpu | head`.

Board `machine`:
- progress `disks` (value = used %, status warning ≥ 80, error ≥ 95)
- kpi `memory` with unit "%" and status
- table `top-processes` (name, cpu, memory MB)
- metadata `system` (OS, uptime, node/pnpm versions)

## Follow a long task

When you run a long job for the user (migration, batch, test campaign), keep a board `task` open:
- progress `overall` patched as steps complete
- timeline `steps` appended (send the whole `events` array each time)
- status `checks` for the things that must stay green
- alert at the top only if something needs the user
Patch only what changed with `board_patch_card` so the page stays calm.
