# Changelog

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
