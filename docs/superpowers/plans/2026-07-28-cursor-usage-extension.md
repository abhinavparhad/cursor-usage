# Cursor Usage Status Bar — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a lean Open VSX Cursor extension that shows this seat’s remaining included usage in the status bar, with plan catalog in editable `pricing.json`.

**Architecture:** Read `cursorAuth/accessToken` from local `state.vscdb` (sql.js) → call `api2.cursor.sh` (`GetCurrentPeriodUsage` primary, summary + `/auth/usage` fallback) → merge to `UsageSnapshot` → status bar. Money comes from Cursor-billed cents; `pricing.json` is catalog only.

**Tech Stack:** TypeScript, VS Code Extension API (`engines.vscode` ^1.85), `sql.js`, Node built-in `https`/`http`, `node:test` + `tsx` for tests. No axios, no UI framework.

**Spec:** `docs/superpowers/specs/2026-07-28-cursor-usage-extension-design.md`

## Global Constraints

- Runtime dependency: **only** `sql.js`. No axios/fetch wrappers.
- Token: read from DB each refresh; never write to settings/SecretStorage; never log token.
- HTTPS only to configurable `apiBaseUrl` origin (default `https://api2.cursor.sh`).
- Status numbers from API cents/requests only — never recompute from model $/MTok tables.
- Teams seats supported (same endpoints); no Enterprise Admin API / team-wide spend.
- Build order: **E2E pipeline test green before status-bar shell**.
- Publisher placeholder: `abhinavp` (change before Open VSX publish if needed).
- License: MIT. Unofficial; not affiliated with Cursor.

---

## File structure

| Path | Responsibility |
|------|----------------|
| `package.json` | Extension manifest, scripts, deps |
| `tsconfig.json` | Compile `src` → `out` |
| `media/pricing.json` | Plan/seat catalog |
| `src/types.ts` | `UsageSnapshot`, partials, `PlanCatalog` |
| `src/format.ts` | Pure status text + tooltip markdown |
| `src/merge.ts` | Pure merge of API partials → `UsageSnapshot` |
| `src/api.ts` | HTTP client + parsers for 3 endpoints |
| `src/auth.ts` | Resolve DB path + read token via sql.js |
| `src/pricing.ts` | Load catalog + membership map |
| `src/statusBar.ts` | VS Code StatusBarItem |
| `src/extension.ts` | Activate, poll, commands |
| `src/test/fixtures/period-usage.json` | Mock GetCurrentPeriodUsage body |
| `src/test/fixtures/make-state-db.mjs` | Script to build tiny `state.vscdb` |
| `src/test/fixtures/state.vscdb` | Fixture DB (generated) |
| `src/test/e2e/usage-pipeline.test.ts` | Mock HTTP + format E2E |
| `src/test/unit/*.test.ts` | merge/format/pricing/auth unit tests |
| `scripts/live-smoke.ts` | Optional real-token smoke (not CI) |
| `README.md`, `LICENSE`, `.vscodeignore`, `.gitignore` | Ship docs |

---

### Task 1: Scaffold + failing E2E pipeline test

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `src/types.ts`, `src/format.ts` (stubs), `src/merge.ts` (stubs), `src/api.ts` (stubs), `src/test/fixtures/period-usage.json`, `src/test/e2e/usage-pipeline.test.ts`

**Interfaces:**
- Produces: `UsageSnapshot` type; `formatStatusText(snapshot, displayFormat): string`; `mergePartials(...): UsageSnapshot`; `fetchUsagePartials(baseUrl, token): Promise<Partials>` (stubs throwing until Task 2–3)

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "cursor-usage",
  "displayName": "Cursor Usage",
  "description": "Status bar meter for remaining Cursor included usage (unofficial)",
  "version": "0.1.0",
  "publisher": "abhinavp",
  "license": "MIT",
  "engines": { "vscode": "^1.85.0" },
  "categories": ["Other"],
  "activationEvents": ["onStartupFinished"],
  "main": "./out/extension.js",
  "contributes": {
    "commands": [
      { "command": "cursorUsage.refresh", "title": "Cursor Usage: Refresh" },
      { "command": "cursorUsage.openDashboard", "title": "Cursor Usage: Open Usage Dashboard" }
    ],
    "configuration": {
      "title": "Cursor Usage",
      "properties": {
        "cursorUsage.pollIntervalSeconds": { "type": "number", "default": 300, "minimum": 60 },
        "cursorUsage.apiBaseUrl": { "type": "string", "default": "https://api2.cursor.sh" },
        "cursorUsage.stateDbPath": { "type": "string", "default": "" },
        "cursorUsage.pricingUrl": { "type": "string", "default": "" },
        "cursorUsage.warningRemainingPercent": { "type": "number", "default": 20 },
        "cursorUsage.criticalRemainingPercent": { "type": "number", "default": 10 },
        "cursorUsage.includedModelKey": { "type": "string", "default": "gpt-4" },
        "cursorUsage.displayFormat": {
          "type": "string",
          "default": "remaining",
          "enum": ["remaining", "fraction"]
        }
      }
    }
  },
  "scripts": {
    "compile": "tsc -p .",
    "watch": "tsc -watch -p .",
    "test": "npm run compile && node --test out/test/unit/*.test.js out/test/e2e/*.test.js",
    "live-smoke": "npm run compile && node out/scripts/live-smoke.js",
    "package": "vsce package"
  },
  "dependencies": {
    "sql.js": "^1.12.0"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "@types/vscode": "^1.85.0",
    "@vscode/vsce": "^3.0.0",
    "typescript": "^5.5.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "module": "commonjs",
    "target": "ES2022",
    "outDir": "out",
    "rootDir": "src",
    "lib": ["ES2022"],
    "sourceMap": true,
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src/**/*"]
}
```

Move `scripts/live-smoke.ts` under `src/scripts/` so `rootDir` stays `src` (or add a second tsconfig later). Prefer `src/scripts/live-smoke.ts`.

- [ ] **Step 3: Create `.gitignore`**

```
node_modules/
out/
*.vsix
.DS_Store
```

- [ ] **Step 4: Create `src/types.ts`**

```ts
export type UsageKind = "cents" | "requests" | "unknown";

