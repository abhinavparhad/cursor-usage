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
- **Recent requests**: event log with model, tokens, cost, and type
- **Best practice findings**: inline warnings for wasteful patterns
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

1. **-fast model variants**: same quality, ~2.5× cost
2. **Long chats**: ≥30 turns or ≥24h (context bloat = wasted tokens)
3. **Expensive models for short answers**: thinking models used for <800 output tokens
4. **Premium-heavy share**: >40% of requests on expensive models when cheaper ones work

Configure or disable individually under `cursorUsage.bp*` settings.

### Background agent cost split

Background agents run autonomously, burning tokens while you're not watching. The panel shows:

> **Background agents**: 12 requests · 4.2m tokens · $8.40 (15% of window cost)

Only appears when you have headless agent activity. Helps you spot runaway agents.

---

## Privacy & security

- Reads your Cursor session token from local `state.vscdb` **in memory only**
- Never writes, stores, or transmits your token
- All API calls go to `api2.cursor.sh` and `cursor.com` (same as Cursor itself)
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

---

## Commands

| Command | Description |
|---------|-------------|
| `Cursor Usage: Open Panel` | Full usage dashboard |
| `Cursor Usage: Refresh` | Fetch latest data now |
| `Cursor Usage: Show Details` | Quick modal summary |
| `Cursor Usage: Copy Snapshot` | Copy spend summary to clipboard |
| `Cursor Usage: Toggle Status Expand` | Switch compact/expanded |
| `Cursor Usage: Check Best Practices` | Run best-practice scan now |
| `Cursor Usage: Reset Alert State` | Clear fired alerts (re-triggers them) |
| `Cursor Usage: Open Dashboard` | Open cursor.com/dashboard |

---

## Install

Search `abhinavparhad.cursor-usage` in Extensions, or install the `.vsix` manually.

## Say hi

Ideas, bugs, or want to contribute? Ping me on [LinkedIn](https://www.linkedin.com/in/abhinavparhad/).
