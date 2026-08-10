import * as http from "http";
import * as https from "https";
import {
  displayModelName,
  type UsageEventRow,
} from "./dashboardData";

const ADMIN_BASE = "https://api.cursor.com";
const SECRET_KEY = "cursorUsage.adminApiKey";

export type AdminMember = {
  id: string;
  name: string;
  email: string;
  role: string;
  isRemoved: boolean;
};

export type AdminSpendRow = {
  userId: string;
  name: string;
  email: string;
  role: string;
  spendCents: number; // on-demand
  includedSpendCents: number;
  overallSpendCents: number;
  billingTier: string | null;
  autoPercentUsed: number | null;
  apiPercentUsed: number | null;
  totalPercentUsed: number | null;
  monthlyLimitDollars: number | null;
};

export type AdminSpendPage = {
  rows: AdminSpendRow[];
  totalMembers: number;
  cycleStartMs: number | null;
};

type FetchResult =
  | { ok: true; json: unknown }
  | { ok: false; status?: number; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function requestAdmin(
  key: string,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown
): Promise<FetchResult> {
  const url = new URL(pathname, ADMIN_BASE);
  if (url.origin !== new URL(ADMIN_BASE).origin) {
    return Promise.resolve({ ok: false, error: "Refusing cross-origin URL" });
  }
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const basic = Buffer.from(`${key}:`, "utf8").toString("base64");
  const headers: Record<string, string> = {
    Authorization: `Basic ${basic}`,
    Accept: "application/json",
    "User-Agent": "cursor-usage-admin/0.10",
  };
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    if (payload) headers["Content-Length"] = String(Buffer.byteLength(payload));
  }
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    const req = lib.request(url, { method, headers, timeout: 45_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        const text = Buffer.concat(chunks).toString("utf8");
        if (status < 200 || status >= 300) {
          resolve({ ok: false, status, error: text.slice(0, 200) || `HTTP ${status}` });
          return;
        }
        try {
          resolve({ ok: true, json: text ? JSON.parse(text) : {} });
        } catch {
          resolve({ ok: false, status, error: "Invalid JSON" });
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "timeout" });
    });
    req.on("error", () => resolve({ ok: false, error: "network" }));
    if (payload) req.write(payload);
    req.end();
  });
}

export async function getAdminApiKey(
  secrets: { get: (k: string) => Thenable<string | undefined> }
): Promise<string | null> {
  const k = await secrets.get(SECRET_KEY);
  return k && k.trim() ? k.trim() : null;
}

export async function setAdminApiKey(
  secrets: { store: (k: string, v: string) => Thenable<void> },
  key: string
): Promise<void> {
  await secrets.store(SECRET_KEY, key.trim());
}

export async function clearAdminApiKey(
  secrets: { delete: (k: string) => Thenable<void> }
): Promise<void> {
  await secrets.delete(SECRET_KEY);
}

export { SECRET_KEY as ADMIN_API_KEY_SECRET };

export async function fetchAdminMembers(key: string): Promise<AdminMember[]> {
  const res = await requestAdmin(key, "GET", "/teams/members");
  if (!res.ok) throw new Error(res.error);
  if (!isRecord(res.json)) return [];
  const rows = Array.isArray(res.json.teamMembers) ? res.json.teamMembers : [];
  return rows.filter(isRecord).map((m) => ({
    id: str(m.id),
    name: str(m.name),
    email: str(m.email),
    role: str(m.role),
    isRemoved: m.isRemoved === true,
  }));
}

export async function fetchAdminSpendAll(key: string): Promise<AdminSpendPage> {
  const rows: AdminSpendRow[] = [];
  let totalMembers = 0;
  let cycleStartMs: number | null = null;
  for (let page = 1; page <= 40; page++) {
    const res = await requestAdmin(key, "POST", "/teams/spend", {
      page,
      pageSize: 100,
      sortBy: "amount",
      sortDirection: "desc",
    });
    if (!res.ok) throw new Error(res.error);
    if (!isRecord(res.json)) break;
    const batch = Array.isArray(res.json.teamMemberSpend) ? res.json.teamMemberSpend : [];
    totalMembers = num(res.json.totalMembers) || totalMembers;
    const cs = num(res.json.subscriptionCycleStart);
    if (cs > 0) cycleStartMs = cs;
    for (const raw of batch) {
      if (!isRecord(raw)) continue;
      const spend = num(raw.spendCents);
      const included = num(raw.includedSpendCents);
      const overall =
        raw.overallSpendCents != null ? num(raw.overallSpendCents) : spend + included;
      rows.push({
        userId: str(raw.userId),
        name: str(raw.name),
        email: str(raw.email),
        role: str(raw.role),
        spendCents: spend,
        includedSpendCents: included,
        overallSpendCents: overall,
        billingTier: raw.billingTier == null ? null : str(raw.billingTier),
        autoPercentUsed: raw.autoPercentUsed == null ? null : num(raw.autoPercentUsed),
        apiPercentUsed: raw.apiPercentUsed == null ? null : num(raw.apiPercentUsed),
        totalPercentUsed: raw.totalPercentUsed == null ? null : num(raw.totalPercentUsed),
        monthlyLimitDollars:
          raw.monthlyLimitDollars == null ? null : num(raw.monthlyLimitDollars),
      });
    }
    const totalPages = Math.max(1, num(res.json.totalPages) || 1);
    if (page >= totalPages || batch.length === 0) break;
  }
  rows.sort((a, b) => b.overallSpendCents - a.overallSpendCents);
  return { rows, totalMembers, cycleStartMs };
}