export type UsageSnapshot = {
  kind: UsageKind;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  onDemandUsedCents: number | null;
  onDemandLimitCents: number | null;
  billingCycleStart: string | null;
  billingCycleEnd: string | null;
  membershipType: string | null;
  fetchedAt: number;
  stale: boolean;
  source: string[];
};

/** Partial from one endpoint before merge */
export type UsagePartial = {
  source: string;
  kind?: UsageKind;
  used?: number;
  limit?: number;
  remaining?: number;
  onDemandUsedCents?: number;
  onDemandLimitCents?: number;
  billingCycleStart?: string;
  billingCycleEnd?: string;
  membershipType?: string;
};

export type PlanRow = {
  label?: string;
  priceUsd: number;
  otherModelsIncludedUsd: number | null;
};

export type PlanCatalog = {
  updated: string;
  source: string;
  plans: Record<string, PlanRow>;
};

export type DisplayFormat = "remaining" | "fraction";
```

- [ ] **Step 5: Create stubs that throw**

`src/format.ts`:
```ts
import type { DisplayFormat, UsageSnapshot } from "./types";

export function formatStatusText(
  _snapshot: UsageSnapshot,
  _displayFormat: DisplayFormat = "remaining"
): string {
  throw new Error("not implemented");
}

export function formatTooltipMarkdown(_snapshot: UsageSnapshot, _planHint?: string): string {
  throw new Error("not implemented");
}

export function remainingPercent(snapshot: UsageSnapshot): number | null {
  if (snapshot.limit == null || snapshot.limit <= 0 || snapshot.remaining == null) return null;
  return (snapshot.remaining / snapshot.limit) * 100;
}
```

`src/merge.ts`:
```ts
import type { UsagePartial, UsageSnapshot } from "./types";

export function mergePartials(
  _partials: UsagePartial[],
  _opts?: { fetchedAt?: number; previous?: UsageSnapshot | null }
): UsageSnapshot {
  throw new Error("not implemented");
}
```

`src/api.ts`:
```ts
import type { UsagePartial } from "./types";

export async function fetchUsagePartials(
  _apiBaseUrl: string,
  _token: string,
  _includedModelKey = "gpt-4"
): Promise<UsagePartial[]> {
  throw new Error("not implemented");
}
```

- [ ] **Step 6: Create fixture `src/test/fixtures/period-usage.json`**

```json
{
  "billingCycleStart": "2026-07-01T00:00:00.000Z",
  "billingCycleEnd": "2026-08-01T00:00:00.000Z",
  "planUsage": {
    "limit": 2000,
    "remaining": 1240,
    "includedSpend": 760,
    "totalPercentUsed": 38,
    "autoPercentUsed": 10,
    "apiPercentUsed": 28
  }
}
```

(`limit`/`remaining`/`includedSpend` are USD **cents** — $20.00 limit, $12.40 left, $7.60 used.)

- [ ] **Step 7: Write failing E2E `src/test/e2e/usage-pipeline.test.ts`**

```ts
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fetchUsagePartials } from "../../api";
import { mergePartials } from "../../merge";
import { formatStatusText } from "../../format";

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, "../fixtures/period-usage.json"), "utf8")
);

test("e2e: mock GetCurrentPeriodUsage → merge → status text $12.40 left", async () => {
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.includes("GetCurrentPeriodUsage")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(fixture));
      return;
    }
    if (req.method === "GET" && req.url === "/api/usage/summary") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }
    if (req.method === "GET" && req.url === "/auth/usage") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    const partials = await fetchUsagePartials(base, "test-token");
    const snapshot = mergePartials(partials, { fetchedAt: 1 });
    assert.equal(snapshot.kind, "cents");
    assert.equal(snapshot.remaining, 1240);
    assert.equal(snapshot.used, 760);
    assert.equal(snapshot.limit, 2000);
    assert.equal(formatStatusText(snapshot, "remaining"), "$(pulse) $12.40 left");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
```

- [ ] **Step 8: `npm install` then run test — expect FAIL**

```bash
cd /path/to/cursor-usage
npm install
npm test
```

Expected: FAIL with `not implemented` (or compile ok + assertion fail on throw).

- [ ] **Step 9: Commit**

```bash
git add package.json package-lock.json tsconfig.json .gitignore src/
git commit -m "test: add failing e2e usage pipeline scaffold"
```

---

### Task 2: Implement `merge` + `format` (make E2E closer)

**Files:**
- Modify: `src/merge.ts`, `src/format.ts`
- Create: `src/test/unit/merge.test.ts`, `src/test/unit/format.test.ts`

**Interfaces:**
- Consumes: `UsagePartial`, `UsageSnapshot`, `DisplayFormat`
- Produces: working `mergePartials`, `formatStatusText`, `formatTooltipMarkdown`, `remainingPercent`

- [ ] **Step 1: Write unit tests for merge/format**

`src/test/unit/merge.test.ts`:
```ts
import assert from "node:assert/strict";
import test from "node:test";
import { mergePartials } from "../../merge";

