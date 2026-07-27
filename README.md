# Cursor Usage

Unofficial Cursor extension: **included + extra + team pool** usage in the status bar (Claude-style progress bars).

Not affiliated with Cursor. Uses undocumented personal APIs that may break.

## Install (local)

```bash
npm install
npm run compile
npm run package
```

In Cursor: **Extensions → … → Install from VSIX…** → `cursor-usage-0.6.0.vsix` → reload.

If an older install shows identifier `abhinavp.cursor-usage`, uninstall that first — publisher is now **`abhinavparhad`** (id `abhinavparhad.cursor-usage`).

Panel: progress meters (included / extra / team), billing cycle start + reset, per-model token % and cost %.

Extension id: `abhinavparhad.cursor-usage`.

## Status bar

| Action | Result |
|--------|--------|
| **Click** | Opens **in-Cursor Usage panel** (models, tokens, recent requests) |
| Hover | Tooltip summary |
| Command `Toggle Status Expand` | Compact ↔ expanded status text |

Panel ranges: **1d · 7d · 30d · MTD · Cycle** (same idea as cursor.com/dashboard/usage).

## Best-practice nags

Runs on **extension start** and every refresh/poll. Scans last **24h** of **all account chats** (usage API), not the open chat only.

Notifies (once per rule per day) when you:

1. Use a **-fast** model variant  
2. Keep **long chats** (≥30 turns or ≥24h)  
3. Use **premium/thinking** models for **short** answers (&lt;800 output tokens)  
4. Run a **high share** of requests on heavy models vs default  

Shown in the Usage panel + optional toasts. All toggles under Settings → `bp*`.  
Not detectable from API (no nags): bulk paste, MCP bloat, `.cursorignore` — still follow those manually.

Command: **Cursor Usage: Check Best Practices**

## Configurable alerts

Settings → **Cursor Usage**:

| Setting | Default | Meaning |
|---------|---------|---------|
| `alertsEnabled` | `true` | Master switch |
| `alertExtraUsd` | `50` | Toast when your extra ≥ $N (`0` = off) |
| `alertTeamPoolPercent` | `80` | Toast when team pool ≥ N% (`0` = off) |
| `alertIncludedExhausted` | `true` | Toast once when included hits $0 |
| `startExpanded` | `false` | Start expanded |
| `lockView` | `false` | Pin view (click won’t toggle) |
| `deltaWindowHours` | `1` | Window for `+$X/h` delta |

Alerts fire **once per day** while a threshold is still crossed (not once forever per cycle). Use **Reset Alert State** then **Refresh** to force them again immediately.

## Spend delta

Samples each refresh. After ~1h of history, compact/expanded can show `+$12.00/h` style deltas.

## Copy for Slack

Command **Cursor Usage: Copy Snapshot** → clipboard plain text.

## How it works

Reads `cursorAuth/accessToken` from Cursor `state.vscdb` (sqlite3 CLI for large DBs), calls `api2.cursor.sh` `GetCurrentPeriodUsage`. Money = Cursor-billed cents.

Plan catalog: edit `media/pricing.json` (or `pricingUrl`).

Token is read in memory only — never written to disk by this extension. Do not commit `state.vscdb`, smoke logs, or `.env` files.

## Dev

```bash
npm test
npm run live-smoke   # uses your real Cursor login; prints live spend — do not paste into issues/PRs
```

## Publish Open VSX

Namespace must match publisher `abhinavparhad`:

```bash
export OVSX_TOKEN=...   # from https://open-vsx.org/user-settings/tokens
npx ovsx create-namespace abhinavparhad -p "$OVSX_TOKEN"
npm run package
npx ovsx publish cursor-usage-0.6.0.vsix -p "$OVSX_TOKEN"
```

## Say hi

Ideas, bugs, or just curious how the spend meters work — ping me on [LinkedIn](https://www.linkedin.com/in/abhinavparhad/). Happy to chat.
