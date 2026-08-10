import type { UsageSnapshot } from "./types";

export type ModelAgg = {
  model: string;
  tier: number; // 1 = Other Models, 2 = Cursor Models (observed)
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  totalCents: number;
};

export type UsageEventRow = {
  timestamp: number;
  model: string;
  kind: string;
  typeLabel: "Included" | "On-Demand" | "Other";
  tokens: number;
  costLabel: string;
  chargedCents: number | null;
  /** tokenUsage.totalCents — usage value (not always billed). */
  usageCents: number;
  conversationId: string | null;
  isHeadless: boolean;
  /** Present on Admin API team events when available. */
  email?: string | null;
};

export type DailySpendPoint = {
  dayKey: string; // YYYY-MM-DD UTC
  label: string; // e.g. Wed 11
  spendCents: number;
  requests: number;
  costPerReqCents: number; // 0 if no requests
  /** Highest-cost chat that day (if conversationId present). */
  topChatId: string | null;
  topChatCents: number;
};

export type ChatSpendPoint = {
  conversationId: string;
  label: string;
  spendCents: number;
  requests: number;
  models: string[];
  lastTs: number;
};

/** One day of chat-stacked spend (X=date like daily spend). */
export type ChatDailyStackDay = {
  dayKey: string;
  label: string;
  totalCents: number;
  /** Bottom → top in the stack. */
  segments: { conversationId: string; spendCents: number }[];
};

export type ChatDailyStackedSeries = {
  days: ChatDailyStackDay[];
  /** Legend order: top chats then optional "__other__". */
  chatIds: string[];
};

export type AggregatedUsage = {
  models: ModelAgg[];
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheWriteTokens: number;
  totalCacheReadTokens: number;
  totalCostCents: number;
  startMs: number;
  endMs: number;
};

export type EventsPage = {
  total: number;
  events: UsageEventRow[];
};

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

export function displayModelName(model: string): string {
  if (model === "default") return "auto";
  return model;
}

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    const rounded = Math.round(m * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}m` : `${rounded.toFixed(1)}m`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    const rounded = Math.round(k * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}k` : `${rounded.toFixed(1)}k`;
  }
  return String(Math.round(n));
}

export function formatUsdFromCents(cents: number): string {
  return `US$${(cents / 100).toFixed(2)}`;
}

export function parseAggregated(json: unknown, startMs: number, endMs: number): AggregatedUsage {
  if (!isRecord(json)) {
    return {
      models: [],
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheWriteTokens: 0,
      totalCacheReadTokens: 0,
      totalCostCents: 0,
      startMs,
      endMs,
    };
  }
  const aggs = Array.isArray(json.aggregations) ? json.aggregations : [];
  const byModel = new Map<string, ModelAgg>();
  for (const raw of aggs) {
    if (!isRecord(raw)) continue;
    const inputTokens = num(raw.inputTokens);
    const outputTokens = num(raw.outputTokens);
    const cacheWriteTokens = num(raw.cacheWriteTokens);
    const cacheReadTokens = num(raw.cacheReadTokens);
    const model = str(raw.modelIntent) || "unknown";
    const tier = num(raw.tier) || 0;
    const totalCents = num(raw.totalCents);
    const totalTokens = inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens;
    const prev = byModel.get(model);
    if (prev) {
      // Same model can appear twice (tier 1 + tier 2) — merge for display
      prev.inputTokens += inputTokens;
      prev.outputTokens += outputTokens;
      prev.cacheWriteTokens += cacheWriteTokens;
      prev.cacheReadTokens += cacheReadTokens;
      prev.totalTokens += totalTokens;
      prev.totalCents += totalCents;
      if (tier === 2) prev.tier = 2; // prefer Cursor tier if either row is
    } else {
      byModel.set(model, {
        model,
        tier,
        inputTokens,
        outputTokens,
        cacheWriteTokens,
        cacheReadTokens,
        totalTokens,
        totalCents,
      });
    }
  }
  const models = [...byModel.values()];
  models.sort((a, b) => b.totalTokens - a.totalTokens);
  return {
    models,
    totalInputTokens: num(json.totalInputTokens),
    totalOutputTokens: num(json.totalOutputTokens),
    totalCacheWriteTokens: num(json.totalCacheWriteTokens),
    totalCacheReadTokens: num(json.totalCacheReadTokens),
    totalCostCents: num(json.totalCostCents),
    startMs,
    endMs,
  };
}

