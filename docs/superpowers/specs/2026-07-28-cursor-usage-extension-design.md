# Cursor Usage Status Bar Extension — Design

**Date:** 2026-07-28  
**Status:** Draft for review  
**Product:** Publishable Open VSX extension for Cursor  
**Approach:** Greenfield, lean, ultra-functional  
**Build order:** E2E test first, then fill implementation  

---

## 1. Problem

Cursor has no first-party status-bar usage meter for individual plans. Checking remaining included usage means opening [cursor.com/dashboard/usage](https://cursor.com/dashboard/usage). Community extensions exist but vary in auth quality, freshness of endpoints, and how they handle pricing.

We need a small, owned extension that:

1. Shows remaining included usage in the Cursor status bar.
2. Uses Cursor’s own billed amounts (latest pricing baked into their APIs).
3. Keeps plan catalog data in one editable file when Cursor changes plan dollars.
4. Is safe enough to publish (token never leaves machine except to Cursor HTTPS).

---

## 2. Goals / Non-goals

### Goals (v1)

| # | Goal |
|---|------|
| G1 | Status bar shows **this seat’s** included usage (prefer `$X.XX left` from Cursor-reported cents). Works for individual Pro/Pro+/Ultra **and Teams Standard/Premium** seats. |
| G2 | Hover tooltip: used / limit, billing window, on-demand if present, plan catalog hint when mappable. |
| G3 | Click status bar → refresh. Auto-refresh every 5 minutes (configurable). |
| G4 | Zero setup for signed-in Cursor users (read local session; no cookie paste). |
| G5 | Plan dollars live in `pricing.json` (+ optional remote URL). Easy to bump when Cursor changes Pro / Pro+ / Ultra. |
| G6 | Publish to Open VSX as a `.vsix`. |
| G7 | **Prove the happy path with an E2E test before building the rest of the UI/extension shell.** |

### Non-goals (v1)

- Per-model $/MTok calculator or rate-card scraping
- Usage event history / charts / CSV
- Cookie / `WorkosCursorSessionToken` auth
- Enterprise Admin / Analytics API (team spend dashboards)
- Browser companion, side panel dashboards, alerts to Slack
- Telemetry of any kind

---

## 3. Constraints & research summary

- **No official personal usage API.** Enterprise Admin/Analytics APIs require admin keys and are out of scope.
- Community consensus for personal meters:
  - **Auth:** `cursorAuth/accessToken` from Cursor `state.vscdb` via **sql.js** (cross-platform, no native sqlite).
  - **Usage $:** Prefer endpoints that return **already-billed cents**, not local price math.
  - **Modern primary:** `POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage` (Connect-style JSON `{}`, headers `Content-Type: application/json`, `Connect-Protocol-Version: 1`, `Authorization: Bearer <token>`).
  - **Optional merge:** `GET /api/usage/summary` (on-demand / cycle hints).
  - **Legacy fallback:** `GET /auth/usage` (request buckets; still useful for some Enterprise / old shapes).
- Reference implementations: [ClearMeasureLabs/Cursor-Usage-Status](https://github.com/ClearMeasureLabs/Cursor-Usage-Status), [Tendo33/cursor-usage-tracker](https://github.com/Tendo33/cursor-usage-tracker), [dmwyatt unofficial API gist](https://gist.github.com/dmwyatt/1e9359b1862e7cbfe1e754fe4c8db764).
- Official individual catalog (as of 2026-07-28, [Models & Pricing](https://cursor.com/docs/models-and-pricing)): Pro $20 / $20 Other Models; Pro+ $60 / $70; Ultra $200 / $400.
- **Teams:** Same personal endpoints work for a signed-in Teams member ([ClearMeasureLabs](https://github.com/ClearMeasureLabs/Cursor-Usage-Status) treats Pro/Team/Ultra via `GetCurrentPeriodUsage`). Usage is **per seat**, not a shared pool ([Teams usage](https://forum.cursor.com/t/teams-usage-limit/162313)). Seat types: Standard $40/user/mo, Premium $120/user/mo (5× Standard included) — [Teams pricing](https://cursor.com/docs/account/teams/pricing). Exact included dollar amounts may not be published as fixed numbers; **API `planUsage` is source of truth for used/limit**. Catalog JSON stores seat prices; omit or leave null `otherModelsIncludedUsd` when Cursor does not publish a fixed number.
- **Not in v1:** team-wide admin spend (needs Enterprise Admin API + admin key). Extension shows **your** seat only.

**Pricing principle:** Status numbers always come from Cursor APIs. `pricing.json` is catalog only (subscription/seat price + included Other Models USD when known). Do not recompute spend from model rate tables in v1.

---

## 4. Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Cursor Extension Host                                      │
│                                                             │
│  extension.ts                                               │
│    activate → start poll timer → commands                   │
│         │                                                   │
│         ▼                                                   │
│  auth.ts  ──read──▶  state.vscdb (ItemTable)                │
│    key: cursorAuth/accessToken                              │
│         │                                                   │
│         ▼                                                   │
│  api.ts   ──Bearer──▶  api2.cursor.sh                       │
│    1) GetCurrentPeriodUsage  (primary)                      │
│    2) GET /api/usage/summary (optional merge)               │
│    3) GET /auth/usage        (legacy fallback)              │
│         │                                                   │
│         ▼                                                   │
│  merge → UsageSnapshot                                      │
│         │                                                   │
│  pricing.ts ← bundled pricing.json (+ optional pricingUrl)  │
│         │                                                   │
│         ▼                                                   │
│  statusBar.ts → StatusBarItem + MarkdownString tooltip      │
└─────────────────────────────────────────────────────────────┘
```

### Module responsibilities

| File | Responsibility |
|------|----------------|
| `src/auth.ts` | Resolve `state.vscdb` path (win/mac/linux + override setting); read `cursorAuth/accessToken` via sql.js; never persist token. |
| `src/api.ts` | HTTPS calls to configurable `apiBaseUrl`; parse + normalize responses into partial snapshots; no UI. |
| `src/merge.ts` | Pure function: merge partial API results → `UsageSnapshot`. Prefer `planUsage` cents when present. |
| `src/pricing.ts` | Load bundled JSON; optionally fetch `pricingUrl`; map `membershipType` → plan row for tooltip. |
| `src/statusBar.ts` | Render text, color thresholds, tooltip, click → refresh command. |
| `src/extension.ts` | Activate, dispose, commands, timer. |
| `media/pricing.json` | Plan catalog source of truth in-repo. |

**Dependencies:** `sql.js` only (runtime). Dev: TypeScript, `@types/vscode`, `@vscode/test-electron` (or `@vscode/test-cli`), `mocha`/`node:test` as chosen in plan. No axios, no UI framework.

---

## 5. Data model

```ts
/** Normalized view after merge. All money in USD cents integers when known. */
type UsageSnapshot = {
  kind: "cents" | "requests" | "unknown";
  used: number | null;       // cents or request count
  limit: number | null;
  remaining: number | null;  // derived when possible
  onDemandUsedCents: number | null;
  onDemandLimitCents: number | null;
  billingCycleStart: string | null; // ISO
  billingCycleEnd: string | null;
  membershipType: string | null;    // e.g. pro, pro_plus, ultra, enterprise
  fetchedAt: number;                // Date.now()
  stale: boolean;                   // true if serving last-good after error
  source: string[];                 // which endpoints contributed
};

type PlanCatalog = {
  updated: string; // YYYY-MM-DD
  source: string;  // docs URL
  plans: Record<string, {
    priceUsd: number;
    otherModelsIncludedUsd: number;
    label?: string;
  }>;
};
```

### Merge rules (deterministic)

1. If `GetCurrentPeriodUsage` yields usable `planUsage` (used/limit in cents) → `kind = "cents"`. This wins for included quota.
2. Else if `/auth/usage` yields a request bucket with `maxRequestUsage` → `kind = "requests"` (prefer configurable `includedModelKey`, default `gpt-4`).
3. Else → `kind = "unknown"`; status shows error/placeholder.
4. Summary endpoint fills on-demand + cycle dates when primary omits them.
5. On total failure with a previous snapshot → keep previous, set `stale = true`.

---

## 6. Status bar UX

| State | Status text (example) | Color |
|-------|----------------------|--------|
| Cents, healthy | `$(pulse) $12.40 left` | default |
| Cents, ≤20% remaining | same | warning |
| Cents, ≤10% remaining | same | error |
| Requests | `$(pulse) 120 left` | same thresholds |
| Auth missing | `Usage: sign in` | error |
| API error, no cache | `Usage: error` | error |
| Stale | `$(pulse) $12.40 left · stale` | warning |

**Tooltip (Markdown):** used/limit, % used, cycle start→end, on-demand line if enabled, plan catalog line if `membershipType` maps, last refreshed, link to dashboard.

**Commands:**

- `cursorUsage.refresh` — fetch now  
- `cursorUsage.openDashboard` — open `https://cursor.com/dashboard/usage`  

**Settings (`cursorUsage.*`):**

| Key | Default | Purpose |
|-----|---------|---------|
| `pollIntervalSeconds` | `300` | Min 60 |
| `apiBaseUrl` | `https://api2.cursor.sh` | Origin only; all paths under it |
| `stateDbPath` | `""` | Override `state.vscdb` |
| `pricingUrl` | `""` | Optional remote `pricing.json` |
| `warningRemainingPercent` | `20` | |
| `criticalRemainingPercent` | `10` | |
| `includedModelKey` | `gpt-4` | Legacy request bucket |
| `displayFormat` | `remaining` | `remaining` \| `fraction` (`$7.60 / $20.00`) |

---

## 7. Pricing file (easy to change)

Bundled at `media/pricing.json`:

```json
{
  "updated": "2026-07-28",
  "source": "https://cursor.com/docs/models-and-pricing",
  "plans": {
    "pro": { "label": "Pro", "priceUsd": 20, "otherModelsIncludedUsd": 20 },
    "pro_plus": { "label": "Pro+", "priceUsd": 60, "otherModelsIncludedUsd": 70 },
    "ultra": { "label": "Ultra", "priceUsd": 200, "otherModelsIncludedUsd": 400 },
    "teams_standard": { "label": "Teams Standard", "priceUsd": 40, "otherModelsIncludedUsd": null },
    "teams_premium": { "label": "Teams Premium", "priceUsd": 120, "otherModelsIncludedUsd": null }
  }
}
```

`otherModelsIncludedUsd: null` = do not invent a catalog included amount; status bar still shows API `used`/`limit`/`remaining`. Tooltip may show seat price only.

**Update paths when Cursor changes pricing:**

1. Edit `media/pricing.json` → bump extension patch → publish (always works).  
2. Or host the same JSON at a URL and set `cursorUsage.pricingUrl` so users get catalog updates without waiting for marketplace (fetch on activate + once per day; fail soft to bundled).

**Explicitly not in this file:** per-model input/output/cache rates. Those change constantly; Cursor already applies them server-side into cents.

Membership string → key mapping in `pricing.ts` (e.g. `pro`→`pro`, `team`/`teams`→`teams_standard` when seat unknown, `teams_premium` when detectable). Unknown membership → skip catalog line; **still show API usage**.

---

## 8. Security

| Rule | Detail |
|------|--------|
| Token storage | Read from DB each refresh. v1: never write token to `settings.json` or SecretStorage; no manual token paste UI. |
| Network | HTTPS only to `apiBaseUrl` origin. Reject non-HTTPS. |
| Logging | Never log token, cookie, or full DB path with home directory if avoidable; sanitize errors. |
| Permissions | Minimal `package.json` contributes; no `*` URL openers beyond dashboard command. |
| Disclaimer | README: unofficial, undocumented APIs may break; not affiliated with Cursor. |

---

## 9. Build order: E2E first, then the rest

**Principle:** Do not scaffold the full extension UI until one automated E2E (or integration) test proves: token resolve → API → merge → display string.

### Phase 0 — Harness (before feature code)

1. Create minimal package (`package.json`, `tsconfig`, empty `extension.ts` activate).
2. Add test runner (`@vscode/test-electron` **or** plain Node tests for pure modules + one optional extension-host E2E).
3. **First failing E2E** (write test before implementation):

   **`e2e/usage-pipeline.test.ts` (conceptual):**

   - Given a fixture access token **or** mock HTTPS server that speaks the GetCurrentPeriodUsage JSON shape.
   - When `fetchUsageSnapshot(token, apiBaseUrl)` runs.
   - Then merge produces `kind: "cents"`, `remaining` matches fixture, and `formatStatusText(snapshot)` equals expected string (e.g. `$12.40 left`).

   Prefer **mock HTTP server** in CI (no real Cursor credentials in CI). Separate optional **manual/live** script `scripts/live-smoke.ts` that uses the developer’s real `state.vscdb` and prints snapshot (not run in CI).

4. Implement `api.ts` + `merge.ts` + `formatStatusText` until E2E passes.
5. Second test: auth path with a **tiny fixture sqlite** containing `ItemTable` + `cursorAuth/accessToken` → `readAccessToken(path)` returns fixture JWT.

### Phase 1 — Extension shell

6. Wire `statusBar.ts` + `extension.ts` poll/commands to the already-tested pipeline.
7. Unit tests for warning thresholds + displayFormat.
8. Load `pricing.json`; tooltip catalog line unit test.

### Phase 2 — Package & publish

9. README, LICENSE (MIT), `.vscodeignore`.
10. `vsce package` → install VSIX locally → manual smoke on real Cursor.
11. Open VSX publish (`ovsx publish`).

### Definition of done (v1)

- [ ] E2E pipeline test green in CI (mocked API + fixture DB).
- [ ] Live smoke script succeeds on author machine.
- [ ] Status bar correct for cents plan; legacy requests path covered by unit/fixture.
- [ ] `pricing.json` documented; changing plan dollars requires no TypeScript edits.
- [ ] Open VSX release tagged.

---

## 10. API contract (expected shapes — brittle)

Undocumented; treat parsers as defensive.

### GetCurrentPeriodUsage

- `POST {apiBaseUrl}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`
- Body: `{}`
- Headers: `Authorization: Bearer …`, `Content-Type: application/json`, `Connect-Protocol-Version: 1`
- Expect (among other fields) something like `planUsage: { usedCents?, limitCents?, … }` — exact field names verified against live response during Phase 0; parsers use optional chaining and multiple candidate keys if community code shows aliases.

### GET `/api/usage/summary`

- Bearer auth.
- Cycle dates, on-demand used/limit, percent fields when present.

### GET `/auth/usage`

- Bearer auth.
- Map of model key → `{ numRequests, maxRequestUsage, … }`, `startOfMonth`.

If live shapes differ from this doc during implementation, **update this section** in the same PR as the parser — doc stays the contract.

---

## 11. Repo layout

```
cursor-usage/
  package.json
  tsconfig.json
  README.md
  LICENSE
  media/pricing.json
  src/
    extension.ts
    auth.ts
    api.ts
    merge.ts
    pricing.ts
    statusBar.ts
    format.ts          # pure status/tooltip formatters
  src/test/
    suite/
      merge.test.ts
      format.test.ts
      pricing.test.ts
    fixtures/
      state.vscdb      # minimal sqlite
      period-usage.json
  e2e/
    usage-pipeline.test.ts
  scripts/
    live-smoke.ts
  docs/superpowers/specs/
    2026-07-28-cursor-usage-extension-design.md
```

Standalone git repo (keep separate from other product monorepos).

---

## 12. Risks

| Risk | Mitigation |
|------|------------|
| Cursor renames RPC / fields | Thin parsers; E2E fixtures updated; status `Usage: error` not crash. |
| `state.vscdb` locked / huge | sql.js read-only copy-to-temp if needed; document override path. |
| Token expired | Detect 401 → `Usage: sign in`. |
| Plan catalog drifts | `pricingUrl` + README “update pricing.json from docs”. |
| Marketplace distrust of token readers | Clear SECURITY section; open source; no third-party servers. |

---

## 13. Success criteria

A signed-in Pro/Ultra user installs from Open VSX, sees remaining included dollars in the status bar within one poll, can hover for cycle detail, and maintainers update plan prices by editing one JSON file (or remote URL) without touching merge logic.

---

## 14. Next steps after approval

1. User reviews this spec → request changes or approve.  
2. Write implementation plan via writing-plans (Phase 0 E2E first).  
3. Implement Phase 0 → green E2E → Phase 1 → Phase 2.