test("dashboard cents wins over empty auth", () => {
  const s = mergePartials(
    [
      { source: "auth/usage" },
      {
        source: "GetCurrentPeriodUsage",
        kind: "cents",
        used: 760,
        limit: 2000,
        remaining: 1240,
        billingCycleStart: "2026-07-01T00:00:00.000Z",
        billingCycleEnd: "2026-08-01T00:00:00.000Z",
      },
    ],
    { fetchedAt: 42 }
  );
  assert.equal(s.kind, "cents");
  assert.equal(s.remaining, 1240);
  assert.deepEqual(s.source, ["auth/usage", "GetCurrentPeriodUsage"]);
});

test("requests fallback when no cents", () => {
  const s = mergePartials(
    [{ source: "auth/usage", kind: "requests", used: 100, limit: 500, remaining: 400 }],
    { fetchedAt: 1 }
  );
  assert.equal(s.kind, "requests");
  assert.equal(s.remaining, 400);
});

test("stale previous on empty partials", () => {
  const prev = mergePartials(
    [{ source: "x", kind: "cents", used: 1, limit: 10, remaining: 9 }],
    { fetchedAt: 1 }
  );
  const s = mergePartials([], { fetchedAt: 2, previous: prev });
  assert.equal(s.stale, true);
  assert.equal(s.remaining, 9);
});
```

`src/test/unit/format.test.ts`:
```ts
import assert from "node:assert/strict";
import test from "node:test";
import { formatStatusText, remainingPercent } from "../../format";
import type { UsageSnapshot } from "../../types";

const base: UsageSnapshot = {
  kind: "cents",
  used: 760,
  limit: 2000,
  remaining: 1240,
  onDemandUsedCents: null,
  onDemandLimitCents: null,
  billingCycleStart: null,
  billingCycleEnd: null,
  membershipType: null,
  fetchedAt: 1,
  stale: false,
  source: [],
};

test("remaining dollars", () => {
  assert.equal(formatStatusText(base, "remaining"), "$(pulse) $12.40 left");
});

test("fraction dollars", () => {
  assert.equal(formatStatusText(base, "fraction"), "$(pulse) $7.60 / $20.00");
});

test("stale suffix", () => {
  assert.equal(
    formatStatusText({ ...base, stale: true }, "remaining"),
    "$(pulse) $12.40 left · stale"
  );
});

test("remaining percent", () => {
  assert.equal(remainingPercent(base), 62);
});
```

- [ ] **Step 2: Run unit tests — expect FAIL**

```bash
npm test
```

Expected: FAIL `not implemented`.

- [ ] **Step 3: Implement `src/merge.ts`**

```ts
import type { UsageKind, UsagePartial, UsageSnapshot } from "./types";

function emptySnapshot(fetchedAt: number, stale: boolean, source: string[]): UsageSnapshot {
  return {
    kind: "unknown",
    used: null,
    limit: null,
    remaining: null,
    onDemandUsedCents: null,
    onDemandLimitCents: null,
    billingCycleStart: null,
    billingCycleEnd: null,
    membershipType: null,
    fetchedAt,
    stale,
    source,
  };
}

export function mergePartials(
  partials: UsagePartial[],
  opts?: { fetchedAt?: number; previous?: UsageSnapshot | null }
): UsageSnapshot {
  const fetchedAt = opts?.fetchedAt ?? Date.now();
  const source = partials.map((p) => p.source);

  if (partials.length === 0) {
    if (opts?.previous) {
      return { ...opts.previous, fetchedAt, stale: true };
    }
    return emptySnapshot(fetchedAt, false, []);
  }

  const cents = partials.find((p) => p.kind === "cents" && p.limit != null && p.limit > 0);
  const requests = partials.find((p) => p.kind === "requests" && p.limit != null && p.limit > 0);
  const pick = cents ?? requests;

  if (!pick) {
    if (opts?.previous) {
      return { ...opts.previous, fetchedAt, stale: true, source };
    }
    return emptySnapshot(fetchedAt, false, source);
  }

  const kind = pick.kind as UsageKind;
  let used = pick.used ?? null;
  let limit = pick.limit ?? null;
  let remaining = pick.remaining ?? null;
  if (remaining == null && used != null && limit != null) {
    remaining = Math.max(0, limit - used);
  }
  if (used == null && remaining != null && limit != null) {
    used = Math.max(0, limit - remaining);
  }

  const onDemandUsed =
    partials.map((p) => p.onDemandUsedCents).find((v) => v != null) ?? null;
  const onDemandLimit =
    partials.map((p) => p.onDemandLimitCents).find((v) => v != null) ?? null;
  const billingCycleStart =
    partials.map((p) => p.billingCycleStart).find((v) => v) ?? null;
  const billingCycleEnd =
    partials.map((p) => p.billingCycleEnd).find((v) => v) ?? null;
  const membershipType =
    partials.map((p) => p.membershipType).find((v) => v) ?? null;

  return {
    kind,
    used,
    limit,
    remaining,
    onDemandUsedCents: onDemandUsed,
    onDemandLimitCents: onDemandLimit,
    billingCycleStart,
    billingCycleEnd,
    membershipType,
    fetchedAt,
    stale: false,
    source,
  };
}
```

- [ ] **Step 4: Implement `src/format.ts`**

```ts
import type { DisplayFormat, UsageSnapshot } from "./types";

function centsToUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function remainingPercent(snapshot: UsageSnapshot): number | null {
  if (snapshot.limit == null || snapshot.limit <= 0 || snapshot.remaining == null) return null;
  return (snapshot.remaining / snapshot.limit) * 100;
}

export function formatStatusText(
  snapshot: UsageSnapshot,
  displayFormat: DisplayFormat = "remaining"
): string {
  if (snapshot.kind === "unknown" || snapshot.remaining == null || snapshot.limit == null) {
    return "Usage: error";
  }

  let core: string;
  if (snapshot.kind === "cents") {
    if (displayFormat === "fraction" && snapshot.used != null) {
      core = `${centsToUsd(snapshot.used)} / ${centsToUsd(snapshot.limit)}`;
    } else {
      core = `${centsToUsd(snapshot.remaining)} left`;
    }
  } else {
    if (displayFormat === "fraction" && snapshot.used != null) {
      core = `${snapshot.used} / ${snapshot.limit}`;
    } else {
      core = `${snapshot.remaining} left`;
    }
  }

  const text = `$(pulse) ${core}`;
  return snapshot.stale ? `${text} · stale` : text;
}

export function formatTooltipMarkdown(snapshot: UsageSnapshot, planHint?: string): string {
  const lines: string[] = ["**Cursor Usage** (unofficial)"];
  if (snapshot.kind === "cents" && snapshot.used != null && snapshot.limit != null) {
    lines.push(`Included: ${centsToUsd(snapshot.used)} / ${centsToUsd(snapshot.limit)}`);
  } else if (snapshot.kind === "requests" && snapshot.used != null && snapshot.limit != null) {
    lines.push(`Included requests: ${snapshot.used} / ${snapshot.limit}`);
  }
  const pct = remainingPercent(snapshot);
  if (pct != null) lines.push(`Remaining: ${pct.toFixed(1)}%`);
  if (snapshot.billingCycleStart && snapshot.billingCycleEnd) {
    lines.push(`Cycle: ${snapshot.billingCycleStart.slice(0, 10)} → ${snapshot.billingCycleEnd.slice(0, 10)}`);
  }
  if (snapshot.onDemandUsedCents != null) {
    const lim =
      snapshot.onDemandLimitCents != null ? centsToUsd(snapshot.onDemandLimitCents) : "—";
    lines.push(`On-demand: ${centsToUsd(snapshot.onDemandUsedCents)} / ${lim}`);
  }
  if (planHint) lines.push(planHint);
  if (snapshot.stale) lines.push("_Showing last good snapshot (stale)._");
  lines.push(`Updated: ${new Date(snapshot.fetchedAt).toISOString()}`);
  return lines.join("\n\n");
}
```

- [ ] **Step 5: Run unit tests — expect PASS for merge/format; E2E still FAIL on api**

```bash
npm test
```

- [ ] **Step 6: Commit**

```bash
git add src/merge.ts src/format.ts src/test/unit/
git commit -m "feat: merge and format usage snapshot"
```

---

### Task 3: Implement `api.ts` parsers + HTTP (green E2E)

**Files:**
- Modify: `src/api.ts`
- Create: `src/test/unit/api-parse.test.ts` (optional; E2E covers happy path)

**Interfaces:**
- Consumes: `apiBaseUrl`, bearer token
- Produces: `fetchUsagePartials(apiBaseUrl, token, includedModelKey?): Promise<UsagePartial[]>`
- Allows `http://127.0.0.1` **only in tests** via same-origin check that permits loopback when URL host is `127.0.0.1`/`localhost`; production default remains HTTPS `api2.cursor.sh`.

**Parse rules for `GetCurrentPeriodUsage` (from community):**
- `planUsage.limit` required (>0)
- `used` = `includedSpend` ?? (`limit - remaining`) ?? `totalSpend` ?? `used`
- `remaining` = `planUsage.remaining` ?? (`limit - used`)
- Cycle: `billingCycleStart` / `billingCycleEnd` (ISO string or epoch ms string/number → ISO)

- [ ] **Step 1: Implement `src/api.ts`**