export function parseEvents(json: unknown): EventsPage {
  if (!isRecord(json)) return { total: 0, events: [] };
  const rows = Array.isArray(json.usageEventsDisplay) ? json.usageEventsDisplay : [];
  const events: UsageEventRow[] = [];
  for (const raw of rows) {
    if (!isRecord(raw)) continue;
    const kind = str(raw.kind);
    let typeLabel: UsageEventRow["typeLabel"] = "Other";
    if (kind.includes("INCLUDED")) typeLabel = "Included";
    else if (kind.includes("USAGE_BASED") || kind.includes("ON_DEMAND")) typeLabel = "On-Demand";

    const tu = isRecord(raw.tokenUsage) ? raw.tokenUsage : {};
    const tokens =
      num(tu.inputTokens) +
      num(tu.outputTokens) +
      num(tu.cacheWriteTokens) +
      num(tu.cacheReadTokens);

    const usageBased = str(raw.usageBasedCosts);
    const charged = raw.chargedCents != null ? num(raw.chargedCents) : null;
    const usageCents = num(tu.totalCents);
    let costLabel = "-";
    if (usageBased && usageBased !== "-") costLabel = usageBased.startsWith("$") ? `US${usageBased}` : usageBased;
    else if (typeLabel === "On-Demand" && charged != null && charged > 0) {
      costLabel = formatUsdFromCents(charged);
    }

    events.push({
      timestamp: num(raw.timestamp),
      model: str(raw.model) || "unknown",
      kind,
      typeLabel,
      tokens,
      costLabel,
      chargedCents: charged,
      usageCents,
      conversationId: str(raw.conversationId) || null,
      isHeadless: raw.isHeadless === true,
    });
  }
  return { total: num(json.totalUsageEventsCount) || events.length, events };
}

export type RangePreset = "1d" | "7d" | "30d" | "mtd" | "cycle";

export function rangeForPreset(
  preset: RangePreset,
  snapshot: UsageSnapshot | null,
  now = Date.now()
): { startMs: number; endMs: number; label: string } {
  const endMs = now;
  let startMs = endMs;
  if (preset === "1d") startMs = endMs - 86_400_000;
  else if (preset === "7d") startMs = endMs - 7 * 86_400_000;
  else if (preset === "30d") startMs = endMs - 30 * 86_400_000;
  else if (preset === "mtd") {
    const d = new Date(now);
    startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  } else if (preset === "cycle" && snapshot?.billingCycleStart) {
    startMs = Date.parse(snapshot.billingCycleStart);
    const end = snapshot.billingCycleEnd ? Date.parse(snapshot.billingCycleEnd) : endMs;
    return {
      startMs,
      endMs: Number.isFinite(end) ? Math.min(end, endMs) : endMs,
      label: formatRangeLabel(startMs, Number.isFinite(end) ? Math.min(end, endMs) : endMs),
    };
  }
  return { startMs, endMs, label: formatRangeLabel(startMs, endMs) };
}

function formatRangeLabel(startMs: number, endMs: number): string {
  const fmt = (ms: number) =>
    new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `${fmt(startMs)} – ${fmt(endMs)}`;
}