/** Paginate usage events; optional email filter. Caps pages for snappy UI. */
export async function fetchAdminUsageEvents(
  key: string,
  startMs: number,
  endMs: number,
  opts: { email?: string; maxPages?: number; pageSize?: number } = {}
): Promise<{ events: UsageEventRow[]; total: number }> {
  const pageSize = opts.pageSize ?? 100;
  const maxPages = opts.maxPages ?? 15;
  const events: UsageEventRow[] = [];
  let total = 0;
  for (let page = 1; page <= maxPages; page++) {
    const body: Record<string, unknown> = {
      startDate: startMs,
      endDate: endMs,
      page,
      pageSize,
    };
    if (opts.email) body.email = opts.email;
    const res = await requestAdmin(key, "POST", "/teams/filtered-usage-events", body);
    if (!res.ok) throw new Error(res.error);
    if (!isRecord(res.json)) break;
    total = num(res.json.totalUsageEventsCount) || total;
    const batch = Array.isArray(res.json.usageEvents) ? res.json.usageEvents : [];
    for (const raw of batch) {
      const row = parseAdminEvent(raw);
      if (row) events.push(row);
    }
    if (batch.length < pageSize || page * pageSize >= total) break;
  }
  return { events, total };
}

export function parseAdminEvent(raw: unknown): UsageEventRow | null {
  if (!isRecord(raw)) return null;
  const kind = str(raw.kind);
  let typeLabel: UsageEventRow["typeLabel"] = "Other";
  const k = kind.toLowerCase();
  if (k.includes("included")) typeLabel = "Included";
  else if (k.includes("usage") || k.includes("on-demand") || k.includes("on_demand")) {
    typeLabel = "On-Demand";
  }
  const tu = isRecord(raw.tokenUsage) ? raw.tokenUsage : {};
  const tokens =
    num(tu.inputTokens) +
    num(tu.outputTokens) +
    num(tu.cacheWriteTokens) +
    num(tu.cacheReadTokens);
  const usageCents = num(tu.totalCents);
  const charged = raw.chargedCents != null ? num(raw.chargedCents) : null;
  return {
    timestamp: num(raw.timestamp),
    model: displayModelName(str(raw.model) || "unknown"),
    kind,
    typeLabel,
    tokens,
    costLabel: charged != null && charged > 0 ? `US$${(charged / 100).toFixed(2)}` : "-",
    chargedCents: charged,
    usageCents,
    conversationId: str(raw.conversationId) || null,
    isHeadless: raw.isHeadless === true,
    email: str(raw.userEmail || raw.email) || null,
  };
}

export function leaderboardCsv(rows: AdminSpendRow[]): string {
  const header = [
    "email",
    "name",
    "role",
    "on_demand_usd",
    "included_usd",
    "total_usd",
    "billing_tier",
    "auto_pct",
    "api_pct",
    "total_pct",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        csvEscape(r.email),
        csvEscape(r.name),
        csvEscape(r.role),
        (r.spendCents / 100).toFixed(4),
        (r.includedSpendCents / 100).toFixed(4),
        (r.overallSpendCents / 100).toFixed(4),
        csvEscape(r.billingTier ?? ""),
        r.autoPercentUsed == null ? "" : r.autoPercentUsed.toFixed(2),
        r.apiPercentUsed == null ? "" : r.apiPercentUsed.toFixed(2),
        r.totalPercentUsed == null ? "" : r.totalPercentUsed.toFixed(2),
      ].join(",")
    );
  }
  return lines.join("\n");
}