```ts
import * as http from "http";
import * as https from "https";
import type { UsageKind, UsagePartial } from "./types";

type FetchResult =
  | { ok: true; json: unknown }
  | { ok: false; status?: number; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function toIso(v: unknown): string | undefined {
  const s = str(v);
  if (!s) {
    const n = num(v);
    if (n === undefined) return undefined;
    return new Date(n).toISOString();
  }
  if (/^\d+$/.test(s)) return new Date(Number(s)).toISOString();
  return s;
}

export function assertAllowedBase(apiBaseUrl: string): URL {
  const u = new URL(apiBaseUrl);
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (loopback) {
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new Error("Invalid apiBaseUrl protocol");
    }
    return u;
  }
  if (u.protocol !== "https:") {
    throw new Error("apiBaseUrl must be https");
  }
  return u;
}

function requestJson(
  base: URL,
  method: "GET" | "POST",
  pathname: string,
  token: string,
  body?: unknown
): Promise<FetchResult> {
  const url = new URL(pathname, base);
  if (url.origin !== base.origin) {
    return Promise.resolve({ ok: false, error: "Refusing cross-origin URL" });
  }
  const lib = url.protocol === "https:" ? https : http;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "User-Agent": "cursor-usage/0.1",
  };
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    headers["Connect-Protocol-Version"] = "1";
    if (payload) headers["Content-Length"] = String(Buffer.byteLength(payload));
  }

  return new Promise((resolve) => {
    const req = lib.request(
      url,
      { method, headers, timeout: 20_000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          const text = Buffer.concat(chunks).toString("utf8");
          if (status < 200 || status >= 300) {
            resolve({ ok: false, status, error: `HTTP ${status}` });
            return;
          }
          try {
            resolve({ ok: true, json: text ? JSON.parse(text) : {} });
          } catch {
            resolve({ ok: false, status, error: "Invalid JSON" });
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "timeout" });
    });
    req.on("error", () => resolve({ ok: false, error: "network" }));
    if (payload) req.write(payload);
    req.end();
  });
}

export function parseDashboardPeriod(json: unknown): UsagePartial | null {
  if (!isRecord(json)) return null;
  const pu = json.planUsage;
  if (!isRecord(pu)) return null;
  const limit = num(pu.limit);
  if (limit === undefined || !(limit > 0)) return null;

  let used =
    num(pu.includedSpend) ??
    num(pu.used) ??
    num(pu.totalSpend);
  const remainingField = num(pu.remaining);
  if (used === undefined && remainingField !== undefined) {
    used = Math.max(0, limit - remainingField);
  }
  if (used === undefined) return null;
  const remaining = remainingField ?? Math.max(0, limit - used);

  return {
    source: "GetCurrentPeriodUsage",
    kind: "cents",
    used,
    limit,
    remaining,
    billingCycleStart: toIso(json.billingCycleStart),
    billingCycleEnd: toIso(json.billingCycleEnd),
  };
}

export function parseAuthUsage(json: unknown, preferredModelKey: string): UsagePartial | null {
  if (!isRecord(json)) return null;
  const bucket = isRecord(json[preferredModelKey]) ? json[preferredModelKey] : undefined;
  const candidate = bucket ?? Object.values(json).find((v) => isRecord(v) && num((v as Record<string, unknown>).maxRequestUsage));
  if (!isRecord(candidate)) return null;
  const used = num(candidate.numRequests) ?? num(candidate.used);
  const limit = num(candidate.maxRequestUsage) ?? num(candidate.limit);
  if (used === undefined || limit === undefined || !(limit > 0)) return null;
  return {
    source: "auth/usage",
    kind: "requests",
    used,
    limit,
    remaining: Math.max(0, limit - used),
    billingCycleStart: toIso(json.startOfMonth),
  };
}

export function parseUsageSummary(json: unknown): UsagePartial | null {
  if (!isRecord(json)) return null;
  const partial: UsagePartial = { source: "api/usage/summary" };
  partial.billingCycleStart = toIso(json.billingCycleStart);
  partial.billingCycleEnd = toIso(json.billingCycleEnd);
  partial.membershipType = str(json.membershipType);

  const individual = isRecord(json.individualUsage) ? json.individualUsage : undefined;
  const onDemand = individual && isRecord(individual.onDemand) ? individual.onDemand : undefined;
  if (onDemand) {
    partial.onDemandUsedCents = num(onDemand.used) ?? undefined;
    partial.onDemandLimitCents = num(onDemand.limit) ?? undefined;
  }

  // If summary embeds plan cents and dashboard failed, allow kind cents
  const plan = individual && isRecord(individual.plan) ? individual.plan : undefined;
  if (plan) {
    const used = num(plan.used);
    const limit = num(plan.limit);
    if (used !== undefined && limit !== undefined && limit > 0) {
      // Summary plan units may be requests OR cents depending on account — only set kind if
      // values look like cents (>= 100 limit) OR leave for merge to prefer dashboard.
      // ponytail: treat as requests-shaped unless limit looks like dollar-cents (>= 100).
      const kind: UsageKind = limit >= 100 ? "cents" : "requests";
      partial.kind = kind;
      partial.used = used;
      partial.limit = limit;
      partial.remaining = num(plan.remaining) ?? Math.max(0, limit - used);
    }
  }

  return partial;
}

export async function fetchUsagePartials(
  apiBaseUrl: string,
  token: string,
  includedModelKey = "gpt-4"
): Promise<UsagePartial[]> {
  const base = assertAllowedBase(apiBaseUrl);
  const [dash, summary, auth] = await Promise.all([
    requestJson(base, "POST", "/aiserver.v1.DashboardService/GetCurrentPeriodUsage", token, {}),
    requestJson(base, "GET", "/api/usage/summary", token),
    requestJson(base, "GET", "/auth/usage", token),
  ]);

  const out: UsagePartial[] = [];
  if (dash.ok) {
    const p = parseDashboardPeriod(dash.json);
    if (p) out.push(p);
  }
  if (summary.ok) {
    const p = parseUsageSummary(summary.json);
    if (p) out.push(p);
  }
  if (auth.ok) {
    const p = parseAuthUsage(auth.json, includedModelKey);
    if (p) out.push(p);
  }
  return out;
}
```