/** Per-model share of window tokens + cost (for panel). */
export function modelShares(models: ModelAgg[]): {
  model: string;
  tokens: number;
  tokenPct: number;
  costCents: number;
  costPct: number;
}[] {
  const totalTokens = models.reduce((s, m) => s + m.totalTokens, 0);
  const totalCost = models.reduce((s, m) => s + m.totalCents, 0);
  return models
    .slice()
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .map((m) => ({
      model: displayModelName(m.model),
      tokens: m.totalTokens,
      tokenPct: totalTokens > 0 ? (m.totalTokens / totalTokens) * 100 : 0,
      costCents: m.totalCents,
      costPct: totalCost > 0 ? (m.totalCents / totalCost) * 100 : 0,
    }));
}

/** Background agent vs interactive cost split from events. */
export function agentCostSplit(events: UsageEventRow[]): {
  agentCostCents: number;
  agentTokens: number;
  agentRequests: number;
  interactiveCostCents: number;
  interactiveTokens: number;
  interactiveRequests: number;
} {
  let agentCostCents = 0, agentTokens = 0, agentRequests = 0;
  let interactiveCostCents = 0, interactiveTokens = 0, interactiveRequests = 0;
  for (const e of events) {
    const cost = e.chargedCents ?? 0;
    if (e.isHeadless) {
      agentCostCents += cost;
      agentTokens += e.tokens;
      agentRequests++;
    } else {
      interactiveCostCents += cost;
      interactiveTokens += e.tokens;
      interactiveRequests++;
    }
  }
  return { agentCostCents, agentTokens, agentRequests, interactiveCostCents, interactiveTokens, interactiveRequests };
}

/** Bucket events into UTC days for the daily spend chart. */
export function buildDailySpendSeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number
): DailySpendPoint[] {
  const byDay = new Map<
    string,
    { spendCents: number; requests: number; byChat: Map<string, number> }
  >();
  const startDay = utcDayStart(startMs);
  const endDay = utcDayStart(endMs);

  for (let t = startDay; t <= endDay; t += 86_400_000) {
    byDay.set(dayKey(t), { spendCents: 0, requests: 0, byChat: new Map() });
  }

  for (const e of events) {
    if (!Number.isFinite(e.timestamp) || e.timestamp < startMs || e.timestamp > endMs) continue;
    const key = dayKey(e.timestamp);
    const row = byDay.get(key) ?? { spendCents: 0, requests: 0, byChat: new Map() };
    const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
    row.spendCents += cost;
    row.requests += 1;
    if (e.conversationId) {
      row.byChat.set(e.conversationId, (row.byChat.get(e.conversationId) ?? 0) + cost);
    }
    byDay.set(key, row);
  }

  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, v]) => {
      let topChatId: string | null = null;
      let topChatCents = 0;
      for (const [id, c] of v.byChat) {
        if (c > topChatCents) {
          topChatCents = c;
          topChatId = id;
        }
      }
      return {
        dayKey: key,
        label: dayLabel(key),
        spendCents: v.spendCents,
        requests: v.requests,
        costPerReqCents: v.requests > 0 ? v.spendCents / v.requests : 0,
        topChatId,
        topChatCents,
      };
    });
}

/** Top chats by usage cost in the window. */
export function buildChatSpendSeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  limit = 12
): ChatSpendPoint[] {
  const byChat = new Map<
    string,
    { spendCents: number; requests: number; models: Set<string>; lastTs: number }
  >();
  for (const e of events) {
    if (!Number.isFinite(e.timestamp) || e.timestamp < startMs || e.timestamp > endMs) continue;
    const id = e.conversationId || `no-chat:${dayKey(e.timestamp)}`;
    const row = byChat.get(id) ?? {
      spendCents: 0,
      requests: 0,
      models: new Set<string>(),
      lastTs: 0,
    };
    const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
    row.spendCents += cost;
    row.requests += 1;
    row.models.add(displayModelName(e.model));
    row.lastTs = Math.max(row.lastTs, e.timestamp);
    byChat.set(id, row);
  }

  return [...byChat.entries()]
    .map(([conversationId, v]) => ({
      conversationId,
      label: shortChatLabel(conversationId),
      spendCents: v.spendCents,
      requests: v.requests,
      models: [...v.models].slice(0, 3),
      lastTs: v.lastTs,
    }))
    .sort((a, b) => b.spendCents - a.spendCents)
    .slice(0, limit);
}