function csvEscape(s: string): string {
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function teamModelMix(
  events: UsageEventRow[],
  limit = 12
): { model: string; spendCents: number; requests: number }[] {
  const map = new Map<string, { spendCents: number; requests: number }>();
  for (const e of events) {
    const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
    const row = map.get(e.model) ?? { spendCents: 0, requests: 0 };
    row.spendCents += cost;
    row.requests += 1;
    map.set(e.model, row);
  }
  return [...map.entries()]
    .map(([model, v]) => ({ model, ...v }))
    .sort((a, b) => b.spendCents - a.spendCents)
    .slice(0, limit);
}

export type ModelSpeedClass = "fast" | "max" | "other";

/** Bucket model into fast / max / other for team cost hygiene charts. */
export function classifyModelSpeed(model: string): ModelSpeedClass {
  const m = model.toLowerCase();
  if (/(-fast)(\b|$)/i.test(m) || /fast$/i.test(m)) return "fast";
  if (/(^|[-_])max(\b|$)/i.test(m) || /max$/i.test(m)) return "max";
  return "other";
}

export type UserModelClassSpend = {
  email: string;
  fastCents: number;
  maxCents: number;
  otherCents: number;
  fastReqs: number;
  maxReqs: number;
  otherReqs: number;
};

/** Rank users by fast+max spend (expensive variants). Uses event.email when present. */
export function userModelClassSpend(
  events: UsageEventRow[],
  limit = 15
): UserModelClassSpend[] {
  const map = new Map<string, UserModelClassSpend>();
  for (const e of events) {
    const email = (e.email || "").trim();
    if (!email) continue;
    addEventToClassRow(map, email, e);
  }
  return [...map.values()]
    .sort((a, b) => b.fastCents + b.maxCents - (a.fastCents + a.maxCents))
    .slice(0, limit);
}

function emptyClassRow(email: string): UserModelClassSpend {
  return {
    email,
    fastCents: 0,
    maxCents: 0,
    otherCents: 0,
    fastReqs: 0,
    maxReqs: 0,
    otherReqs: 0,
  };
}

function addEventToClassRow(
  map: Map<string, UserModelClassSpend>,
  email: string,
  e: UsageEventRow
) {
  const row = map.get(email) ?? emptyClassRow(email);
  const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
  const cls = classifyModelSpeed(e.model);
  if (cls === "fast") {
    row.fastCents += cost;
    row.fastReqs += 1;
  } else if (cls === "max") {
    row.maxCents += cost;
    row.maxReqs += 1;
  } else {
    row.otherCents += cost;
    row.otherReqs += 1;
  }
  map.set(email, row);
}

/** Build Fast/Max/Other rows in given email order (e.g. spend leaderboard). */
export function classSpendInOrder(
  emails: string[],
  events: UsageEventRow[]
): UserModelClassSpend[] {
  const map = new Map<string, UserModelClassSpend>();
  for (const email of emails) map.set(email, emptyClassRow(email));
  for (const e of events) {
    const email = (e.email || "").trim();
    if (!email || !map.has(email)) continue;
    addEventToClassRow(map, email, e);
  }
  return emails.map((email) => map.get(email)!);
}

export async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

export type ExactClassSpendResult = {
  rows: UserModelClassSpend[];
  /** Emails where API total > events fetched (capped pages). */
  partialEmails: string[];
  /** Per-email events (for cache reuse / preset slice). */
  eventsByEmail: Map<string, { events: UsageEventRow[]; total: number; complete: boolean }>;
};

/**
 * Exact Fast/Max for a small email list: filtered events per user, concurrency-limited.
 * Paginates until complete or maxPages (default 20 = 2k events/user safety cap).
 */
export async function fetchExactClassSpend(
  key: string,
  emails: string[],
  startMs: number,
  endMs: number,
  opts: { concurrency?: number; maxPages?: number; pageSize?: number } = {}
): Promise<ExactClassSpendResult> {
  const concurrency = opts.concurrency ?? 3;
  const maxPages = opts.maxPages ?? 20;
  const pageSize = opts.pageSize ?? 100;
  const eventsByEmail = new Map<
    string,
    { events: UsageEventRow[]; total: number; complete: boolean }
  >();
  const partialEmails: string[] = [];

  await mapPool(emails, concurrency, async (email) => {
    const { events, total } = await fetchAdminUsageEvents(key, startMs, endMs, {
      email,
      maxPages,
      pageSize,
    });
    const complete = total === 0 || events.length >= total;
    eventsByEmail.set(email, { events, total, complete });
    if (!complete) partialEmails.push(email);
  });

  const merged: UsageEventRow[] = [];
  for (const email of emails) {
    const hit = eventsByEmail.get(email);
    if (hit) merged.push(...hit.events);
  }
  return {
    rows: classSpendInOrder(emails, merged),
    partialEmails,
    eventsByEmail,
  };
}