- [ ] **Step 2: Run full `npm test` — expect E2E PASS**

```bash
npm test
```

Expected: all tests PASS including `e2e: mock GetCurrentPeriodUsage → merge → status text $12.40 left`.

- [ ] **Step 3: Commit**

```bash
git add src/api.ts
git commit -m "feat: fetch and parse Cursor usage endpoints"
```

---

### Task 4: Auth via sql.js + fixture DB

**Files:**
- Create: `src/auth.ts`, `src/sqljs.d.ts`, `src/test/fixtures/make-state-db.mjs`, `src/test/unit/auth.test.ts`
- Generate: `src/test/fixtures/state.vscdb`

**Interfaces:**
- Produces: `defaultStateDbPath(): string`; `readAccessToken(dbPath: string): Promise<string | null>`

- [ ] **Step 1: Add `src/sqljs.d.ts`**

```ts
declare module "sql.js" {
  export interface SqlJsDatabase {
    exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>;
    close(): void;
  }
  export interface SqlJsStatic {
    Database: new (data?: ArrayLike<number> | Buffer) => SqlJsDatabase;
  }
  export default function initSqlJs(config?: {
    locateFile?: (file: string) => string;
  }): Promise<SqlJsStatic>;
}
```

- [ ] **Step 2: Write `src/test/fixtures/make-state-db.mjs` and generate fixture**

```js
import initSqlJs from "sql.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SQL = await initSqlJs();
const db = new SQL.Database();
db.run("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
db.run("INSERT INTO ItemTable VALUES (?, ?)", [
  "cursorAuth/accessToken",
  "fixture-access-token",
]);
const data = db.export();
fs.writeFileSync(path.join(__dirname, "state.vscdb"), Buffer.from(data));
console.log("wrote state.vscdb");
```

Run:
```bash
node src/test/fixtures/make-state-db.mjs
```

- [ ] **Step 3: Failing auth test**

```ts
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readAccessToken } from "../../auth";

test("reads cursorAuth/accessToken from fixture db", async () => {
  const dbPath = path.join(__dirname, "../fixtures/state.vscdb");
  const token = await readAccessToken(dbPath);
  assert.equal(token, "fixture-access-token");
});
```

- [ ] **Step 4: Implement `src/auth.ts`**

```ts
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import initSqlJs from "sql.js";

export function defaultStateDbPath(): string {
  const home = os.homedir();
  switch (process.platform) {
    case "darwin":
      return path.join(home, "Library/Application Support/Cursor/User/globalStorage/state.vscdb");
    case "win32":
      return path.join(
        process.env.APPDATA ?? path.join(home, "AppData/Roaming"),
        "Cursor/User/globalStorage/state.vscdb"
      );
    default:
      return path.join(home, ".config/Cursor/User/globalStorage/state.vscdb");
  }
}

export async function readAccessToken(dbPath: string): Promise<string | null> {
  if (!fs.existsSync(dbPath)) return null;
  const buf = fs.readFileSync(dbPath);
  const SQL = await initSqlJs();
  const db = new SQL.Database(buf);
  try {
    const rows = db.exec(
      "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken' LIMIT 1"
    );
    if (!rows.length || !rows[0].values.length) return null;
    const value = rows[0].values[0][0];
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
    return value == null ? null : String(value);
  } finally {
    db.close();
  }
}
```

- [ ] **Step 5: `npm test` — expect PASS**

- [ ] **Step 6: Commit** (include generated `state.vscdb`)

```bash
git add src/auth.ts src/sqljs.d.ts src/test/fixtures/ src/test/unit/auth.test.ts
git commit -m "feat: read Cursor access token from state.vscdb"
```

---

### Task 5: Pricing catalog

**Files:**
- Create: `media/pricing.json`, `src/pricing.ts`, `src/test/unit/pricing.test.ts`

**Interfaces:**
- Produces: `loadBundledCatalog(extensionPath: string): PlanCatalog`; `mapMembershipToPlanKey(membershipType: string | null): string | null`; `planHint(catalog, membershipType): string | undefined`

- [ ] **Step 1: Write `media/pricing.json`** (exact content from spec §7, including Teams rows with `null` included).

- [ ] **Step 2: Failing pricing tests then implement `src/pricing.ts`**