/**
 * Daily series keyed by an id (chat, model, …): X = UTC day, Y = cost per key.
 * Top `topN` keys kept; rest rolled into "__other__".
 */
export function buildDailyKeyedSeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  keyOf: (e: UsageEventRow) => string,
  topN = 6
): ChatDailyStackedSeries {
  const startDay = utcDayStart(startMs);
  const endDay = utcDayStart(endMs);
  const byDay = new Map<string, Map<string, number>>();
  const totals = new Map<string, number>();

  for (let t = startDay; t <= endDay; t += 86_400_000) {
    byDay.set(dayKey(t), new Map());
  }

  for (const e of events) {
    if (!Number.isFinite(e.timestamp) || e.timestamp < startMs || e.timestamp > endMs) continue;
    const id = keyOf(e);
    if (!id) continue;
    const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
    if (cost <= 0) continue;
    const key = dayKey(e.timestamp);
    const day = byDay.get(key) ?? new Map();
    day.set(id, (day.get(id) ?? 0) + cost);
    byDay.set(key, day);
    totals.set(id, (totals.get(id) ?? 0) + cost);
  }

  const topIds = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(1, topN))
    .map(([id]) => id);
  const topSet = new Set(topIds);
  const hasOther = [...totals.keys()].some((id) => !topSet.has(id));
  const chatIds = hasOther ? [...topIds, "__other__"] : topIds;

  const days: ChatDailyStackDay[] = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, dayMap]) => {
      const segMap = new Map<string, number>();
      for (const [id, cents] of dayMap) {
        const bucket = topSet.has(id) ? id : "__other__";
        segMap.set(bucket, (segMap.get(bucket) ?? 0) + cents);
      }
      const segments = chatIds
        .map((id) => ({ conversationId: id, spendCents: segMap.get(id) ?? 0 }))
        .filter((s) => s.spendCents > 0);
      const totalCents = segments.reduce((s, x) => s + x.spendCents, 0);
      return { dayKey: key, label: dayLabel(key), totalCents, segments };
    });

  return { days, chatIds };
}

/** Daily stacked spend by chat. */
export function buildChatDailyStackedSeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  topN = 6
): ChatDailyStackedSeries {
  return buildDailyKeyedSeries(
    events,
    startMs,
    endMs,
    (e) => e.conversationId || `no-chat:${dayKey(e.timestamp)}`,
    topN
  );
}

/** Daily spend by model (for cost-spike-by-model view). */
export function buildModelDailySeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  topN = 6
): ChatDailyStackedSeries {
  return buildDailyKeyedSeries(
    events,
    startMs,
    endMs,
    (e) => displayModelName(e.model) || "unknown",
    topN
  );
}

/** Daily spend by chat×model pair (which chat + which model drove cost). */
export function buildChatModelPairDailySeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  topN = 6
): ChatDailyStackedSeries {
  return buildDailyKeyedSeries(
    events,
    startMs,
    endMs,
    (e) => {
      const chat = e.conversationId || `no-chat:${dayKey(e.timestamp)}`;
      const model = displayModelName(e.model) || "unknown";
      return `${chat}\t${model}`;
    },
    topN
  );
}

