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

  // Prefer includedSpend — totalSpend includes bonus and overstates "included used"
  let used = num(pu.includedSpend) ?? num(pu.used);
  const remainingField = num(pu.remaining);
  if (used === undefined && remainingField !== undefined) {
    used = Math.max(0, limit - remainingField);
  }
  if (used === undefined) {
    used = num(pu.totalSpend);
  }
  if (used === undefined) return null;
  const remaining = remainingField ?? Math.max(0, limit - used);

  const partial: UsagePartial = {
    source: "GetCurrentPeriodUsage",
    kind: "cents",
    used: Math.min(used, limit), // included used capped at limit for bar
    limit,
    remaining,
    bonusSpendCents: num(pu.bonusSpend),
    totalSpendCents: num(pu.totalSpend),
    autoPercentUsed: num(pu.autoPercentUsed),
    apiPercentUsed: num(pu.apiPercentUsed),
    displayMessage: str(json.displayMessage) ?? str(json.namedModelSelectedDisplayMessage),
    billingCycleStart: toIso(json.billingCycleStart),
    billingCycleEnd: toIso(json.billingCycleEnd),
  };

  const sl = isRecord(json.spendLimitUsage) ? json.spendLimitUsage : undefined;
  if (sl) {
    const pooledLimit = num(sl.pooledLimit);
    const pooledUsed = num(sl.pooledUsed);
    const pooledRemaining = num(sl.pooledRemaining);
    if (pooledLimit !== undefined && pooledLimit > 0) {
      partial.teamPoolLimitCents = pooledLimit;
      partial.teamPoolUsedCents = pooledUsed;
      partial.teamPoolRemainingCents =
        pooledRemaining ?? (pooledUsed !== undefined ? Math.max(0, pooledLimit - pooledUsed) : undefined);
    }
    // Personal on-demand only when Cursor reports individualUsed.
    // Never fall back to totalSpend/pooledUsed — that is the shared team pool and looks identical for every teammate.
    const individualUsed = num(sl.individualUsed);
    if (individualUsed !== undefined) {
      partial.onDemandUsedCents = individualUsed;
    } else {
      const limitType = str(sl.limitType)?.toLowerCase();
      const looksLikeTeamPool =
        limitType === "team" ||
        (pooledLimit !== undefined &&
          pooledLimit > 0 &&
          pooledUsed !== undefined &&
          num(sl.totalSpend) === pooledUsed);
      if (!looksLikeTeamPool) {
        // Non-team: totalSpend is the seat's own overage
        partial.onDemandUsedCents = num(sl.totalSpend);
      }
    }
    // Only a real personal spend cap — never reuse team pooledLimit
    const individualLimit = num(sl.individualLimit);
    if (individualLimit !== undefined && individualLimit > 0) {
      partial.onDemandLimitCents = individualLimit;
    }
  }

  return partial;
}