```ts
import * as fs from "fs";
import * as path from "path";
import type { PlanCatalog } from "./types";

const MEMBERSHIP_MAP: Record<string, string> = {
  free: "hobby",
  hobby: "hobby",
  pro: "pro",
  pro_plus: "pro_plus",
  "pro+": "pro_plus",
  ultra: "ultra",
  team: "teams_standard",
  teams: "teams_standard",
  teams_standard: "teams_standard",
  teams_premium: "teams_premium",
  business: "teams_standard",
};

export function loadBundledCatalog(extensionPath: string): PlanCatalog {
  const p = path.join(extensionPath, "media", "pricing.json");
  return JSON.parse(fs.readFileSync(p, "utf8")) as PlanCatalog;
}

export function mapMembershipToPlanKey(membershipType: string | null): string | null {
  if (!membershipType) return null;
  const k = membershipType.trim().toLowerCase().replace(/\s+/g, "_");
  return MEMBERSHIP_MAP[k] ?? null;
}

export function planHint(catalog: PlanCatalog, membershipType: string | null): string | undefined {
  const key = mapMembershipToPlanKey(membershipType);
  if (!key) return undefined;
  const row = catalog.plans[key];
  if (!row) return undefined;
  const label = row.label ?? key;
  if (row.otherModelsIncludedUsd == null) {
    return `Plan: ${label} ($${row.priceUsd}/mo seat) — included $ from Cursor API`;
  }
  return `Plan: ${label} ($${row.priceUsd}/mo, $${row.otherModelsIncludedUsd} Other Models included)`;
}

/** Optional remote override; fail soft to bundled */
export async function loadCatalog(
  extensionPath: string,
  pricingUrl: string
): Promise<PlanCatalog> {
  const bundled = loadBundledCatalog(extensionPath);
  if (!pricingUrl) return bundled;
  try {
    const u = new URL(pricingUrl);
    if (u.protocol !== "https:") return bundled;
    const res = await fetch(u);
    if (!res.ok) return bundled;
    return (await res.json()) as PlanCatalog;
  } catch {
    return bundled;
  }
}
```

Note: Node 20+ has global `fetch`. If extension host lacks it, use `https.get` instead — prefer `https.get` for consistency with `api.ts` if `fetch` is uncertain in VS Code’s Electron version; implement HTTPS GET with same pattern as `api.ts` if needed.

- [ ] **Step 3: `npm test` PASS; commit**

```bash
git commit -am "feat: plan pricing catalog json"
```

---

### Task 6: Status bar + extension activate

**Files:**
- Create: `src/statusBar.ts`, `src/extension.ts`
- Create: minimal `src/extension.ts` was not created earlier — add now
- Modify: `package.json` if needed for `files` / `vscode:prepublish`

**Interfaces:**
- Consumes: auth, api, merge, format, pricing
- Produces: working extension in Extension Development Host

- [ ] **Step 1: Implement `src/statusBar.ts`**

```ts
import * as vscode from "vscode";
import { formatStatusText, formatTooltipMarkdown, remainingPercent } from "./format";
import type { DisplayFormat, UsageSnapshot } from "./types";

export class UsageStatusBar {
  private item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = "cursorUsage.refresh";
    this.item.show();
  }

  dispose() {
    this.item.dispose();
  }

  showSignIn() {
    this.item.text = "Usage: sign in";
    this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
    this.item.tooltip = "Cursor session not found. Sign in to Cursor, then refresh.";
  }

  showError(msg: string) {
    this.item.text = "Usage: error";
    this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
    this.item.tooltip = msg;
  }

  update(
    snapshot: UsageSnapshot,
    displayFormat: DisplayFormat,
    warnPct: number,
    critPct: number,
    planHint?: string
  ) {
    this.item.text = formatStatusText(snapshot, displayFormat);
    this.item.tooltip = new vscode.MarkdownString(formatTooltipMarkdown(snapshot, planHint));
    const rem = remainingPercent(snapshot);
    this.item.backgroundColor = undefined;
    if (rem != null) {
      if (rem <= critPct) {
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      } else if (rem <= warnPct) {
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      }
    }
  }
}
```

- [ ] **Step 2: Implement `src/extension.ts`**

```ts
import * as vscode from "vscode";
import { defaultStateDbPath, readAccessToken } from "./auth";
import { fetchUsagePartials } from "./api";
import { mergePartials } from "./merge";
import { loadCatalog, planHint } from "./pricing";
import { UsageStatusBar } from "./statusBar";
import type { DisplayFormat, UsageSnapshot } from "./types";

let bar: UsageStatusBar | undefined;
let timer: NodeJS.Timeout | undefined;
let last: UsageSnapshot | null = null;

function cfg() {
  const c = vscode.workspace.getConfiguration("cursorUsage");
  return {
    pollIntervalSeconds: Math.max(60, c.get<number>("pollIntervalSeconds", 300)),
    apiBaseUrl: c.get<string>("apiBaseUrl", "https://api2.cursor.sh"),
    stateDbPath: c.get<string>("stateDbPath", "") || defaultStateDbPath(),
    pricingUrl: c.get<string>("pricingUrl", ""),
    warningRemainingPercent: c.get<number>("warningRemainingPercent", 20),
    criticalRemainingPercent: c.get<number>("criticalRemainingPercent", 10),
    includedModelKey: c.get<string>("includedModelKey", "gpt-4"),
    displayFormat: c.get<DisplayFormat>("displayFormat", "remaining"),
  };
}

async function refresh(context: vscode.ExtensionContext) {
  if (!bar) return;
  const c = cfg();
  try {
    const token = await readAccessToken(c.stateDbPath);
    if (!token) {
      bar.showSignIn();
      return;
    }
    const partials = await fetchUsagePartials(c.apiBaseUrl, token, c.includedModelKey);
    const snapshot = mergePartials(partials, { previous: last });
    if (snapshot.kind === "unknown" && !snapshot.stale) {
      bar.showError("Could not parse usage from Cursor API.");
      return;
    }
    last = snapshot;
    const catalog = await loadCatalog(context.extensionPath, c.pricingUrl);
    const hint = planHint(catalog, snapshot.membershipType);
    bar.update(
      snapshot,
      c.displayFormat,
      c.warningRemainingPercent,
      c.criticalRemainingPercent,
      hint
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "refresh failed";
    if (last) {
      bar.update(
        { ...last, stale: true },
        cfg().displayFormat,
        cfg().warningRemainingPercent,
        cfg().criticalRemainingPercent
      );
    } else {
      bar.showError(msg);
    }
  }
}

export function activate(context: vscode.ExtensionContext) {
  bar = new UsageStatusBar();
  context.subscriptions.push(bar);

  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.refresh", () => refresh(context))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.openDashboard", () => {
      vscode.env.openExternal(vscode.Uri.parse("https://cursor.com/dashboard/usage"));
    })
  );

  const startTimer = () => {
    if (timer) clearInterval(timer);
    const ms = cfg().pollIntervalSeconds * 1000;
    timer = setInterval(() => void refresh(context), ms);
  };
  startTimer();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("cursorUsage")) startTimer();
    })
  );

  void refresh(context);
}

export function deactivate() {
  if (timer) clearInterval(timer);
  bar = undefined;
  last = null;
}
```