/** Top models by usage cost in the window (ranking table). */
export function buildModelSpendSeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  limit = 12
): ChatSpendPoint[] {
  const byModel = new Map<
    string,
    { spendCents: number; requests: number; lastTs: number }
  >();
  for (const e of events) {
    if (!Number.isFinite(e.timestamp) || e.timestamp < startMs || e.timestamp > endMs) continue;
    const id = displayModelName(e.model) || "unknown";
    const row = byModel.get(id) ?? { spendCents: 0, requests: 0, lastTs: 0 };
    const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
    row.spendCents += cost;
    row.requests += 1;
    row.lastTs = Math.max(row.lastTs, e.timestamp);
    byModel.set(id, row);
  }
  return [...byModel.entries()]
    .map(([model, v]) => ({
      conversationId: model,
      label: model,
      spendCents: v.spendCents,
      requests: v.requests,
      models: [model],
      lastTs: v.lastTs,
    }))
    .sort((a, b) => b.spendCents - a.spendCents)
    .slice(0, limit);
}

/** Top chat×model pairs by cost. */
export function buildChatModelPairSpendSeries(
  events: UsageEventRow[],
  startMs: number,
  endMs: number,
  limit = 12
): ChatSpendPoint[] {
  const byPair = new Map<
    string,
    { spendCents: number; requests: number; lastTs: number; model: string; chat: string }
  >();
  for (const e of events) {
    if (!Number.isFinite(e.timestamp) || e.timestamp < startMs || e.timestamp > endMs) continue;
    const chat = e.conversationId || `no-chat:${dayKey(e.timestamp)}`;
    const model = displayModelName(e.model) || "unknown";
    const id = `${chat}\t${model}`;
    const row = byPair.get(id) ?? {
      spendCents: 0,
      requests: 0,
      lastTs: 0,
      model,
      chat,
    };
    const cost = e.usageCents > 0 ? e.usageCents : e.chargedCents ?? 0;
    row.spendCents += cost;
    row.requests += 1;
    row.lastTs = Math.max(row.lastTs, e.timestamp);
    byPair.set(id, row);
  }
  return [...byPair.entries()]
    .map(([id, v]) => ({
      conversationId: id,
      label: `${shortChatLabel(v.chat)} · ${v.model}`,
      spendCents: v.spendCents,
      requests: v.requests,
      models: [v.model],
      lastTs: v.lastTs,
    }))
    .sort((a, b) => b.spendCents - a.spendCents)
    .slice(0, limit);
}

/** Split pair key "chatId\\tmodel" → parts. */
export function splitChatModelPairKey(id: string): { chatId: string; model: string } | null {
  const i = id.indexOf("\t");
  if (i <= 0) return null;
  return { chatId: id.slice(0, i), model: id.slice(i + 1) };
}

export function shortChatLabel(id: string): string {
  if (id === "__other__") return "Other";
  if (id.startsWith("no-chat:")) return `Ungrouped · ${id.slice(8)}`;
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

function utcDayStart(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function dayLabel(key: string): string {
  const t = Date.parse(`${key}T00:00:00.000Z`);
  return new Date(t).toLocaleDateString("en-US", {
    weekday: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Split models into Cursor (tier 2) vs Other (tier 1), fallback by name heuristics */
export function groupModels(models: ModelAgg[]): {
  cursor: ModelAgg[];
  other: ModelAgg[];
  cursorTotal: number;
  otherTotal: number;
} {
  const cursor: ModelAgg[] = [];
  const other: ModelAgg[] = [];
  for (const m of models) {
    if (m.tier === 2) cursor.push(m);
    else if (m.tier === 1) other.push(m);
    else {
      const n = m.model.toLowerCase();
      if (
        n === "default" ||
        n.startsWith("composer") ||
        n.startsWith("cursor-") ||
        n.startsWith("grok") ||
        n === "auto" ||
        n.startsWith("auto-")
      ) {
        cursor.push(m);
      } else {
        other.push(m);
      }
    }
  }
  return {
    cursor,
    other,
    cursorTotal: cursor.reduce((s, m) => s + m.totalTokens, 0),
    otherTotal: other.reduce((s, m) => s + m.totalTokens, 0),
  };
}
