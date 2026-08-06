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
  isHeadless: boolean;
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