- [ ] **Step 3: Ensure `media/pricing.json` is packaged** — copy via `"files"` or rely on vsce including `media/`. Add to `package.json`:

```json
"files": ["out", "media", "README.md", "LICENSE"]
```

- [ ] **Step 4: Compile and launch Extension Development Host**

```bash
npm run compile
```

Press F5 with `.vscode/launch.json`:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run Extension",
      "type": "extensionHost",
      "request": "launch",
      "args": ["--extensionDevelopmentPath=${workspaceFolder}"]
    }
  ]
}
```

Manual check: status bar shows usage or `Usage: sign in`.

- [ ] **Step 5: Commit**

```bash
git add src/statusBar.ts src/extension.ts .vscode/launch.json package.json media/
git commit -m "feat: status bar extension shell"
```

---

### Task 7: Live smoke + README + package

**Files:**
- Create: `src/scripts/live-smoke.ts`, `README.md`, `LICENSE`, `.vscodeignore`
- Update: `package.json` scripts if smoke path needs `vscode` stub-free (smoke must not import `extension.ts`)

- [ ] **Step 1: `src/scripts/live-smoke.ts`** (no vscode import)

```ts
import { defaultStateDbPath, readAccessToken } from "../auth";
import { fetchUsagePartials } from "../api";
import { mergePartials } from "../merge";
import { formatStatusText, formatTooltipMarkdown } from "../format";

async function main() {
  const db = process.env.CURSOR_STATE_DB || defaultStateDbPath();
  const token = await readAccessToken(db);
  if (!token) {
    console.error("No token at", db);
    process.exit(1);
  }
  const partials = await fetchUsagePartials("https://api2.cursor.sh", token);
  const snap = mergePartials(partials);
  console.log(formatStatusText(snap));
  console.log("---");
  console.log(formatTooltipMarkdown(snap));
  console.log(JSON.stringify(snap, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
```

- [ ] **Step 2: Run live smoke on author machine (Teams seat)**

```bash
npm run live-smoke
```

Expected: prints `$X.XX left` (or requests) matching dashboard order-of-magnitude. If parse fails, capture raw JSON once (redact token) and tighten parsers in a follow-up commit **before** publish.

- [ ] **Step 3: Write `README.md`** — install, settings, security (token local → Cursor only), unofficial disclaimer, how to update `pricing.json`, Teams note (per-seat).

- [ ] **Step 4: MIT `LICENSE`, `.vscodeignore`**

```
.vscode/**
src/**
docs/**
**/*.ts
!out/**/*.js
tsconfig.json
.gitignore
node_modules/**
src/test/**
```

Keep `out/**` and `media/**` in VSIX.

- [ ] **Step 5: Package**

```bash
npm run compile
npx vsce package
```

Install: Extensions → Install from VSIX.

- [ ] **Step 6: Commit**

```bash
git add README.md LICENSE .vscodeignore src/scripts/
git commit -m "docs: readme, license, live-smoke script"
```

- [ ] **Step 7: Publish Open VSX (when ready)**

```bash
npx ovsx publish -p "$OVSX_TOKEN"
```

---

## Spec coverage checklist

| Spec item | Task |
|-----------|------|
| G1 status usage (incl Teams seat) | 3, 6, 7 |
| G2 tooltip | 2, 6 |
| G3 refresh + poll | 6 |
| G4 zero setup auth | 4, 6 |
| G5 pricing.json + pricingUrl | 5 |
| G6 Open VSX | 7 |
| G7 E2E first | 1 → 3 |
| Security token rules | 4, 6, Global |
| Non-goals (no cookie, no admin API, no rate cards) | omitted by design |

## Placeholder / consistency self-review

- Types align: `UsageSnapshot` / `UsagePartial` / `DisplayFormat` used consistently across tasks.
- E2E expects `$12.40 left` from fixture cents 1240 — format uses `/100` with 2 decimals.
- Loopback HTTP allowed only for tests; production HTTPS enforced.
- No TBD steps remaining.

---

## Execution handoff

Plan complete and saved to `docs/superpowers/plans/2026-07-28-cursor-usage-extension.md`.

**Two execution options:**

1. **Subagent-Driven (recommended)** — fresh subagent per task, review between tasks  
2. **Inline Execution** — run tasks in this session with executing-plans checkpoints  

Which approach?
