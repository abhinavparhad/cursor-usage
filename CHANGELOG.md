# Changelog

## 0.11.5

- Open VSX republish attempt (prior 0.11.3/0.11.4 stuck inactive)

## 0.11.4

- Republish after 0.11.3 landed inactive on Open VSX

## 0.11.3

- Alerts when **you** use fast/max: toast on next poll (not once/day)
- Optional **team** fast/max watch (Admin API key): 1 event page every N minutes (default 10)
- Settings: `bpWarnMax`, `speedModelAlerts`, `adminSpeedModelAlerts`, `adminSpeedAlertIntervalMinutes`
- Marketplace description no longer mentions removed Fast/Max chart

## 0.11.2

- Admin: remove Fast/Max chart (per-user fan-out hit Admin API rate limits; no accurate low-call alternative yet)
- Admin: cache until manual Refresh (no 30m TTL)
- User drill-down: max 5 event pages to stay under rate limits

## 0.11.1

- Admin Fast/Max: exact for top 12 cycle spenders (per-user events, concurrency 3, 30m cache) — not team sample
- Shows total + F/M split; `~` if a user hit the page cap; Week/2w/Month still slice in memory

## 0.11.0

- Admin: much faster — spend paints first; spend+events fetch in parallel; one wide event fetch (30m cache); Week/2w/Month/Cycle filter in memory
- Admin: drop full-team daily-usage dump on user click; per-user events cached; search client-side + sticky across re-renders
- Admin: clearer labels (sample size, cache age); spend pageSize 100
- Docs: Admin mode in README

## 0.10.3

- Fast/Max by user: no extra API calls — derived from team event sample (`userEmail` on events)
- Removed slow per-user background fetches that hung the panel

## 0.10.2

- Fix admin panel hang: Fast/Max chart loads in background; no full-screen reload on every click
- Cap team/user event pages so first paint stays snappy

## 0.10.1

- Admin: **Fast / Max by user** chart + table (top spenders, stacked fast/max/other spend)
- Admin chat×model Top pairs: resolve chat **titles** when present in local Cursor DB; show request counts; hover shows conversation id
- Note: Admin API has no teammate chat titles — IDs only for other users' chats

## 0.10.0

- **Admin mode**: Team Admin API key in Secret Storage; leaderboard (`/teams/spend`), user drill-down charts (chat / model / chat×model), team pulse, model mix, on-demand alert banner, CSV export
- Commands: Open Admin Panel, Set/Clear Admin API Key; **Admin** button on personal usage panel
- Setting `cursorUsage.adminAlertOndemandUsd` (default 100)

## 0.9.8

- **By chat×model** view: lines are chat+model pairs (see which chat×model drove a spike)
- Clarifies API `default` model is shown as `auto`

## 0.9.7

- Chat/Model spend chart: **By chat** / **By model** toggle — same date axis, lines show which model drives cost spikes

## 0.9.6

- Chat spend: multi-line chart (top chats vs date) instead of stacked bars — “Other” no longer flattens the view
- Hover dots for per-day chat cost; ranking table unchanged

## 0.9.5

- Chat spend chart: X = date (like Daily spend), Y = cost, stacked bars colored by chat title
- Legend maps colors → chat; remainder rolled into "Other chats"

## 0.9.4

- Chat spend is its own chart card (same Week / 2 weeks / Month / Cycle filters as Daily spend)
- Vertical bar chart for chats with $/req + avg, matching Daily spend layout

## 0.9.3

- Per-chat chart/table show Cursor chat titles (from local conversation-search.db), not just IDs
- Daily "Top chat" column uses the same titles

## 0.9.2

- Per-chat cost chart + table (top chats by usage value); daily table shows top chat that day
- Chart event cache: one wide fetch covers Week/2w/Month/Cycle; filter switches slice in memory
- Refresh button on spend charts to re-fetch; cache kept until you refresh

## 0.9.1

- Daily spend loads asynchronously so the rest of the panel stays fast
- Chart filters: Week / 2 weeks / Month / Cycle (independent of models range)
- Day-by-day bar chart + table (spend, reqs, $/req); hot days highlighted
- Anomalies list each issue first, then Best practice under it

## 0.9.0

- Daily spend chart: spend area, $/req line, average dashed line (last 30 days / range)
- Anomalies section replaces Best practice nags; best practices nested under Anomalies

## 0.8.0

- Redesigned panel: hero "Extra cost this cycle" card shows your real bill at a glance
- Previous cycle comparison: fetches last cycle's on-demand total for context
- Usage activity card: window + cycle gross (clearly labeled "not what gets billed")
- Status bar simplified: shows "$0 extra" or "+$X billed" instead of confusing past-included
- Tooltip rewritten: leads with "Extra bill this cycle" as hero metric
- Removed "Your usage past included" from all surfaces (was confusing duplicate of bonus)
- Glance section trimmed to essentials (billing order, delta, cycle dates)

## 0.7.1

- Session cost visible in status-bar tooltip and panel header (plus $5 toasts)
- Panel visual polish: frosted cards, clearer typography, press feedback
- Personal on-demand from USAGE_BASED events when Cursor omits individualUsed
- Clearer billing copy; remove em dashes from user-facing text
- Fix broken on-demand / team-pool alert message punctuation

## 0.7.0

- Session cost: toast every $5 spent since opening Cursor
- Background agent cost split: panel shows how much background agents consumed

## 0.6.9

- Show your seat spend past included (plan total − $20 pool) and billable on-demand from USAGE_BASED events — separate from shared team pool

## 0.6.8

- Fix: stop showing shared team pool as “Your on-demand” (every teammate saw the same $). Personal on-demand only when Cursor sends individualUsed.

## 0.6.7

- Drop “unofficial” from marketplace description, panel, and tooltip (keep “Not affiliated with Cursor” in README)

## 0.6.6

- Status bar: after included API pool is empty, bar tracks team pool (not a fake-full bar); yellow while team pool healthy, red only when team pool is hot

## 0.6.5

- Clearer At a glance: how included → bonus → on-demand works; rename included bar to API pool

## 0.6.4

- Clarify panel: spend = billing cycle; models/events = range chips (default Cycle)
- Clearer included-allowance copy (API plan pool, not seat price)

## 0.6.3

- Slim VSIX ~4.3 MB → ~0.4 MB (ship only sql.js wasm runtime; same features)

## 0.6.2

- Fix marketplace icon white corner triangles (full-bleed opaque square)

## 0.6.1

- Marketplace icon (256×256 usage-meter mark)
- README install via Extensions only (no npm/local install steps)
- Maintainer build/publish notes moved out of marketplace README

## 0.6.0

- Spend alerts + best-practice nags (sticky modals, once per UTC day)
- Usage panel: meters, models, recent requests, billing cycle
- Status bar progress meters