export function parseAuthUsage(json: unknown, preferredModelKey: string): UsagePartial | null {
  if (!isRecord(json)) return null;
  const bucket = isRecord(json[preferredModelKey]) ? json[preferredModelKey] : undefined;
  const candidate =
    bucket ??
    Object.values(json).find(
      (v) => isRecord(v) && num((v as Record<string, unknown>).maxRequestUsage) !== undefined
    );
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

  const plan = individual && isRecord(individual.plan) ? individual.plan : undefined;
  if (plan) {
    const used = num(plan.used);
    const limit = num(plan.limit);
    if (used !== undefined && limit !== undefined && limit > 0) {
      // ponytail: treat large limits as cents; small as request counts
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

export async function fetchAggregatedUsageRaw(
  apiBaseUrl: string,
  token: string,
  startMs: number,
  endMs: number
): Promise<unknown> {
  const base = assertAllowedBase(apiBaseUrl);
  const res = await requestJson(
    base,
    "POST",
    "/aiserver.v1.DashboardService/GetAggregatedUsageEvents",
    token,
    { startDate: startMs, endDate: endMs }
  );
  if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`);
  return res.json;
}

export async function fetchUsageEventsRaw(
  apiBaseUrl: string,
  token: string,
  startMs: number,
  endMs: number,
  page = 1,
  pageSize = 50
): Promise<unknown> {
  const base = assertAllowedBase(apiBaseUrl);
  const res = await requestJson(
    base,
    "POST",
    "/aiserver.v1.DashboardService/GetFilteredUsageEvents",
    token,
    { startDate: startMs, endDate: endMs, page, pageSize }
  );
  if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`);
  return res.json;
}

/**
 * Sum this account's billable on-demand (USAGE_BASED / On-Demand) for [startMs, endMs].
 * Matches CSV Kind=On-Demand — not the shared team pool counter.
 */
export async function sumPersonalOnDemandCents(
  apiBaseUrl: string,
  token: string,
  startMs: number,
  endMs: number
): Promise<number> {
  let page = 1;
  let sum = 0;
  while (page <= 40) {
    const json = await fetchUsageEventsRaw(apiBaseUrl, token, startMs, endMs, page, 100);
    if (!isRecord(json)) break;
    const rows = Array.isArray(json.usageEventsDisplay) ? json.usageEventsDisplay : [];
    if (!rows.length) break;
    for (const raw of rows) {
      if (!isRecord(raw)) continue;
      const kind = str(raw.kind) ?? "";
      if (!kind.includes("USAGE_BASED") && !kind.includes("ON_DEMAND")) continue;
      // ponytail: usageBasedCosts matches Cursor's dashboard display (the actual bill).
      // chargedCents includes internal overhead and doesn't match user's invoice.
      const ub = str(raw.usageBasedCosts);
      if (ub && ub !== "-") {
        const n = Number(ub.replace(/[^0-9.]/g, ""));
        if (Number.isFinite(n)) { sum += n * 100; continue; }
      }
      const charged = num(raw.chargedCents);
      if (charged !== undefined) sum += charged;
    }
    const total = num(json.totalUsageEventsCount) ?? rows.length;
    if (page * 100 >= total || rows.length < 100) break;
    page++;
  }
  return Math.round(sum);
}

/** Fill personal on-demand from usage events when Cursor omits individualUsed. */
export async function enrichPersonalOnDemand(
  apiBaseUrl: string,
  token: string,
  snapshot: import("./types").UsageSnapshot
): Promise<import("./types").UsageSnapshot> {
  if (snapshot.onDemandUsedCents != null) return snapshot;
  if (!snapshot.billingCycleStart) return snapshot;
  const startMs = Date.parse(snapshot.billingCycleStart);
  if (!Number.isFinite(startMs)) return snapshot;
  const endMs = snapshot.billingCycleEnd
    ? Math.min(Date.parse(snapshot.billingCycleEnd) || Date.now(), Date.now())
    : Date.now();
  try {
    const cents = await sumPersonalOnDemandCents(apiBaseUrl, token, startMs, endMs);
    if (cents <= 0) return snapshot;
    return {
      ...snapshot,
      onDemandUsedCents: cents,
      source: [...snapshot.source, "usageEvents:onDemand"],
    };
  } catch {
    return snapshot;
  }
}

/** Sum on-demand charges for the previous billing cycle. */
export async function fetchPrevCycleOnDemandCents(
  apiBaseUrl: string,
  token: string,
  currentCycleStartIso: string | null
): Promise<number | null> {
  if (!currentCycleStartIso) return null;
  const cycleStartMs = Date.parse(currentCycleStartIso);
  if (!Number.isFinite(cycleStartMs)) return null;
  // ponytail: assume ~31 day cycle; events API will return nothing if range is wrong
  const prevStart = cycleStartMs - 31 * 24 * 60 * 60 * 1000;
  const prevEnd = cycleStartMs - 1;
  try {
    return await sumPersonalOnDemandCents(apiBaseUrl, token, prevStart, prevEnd);
  } catch {
    return null;
  }
}
