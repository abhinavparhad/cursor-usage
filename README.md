# Cursor Usage

Know exactly what you're spending in Cursor, in real time, right in the editor.

**Not affiliated with Cursor.** Uses undocumented personal APIs that may change.

---

## At a glance

| What | How |
|------|-----|
| Click status bar | Opens the full Usage panel |
| Hover status bar | Quick spend summary |
| Command palette | `Cursor Usage: Refresh`, `Open Panel`, `Copy Snapshot`, etc. |

---

## Features

### Status bar spend meter

Always visible. Shows your included allowance, personal on-demand, or team pool, whichever matters most right now.

- Compact or expanded mode (click to toggle, or set `startExpanded`)
- Color-coded: green → yellow → red as you approach limits
- Hourly spend delta (e.g. "+$3/h")

### Usage panel

Full breakdown in one view. Open via status bar click or command palette.

- **Included allowance**: how much of your plan credits are left
- **Your on-demand**: personal charges beyond the plan (the real bill)
- **Free bonus**: promotional credits from Cursor/providers (not billed)
- **Team pool (shared)**: your team's combined on-demand budget
- **Model usage %**: Auto vs API model bucket consumption
- **Your models table**: per-model tokens, cost, and percentage (your seat only, not team-wide)
- **Background agent split**: see how much background agents consumed vs interactive use
- **Daily spend chart**: spend over time with $/req and average lines
- **Recent requests**: event log with model, tokens, cost, and type
- **Anomalies**: best-practice warnings for wasteful patterns (nested under Anomalies)
- **Range selector**: 1d · 7d · 30d · MTD · Cycle

### Session cost tracking

Toast notification every **$5** spent since you opened Cursor.

No popups or modals. Just a brief toast so you stay aware of your session burn rate without interruption.

### Spend alerts

Fires once per day per condition (not spammy). Modal dialog so you don't miss it.

| Condition | Default | Setting |
|-----------|---------|---------|
| Included allowance exhausted | On | `alertIncludedExhausted` |
| Personal on-demand ≥ $N | $50 | `alertExtraUsd` |
| Team pool ≥ N% | 80% | `alertTeamPoolPercent` |

### Best-practice nags

Scans the last 24h of **all account usage** (not just the open chat). Flags:

1. **-fast model variants**: same quality, ~2.5× cost — also toasts **as soon as** a new fast request appears (each poll)
2. **-max model variants**: expensive escalations — same ASAP toast
3. **Long chats**: ≥30 turns or ≥24h (context bloat = wasted tokens)
4. **Expensive models for short answers**: thinking models used for <800 output tokens
5. **Premium-heavy share**: >40% of requests on expensive models when cheaper ones work

**Team (Admin key):** with `adminSpeedModelAlerts` (default on), checks 1 page of team events every `adminSpeedAlertIntervalMinutes` (default 10) and toasts when a teammate uses fast/max. Disable or raise the interval if you hit rate limits.

Configure under `cursorUsage.bp*` / `speedModelAlerts` / `adminSpeed*`.

### Background agent cost split

Background agents run autonomously, burning tokens while you're not watching. The panel shows:

> **Background agents**: 12 requests · 4.2m tokens · $8.40 (15% of window cost)

Only appears when you have headless agent activity. Helps you spot runaway agents.

### Admin mode (Team Admin API)

Optional team view for leads who have a Cursor **Team Admin API** key.

- Leaderboard from live `/teams/spend` (cycle included + on-demand)
- Model mix from a capped team event sample (labeled; not a full dump)
- Click a user for drill-down charts (cached until Refresh; Week/2w/Month/Cycle slice in memory)
- Admin data cached until you hit **Refresh** (avoids Admin API rate limits)
- Key in **Secret Storage** only — never in settings files

Commands: `Open Admin Panel`, `Set Admin API Key`, `Clear Admin API Key`. Setting: `adminAlertOndemandUsd`.

---

## Privacy & security

- Reads your Cursor session token from local `state.vscdb` **in memory only**
- Optional Team Admin API key in VS Code/Cursor **Secret Storage** only
- Never writes, stores, or transmits secrets to third parties
- Personal APIs → `api2.cursor.sh`; Admin APIs → `api.cursor.com`
- No telemetry, no analytics, no third-party services

---

## Settings

All under `cursorUsage.*` in VS Code/Cursor settings.

| Setting | Default | Description |
|---------|---------|-------------|
| `pollIntervalSeconds` | 300 | How often to refresh (min 60s) |
| `displayFormat` | remaining | `remaining` or `fraction` |
| `startExpanded` | false | Show expanded status bar by default |
| `lockView` | false | Prevent toggle between compact/expanded |
| `alertsEnabled` | true | Master switch for spend alerts |
| `alertExtraUsd` | 50 | On-demand threshold for alert |
| `alertTeamPoolPercent` | 80 | Team pool % threshold |
| `bestPracticesEnabled` | true | Enable best-practice scanning |
| `bpLookbackHours` | 24 | Hours of history to scan |
| `deltaWindowHours` | 1 | Window for hourly spend delta |
| `adminAlertOndemandUsd` | 100 | Admin: highlight teammates at this on-demand $ |

---

## Commands

| Command | Description |
|---------|-------------|
| `Cursor Usage: Open Panel` | Full usage dashboard |
| `Cursor Usage: Open Admin Panel` | Team leaderboard (Admin API key) |
| `Cursor Usage: Set Admin API Key` | Store Team Admin key in Secret Storage |
| `Cursor Usage: Clear Admin API Key` | Remove stored Admin key |
| `Cursor Usage: Refresh` | Fetch latest data now |
| `Cursor Usage: Show Details` | Quick modal summary |
| `Cursor Usage: Copy Snapshot` | Copy spend summary to clipboard |
| `Cursor Usage: Toggle Status Expand` | Switch compact/expanded |
| `Cursor Usage: Check Anomalies` | Run anomaly / best-practice scan now |
| `Cursor Usage: Reset Alert State` | Clear fired alerts (re-triggers them) |
| `Cursor Usage: Open Dashboard` | Open cursor.com/dashboard |

---

## Install

Search `abhinavparhad.cursor-usage` in Extensions, or install the `.vsix` manually.

## Say hi

Ideas, bugs, or want to contribute? Ping me on [LinkedIn](https://www.linkedin.com/in/abhinavparhad/).
