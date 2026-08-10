import * as vscode from "vscode";
import { readAccessToken } from "./auth";
import { fetchAggregatedUsageRaw, fetchUsageEventsRaw } from "./api";
import {
  agentCostSplit,
  buildChatDailyStackedSeries,
  buildChatModelPairDailySeries,
  buildChatModelPairSpendSeries,
  buildChatSpendSeries,
  buildDailySpendSeries,
  buildModelDailySeries,
  buildModelSpendSeries,
  displayModelName,
  formatTokenCount,
  formatUsdFromCents,
  groupModels,
  modelShares,
  parseAggregated,
  parseEvents,
  rangeForPreset,
  shortChatLabel,
  splitChatModelPairKey,
  type AggregatedUsage,
  type ChatDailyStackedSeries,
  type ChatSpendPoint,
  type DailySpendPoint,
  type EventsPage,
  type RangePreset,
  type UsageEventRow,
} from "./dashboardData";
import {
  chatDisplayLabel,
  loadConversationTitles,
  truncateLabel,
} from "./conversationTitles";
import {
  analyzeBestPractices,
  parsePracticeEvents,
  type PracticeFinding,
} from "./bestPractices";
import {
  cycleCountdown,
  cycleProgressRatio,
  formatCycleDate,
} from "./format";
import type { SpendDelta } from "./history";
import type { UsageSnapshot } from "./types";

type PanelDeps = {
  getSnapshot: () => UsageSnapshot | null;
  getPlanHint: () => string | undefined;
  getDelta: () => SpendDelta | null;
  getFindings: () => PracticeFinding[];
  getPracticeConfig: () => {
    lookbackHours: number;
    config: import("./bestPractices").PracticeConfig;
  };
  getApiBaseUrl: () => string;
  getStateDbPath: () => string;
  getSessionCost?: () => number | null;
  getPrevCycleCents?: () => number | null;
  openAdmin?: () => void;
};

type ChartPreset = "7d" | "14d" | "30d" | "cycle";
type SeriesGroup = "chat" | "model" | "pair";

type ChartEventCache = {
  fetchedAt: number;
  startMs: number;
  endMs: number;
  events: UsageEventRow[];
};

let panel: vscode.WebviewPanel | undefined;
let lastChartPreset: ChartPreset = "7d";
let lastSeriesGroup: SeriesGroup = "chat";
/** One wide fetch covers all chart filters; slice in memory. */
let chartEventCache: ChartEventCache | null = null;
let chartWarmPromise: Promise<void> | null = null;

export function openUsagePanel(deps: PanelDeps) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    void loadAndRender(panel, deps, "cycle");
    return;
  }

  panel = vscode.window.createWebviewPanel(
    "cursorUsagePanel",
    "Cursor Usage",
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true }
  );

  panel.onDidDispose(() => {
    panel = undefined;
  });

  panel.webview.onDidReceiveMessage(async (msg) => {
    if (!panel) return;
    if (msg?.type === "setRange") {
      await loadAndRender(panel, deps, msg.preset as RangePreset);
    } else if (msg?.type === "openDashboard") {
      void vscode.env.openExternal(vscode.Uri.parse("https://cursor.com/dashboard/usage"));
    } else if (msg?.type === "openAdmin") {
      deps.openAdmin?.();
    } else if (msg?.type === "refresh") {
      await loadAndRender(panel, deps, (msg.preset as RangePreset) || "cycle");
    } else if (msg?.type === "loadChart" || msg?.type === "setChartRange") {
      const chartPreset = (msg.chartPreset as ChartPreset) || lastChartPreset;
      lastChartPreset = chartPreset;
      if (msg.seriesGroup === "chat" || msg.seriesGroup === "model" || msg.seriesGroup === "pair") {
        lastSeriesGroup = msg.seriesGroup;
      }
      await loadChartOnly(panel, deps, chartPreset, false);
    } else if (msg?.type === "setSeriesGroup") {
      if (msg.seriesGroup === "chat" || msg.seriesGroup === "model" || msg.seriesGroup === "pair") {
        lastSeriesGroup = msg.seriesGroup;
      }
      await loadChartOnly(panel, deps, lastChartPreset, false);
    } else if (msg?.type === "refreshChart") {
      const chartPreset = (msg.chartPreset as ChartPreset) || lastChartPreset;
      lastChartPreset = chartPreset;
      await loadChartOnly(panel, deps, chartPreset, true);
    }
  });

  void loadAndRender(panel, deps, "cycle");
}

async function loadAndRender(
  p: vscode.WebviewPanel,
  deps: PanelDeps,
  preset: RangePreset
) {
  p.webview.html = loadingHtml();
  try {
    const snapshot = deps.getSnapshot();
    const range = rangeForPreset(preset, snapshot);
    const token = await readAccessToken(deps.getStateDbPath());
    if (!token) {
      p.webview.html = errorHtml("Not signed in. Open Cursor account, then refresh.");
      return;
    }
    const base = deps.getApiBaseUrl();
    const bp = deps.getPracticeConfig();
    const now = Date.now();
    const bpStart = now - bp.lookbackHours * 3_600_000;
    const [aggRaw, evRaw, bpRaw] = await Promise.all([
      fetchAggregatedUsageRaw(base, token, range.startMs, range.endMs),
      fetchUsageEventsRaw(base, token, range.startMs, range.endMs, 1, 40),
      fetchUsageEventsRaw(base, token, bpStart, now, 1, 200),
    ]);
    const agg = parseAggregated(aggRaw, range.startMs, range.endMs);
    const events = parseEvents(evRaw);
    const findings = analyzeBestPractices(parsePracticeEvents(bpRaw), bp.config);
    p.webview.html = renderHtml({
      snapshot,
      planHint: deps.getPlanHint(),
      delta: deps.getDelta(),
      agg,
      events,
      findings,
      bpLookbackHours: bp.lookbackHours,
      preset,
      rangeLabel: range.label,
      sessionCostCents: deps.getSessionCost?.() ?? null,
      prevCycleCents: deps.getPrevCycleCents?.() ?? null,
      chartPreset: lastChartPreset,
      showAdmin: !!deps.openAdmin,
    });
    void loadChartOnly(p, deps, lastChartPreset, false);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    p.webview.html = errorHtml(msg);
  }
}

function chartRangeMs(
  chartPreset: ChartPreset,
  snapshot: UsageSnapshot | null,
  now = Date.now()
): { startMs: number; endMs: number } {
  const endMs = now;
  if (chartPreset === "7d") return { startMs: endMs - 7 * 86_400_000, endMs };
  if (chartPreset === "14d") return { startMs: endMs - 14 * 86_400_000, endMs };
  if (chartPreset === "30d") return { startMs: endMs - 30 * 86_400_000, endMs };
  if (snapshot?.billingCycleStart) {
    const start = Date.parse(snapshot.billingCycleStart);
    if (Number.isFinite(start)) return { startMs: start, endMs };
  }
  return { startMs: endMs - 30 * 86_400_000, endMs };
}

/** Widest window we need so 7d/14d/30d/cycle all slice from one cache. */
function wideChartWindow(
  snapshot: UsageSnapshot | null,
  now = Date.now()
): { startMs: number; endMs: number } {
  const monthStart = now - 30 * 86_400_000;
  let cycleStart = monthStart;
  if (snapshot?.billingCycleStart) {
    const s = Date.parse(snapshot.billingCycleStart);
    if (Number.isFinite(s)) cycleStart = s;
  }
  return { startMs: Math.min(monthStart, cycleStart), endMs: now };
}

function cacheCovers(cache: ChartEventCache, needStart: number, now: number): boolean {
  // Keep serving cache until Refresh — filters must stay instant
  return cache.startMs <= needStart + 60_000 && cache.endMs >= now - 5 * 60_000;
}

async function ensureChartEventCache(
  deps: PanelDeps,
  forceRefresh: boolean
): Promise<ChartEventCache> {
  const now = Date.now();
  const wide = wideChartWindow(deps.getSnapshot(), now);
  if (!forceRefresh && chartEventCache && cacheCovers(chartEventCache, wide.startMs, now)) {
    return chartEventCache;
  }
  if (!forceRefresh && chartWarmPromise) {
    await chartWarmPromise;
    if (chartEventCache && cacheCovers(chartEventCache, wide.startMs, now)) {
      return chartEventCache;
    }
  }
  if (forceRefresh && chartWarmPromise) {
    await chartWarmPromise.catch(() => undefined);
  }

  const token = await readAccessToken(deps.getStateDbPath());
  if (!token) throw new Error("Not signed in");

  const run = (async () => {
    // One fetch covers Week/2w/Month/Cycle; slice in memory per filter
    const events = await fetchEventsForChart(
      deps.getApiBaseUrl(),
      token,
      wide.startMs,
      wide.endMs,
      24
    );
    chartEventCache = {
      fetchedAt: Date.now(),
      startMs: wide.startMs,
      endMs: wide.endMs,
      events,
    };
  })();

  chartWarmPromise = run.finally(() => {
    chartWarmPromise = null;
  });
  await chartWarmPromise;
  if (!chartEventCache) throw new Error("Chart cache empty");
  return chartEventCache;
}

async function loadChartOnly(
  p: vscode.WebviewPanel,
  deps: PanelDeps,
  chartPreset: ChartPreset,
  forceRefresh: boolean
) {
  try {
    const cache = await ensureChartEventCache(deps, forceRefresh);
    const { startMs, endMs } = chartRangeMs(chartPreset, deps.getSnapshot());
    const events = cache.events.filter(
      (e) => e.timestamp >= startMs && e.timestamp <= endMs
    );
    const points = buildDailySpendSeries(events, startMs, endMs);
    const seriesGroup = lastSeriesGroup;
    let stacked: ChatDailyStackedSeries;
    let ranks: ChatSpendPoint[];
    if (seriesGroup === "model") {
      stacked = buildModelDailySeries(events, startMs, endMs, 6);
      ranks = buildModelSpendSeries(events, startMs, endMs, 12);
    } else if (seriesGroup === "pair") {
      stacked = buildChatModelPairDailySeries(events, startMs, endMs, 6);
      ranks = buildChatModelPairSpendSeries(events, startMs, endMs, 12);
    } else {
      stacked = buildChatDailyStackedSeries(events, startMs, endMs, 6);
      ranks = buildChatSpendSeries(events, startMs, endMs, 12);
    }
    const titles = await loadConversationTitles(deps.getStateDbPath(), forceRefresh);
    if (seriesGroup === "chat") {
      for (const c of ranks) {
        c.label = chatDisplayLabel(c.conversationId, titles);
      }
    } else if (seriesGroup === "pair") {
      for (const c of ranks) {
        const parts = splitChatModelPairKey(c.conversationId);
        if (parts) {
          c.label = `${truncateLabel(chatDisplayLabel(parts.chatId, titles), 32)} · ${parts.model}`;
        }
      }
    }
    const ageMin = Math.max(0, Math.round((Date.now() - cache.fetchedAt) / 60_000));
    void p.webview.postMessage({
      type: "chartReady",
      html: chartsBlock(points, ranks, stacked, chartPreset, ageMin, titles, seriesGroup),
      chartPreset,
      seriesGroup,
      fromCache: !forceRefresh,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    void p.webview.postMessage({
      type: "chartReady",
      html: `<div class="card"><h2>Daily spend</h2><p class="muted">Chart failed: ${esc(msg)}</p></div>`,
      chartPreset,
    });
  }
}

/** Paginate usage events for chart cache. */
async function fetchEventsForChart(
  base: string,
  token: string,
  startMs: number,
  endMs: number,
  maxPages = 12
): Promise<UsageEventRow[]> {
  const out: UsageEventRow[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const raw = await fetchUsageEventsRaw(base, token, startMs, endMs, page, 100);
    const pageData = parseEvents(raw);
    out.push(...pageData.events);
    if (page * 100 >= pageData.total || pageData.events.length < 100) break;
  }
  return out;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function usd(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 && cents >= 10000 ? 0 : 2)}`;
}

function meterRow(
  label: string,
  pct: number | null,
  value: string,
  tone: "inc" | "od" | "team" | "bonus" | "muted" = "inc",
  hint?: string
): string {
  const fill = pct == null ? 0 : Math.min(100, Math.max(0, pct));
  return `<div class="meter">
    <div class="meter-head">
      <span>${esc(label)}</span>
      <span class="num"><strong>${esc(value)}</strong></span>
    </div>
    ${hint ? `<p class="meter-hint">${esc(hint)}</p>` : ""}
    <div class="track"><div class="fill ${tone}" style="width:${fill.toFixed(1)}%"></div></div>
  </div>`;
}

function summaryCard(snapshot: UsageSnapshot | null, delta: SpendDelta | null, planHint?: string, prevCycleCents?: number | null): string {
  if (!snapshot || snapshot.kind === "unknown") {
    return `<div class="card"><p class="muted">No period snapshot yet.</p></div>`;
  }

  const realCostCents = snapshot.onDemandUsedCents ?? 0;
  const grossCents = snapshot.totalSpendCents ?? (snapshot.used ?? 0);

  const rows: string[] = [];

  // Total usage
  if (grossCents > 0) {
    rows.push(`<div class="kv"><span>Total usage this cycle</span><strong>${usd(grossCents)}</strong></div>`);
  }

  // Included allowance
  if (snapshot.used != null && snapshot.limit != null && snapshot.limit > 0) {
    const pct = Math.min(100, (snapshot.used / snapshot.limit) * 100);
    const left = Math.max(0, snapshot.limit - snapshot.used);
    rows.push(`<div class="meter">
      <div class="meter-head"><span>Included allowance</span><span class="num"><strong>${usd(snapshot.used)} / ${usd(snapshot.limit)}</strong></span></div>
      <div class="track"><div class="fill inc" style="width:${pct.toFixed(1)}%"></div></div>
      ${left <= 0 ? `<p class="meter-hint">Used up. Usage continues from bonus or on-demand.</p>` : `<p class="meter-hint">${usd(left)} remaining</p>`}
    </div>`);
  }

  // Free bonus
  if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
    rows.push(`<div class="kv"><span>Free bonus (not billed)</span><strong>${usd(snapshot.bonusSpendCents)}</strong></div>`);
  }

  // On-demand (the extra bill)
  rows.push(`<div class="kv"><span>On-demand (billed extra)</span><strong class="${realCostCents > 0 ? "od-text" : ""}">${usd(realCostCents)}</strong></div>`);
  if (prevCycleCents != null) {
    rows.push(`<div class="kv muted-row"><span>Last cycle on-demand</span><strong>${usd(prevCycleCents)}</strong></div>`);
  }

  // Team pool
  if (snapshot.teamPoolUsedCents != null && snapshot.teamPoolLimitCents != null && snapshot.teamPoolLimitCents > 0) {
    const pct = Math.min(100, (snapshot.teamPoolUsedCents / snapshot.teamPoolLimitCents) * 100);
    rows.push(`<div class="meter" style="margin-top:8px">
      <div class="meter-head"><span>Team pool (shared)</span><span class="num"><strong>${usd(snapshot.teamPoolUsedCents)} / ${usd(snapshot.teamPoolLimitCents)}</strong></span></div>
      <div class="track"><div class="fill team" style="width:${pct.toFixed(1)}%"></div></div>
    </div>`);
  }

  return `<div class="card">
    <h2>This cycle</h2>
    ${rows.join("")}
    ${planHint ? `<p class="muted" style="margin:12px 0 0;font-size:11px">${esc(planHint)}</p>` : ""}
  </div>`;
}

function usageActivityCard(snapshot: UsageSnapshot | null, agg: AggregatedUsage): string {
  const gross = snapshot?.totalSpendCents ?? 0;
  const todayCents = agg.totalCostCents ?? 0;
  return `<div class="card">
    <p class="subh" style="margin-top:0">USAGE ACTIVITY (NOT WHAT GETS BILLED)</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px">
      <div style="padding:10px;border:1px solid var(--border);border-radius:8px;text-align:center">
        <div style="font-size:11px;color:var(--muted);margin-bottom:4px">WINDOW</div>
        <div style="font-size:18px;font-weight:600">${usd(todayCents)}</div>
      </div>
      <div style="padding:10px;border:1px solid var(--border);border-radius:8px;text-align:center">
        <div style="font-size:11px;color:var(--muted);margin-bottom:4px">THIS CYCLE (GROSS)</div>
        <div style="font-size:18px;font-weight:600">${usd(gross)}</div>
      </div>
    </div>
    <p class="muted" style="margin:10px 0 0;font-size:11px">Shows how much Cursor is being used. Most is covered by quota.</p>
  </div>`;
}

function cycleCard(snapshot: UsageSnapshot | null): string {
  if (!snapshot) {
    return `<div class="card"><h2>Billing cycle</h2><p class="muted">Unknown</p></div>`;
  }
  const start = formatCycleDate(snapshot.billingCycleStart);
  const end = formatCycleDate(snapshot.billingCycleEnd);
  const reset = cycleCountdown(snapshot.billingCycleEnd);
  const ratio = cycleProgressRatio(snapshot.billingCycleStart, snapshot.billingCycleEnd);
  const pct = ratio == null ? null : ratio * 100;
  const membership = snapshot.membershipType ? esc(snapshot.membershipType) : null;

  return `<div class="card">
    <h2>Billing cycle</h2>
    <div class="kv"><span>Started</span><strong>${esc(start ?? "-")}</strong></div>
    <div class="kv"><span>Resets</span><strong>${esc(end ?? "-")}</strong></div>
    <div class="kv"><span>Countdown</span><strong>${esc(reset ?? "-")}</strong></div>
    ${membership ? `<div class="kv"><span>Plan</span><strong>${membership}</strong></div>` : ""}
    ${
      pct != null
        ? meterRow("Cycle elapsed", pct, `${pct.toFixed(0)}% through period`, "muted")
        : ""
    }
  </div>`;
}

function modelTableRows(allModels: ReturnType<typeof modelShares>): string {
  if (!allModels.length) {
    return `<tr><td colspan="5" class="muted">No model usage in this window</td></tr>`;
  }
  return allModels
    .map((m) => {
      const barW = Math.min(100, m.tokenPct).toFixed(1);
      return `<tr>
        <td>
          <div class="model-name mono">${esc(m.model)}</div>
          <div class="mini-track"><div class="fill muted" style="width:${barW}%"></div></div>
        </td>
        <td class="num">${esc(formatTokenCount(m.tokens))}</td>
        <td class="num">${m.tokenPct.toFixed(1)}%</td>
        <td class="num">${esc(formatUsdFromCents(m.costCents))}</td>
        <td class="num">${m.costPct.toFixed(1)}%</td>
      </tr>`;
    })
    .join("");
}

function eventRows(events: EventsPage): string {
  return events.events
    .map((e) => {
      const d = new Date(e.timestamp).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
        timeZone: "UTC",
      });
      return `<tr>
        <td>${esc(d)}</td>
        <td><span class="pill ${e.typeLabel === "On-Demand" ? "od" : "inc"}">${esc(e.typeLabel)}</span></td>
        <td class="mono">${esc(displayModelName(e.model))}</td>
        <td class="num">${esc(formatTokenCount(e.tokens))}</td>
        <td class="num">${esc(e.costLabel)}</td>
      </tr>`;
    })
    .join("");
}

function agentSplitHtml(events: EventsPage): string {
  const split = agentCostSplit(events.events);
  if (split.agentRequests === 0) return "";
  const total = split.agentCostCents + split.interactiveCostCents;
  const agentPct = total > 0 ? ((split.agentCostCents / total) * 100).toFixed(0) : "0";
  return `<div class="agent-split">
    <strong>Background agents</strong>: ${split.agentRequests} requests · ${esc(formatTokenCount(split.agentTokens))} tokens · ${esc(formatUsdFromCents(split.agentCostCents))} (${agentPct}% of window cost)
  </div>`;
}

function anomaliesCard(findings: PracticeFinding[], lookbackHours: number): string {
  const scope = `Checks last <strong>${lookbackHours}h</strong> of <strong>all account chats</strong> (usage API).`;
  if (!findings.length) {
    return `<div class="card ok">
      <h2>Anomalies</h2>
      <p class="muted">${scope}</p>
      <p class="muted">None detected. Prefer default / composer-2.5; avoid -fast.</p>
    </div>`;
  }

  const items = findings
    .map((f) => {
      // message = what happened (anomaly); title = what to do (best practice)
      return `<li class="anomaly-item">
        <div class="anomaly-badge">Anomaly · ${f.count}×</div>
        <p class="anomaly-what">${esc(f.message)}</p>
        <p class="anomaly-bp"><strong>Best practice:</strong> ${esc(f.title)}</p>
      </li>`;
    })
    .join("");

  return `<div class="card warn">
    <h2>Anomalies (${findings.length})</h2>
    <p class="muted">${scope}</p>
    <ul class="bp anomaly-list">${items}</ul>
  </div>`;
}

/** Daily + chat/model charts as peer cards; shared filter + cache. */
function chartsBlock(
  points: DailySpendPoint[],
  ranks: ChatSpendPoint[],
  stacked: ChatDailyStackedSeries,
  chartPreset: ChartPreset,
  ageMin: number,
  titles: Map<string, string>,
  seriesGroup: SeriesGroup
): string {
  const cacheNote =
    ageMin <= 0 ? "just now" : ageMin === 1 ? "1 min ago" : `${ageMin} min ago`;
  const note = `Cached ${esc(cacheNote)} · filter switches are instant · Refresh to update`;

  const dailyCard = chartCardShell(
    "Daily spend",
    chartPreset,
    note,
    "spend",
    points.length
      ? dailySpendBody(points, titles)
      : `<p class="muted">No usage data for this window yet.</p>`
  );
  const seriesTitle =
    seriesGroup === "model"
      ? "Model spend"
      : seriesGroup === "pair"
        ? "Chat × model spend"
        : "Chat spend";
  const seriesBody =
    stacked.days.length > 0
      ? seriesSpendBody(stacked, ranks, titles, seriesGroup)
      : `<p class="muted">No usage data for this window yet.</p>`;
  const chatCard = chartCardShell(
    seriesTitle,
    chartPreset,
    note,
    "chat",
    seriesBody,
    seriesGroup
  );
  return `${dailyCard}${chatCard}`;
}

function chartFilterChips(
  chartPreset: ChartPreset,
  kind: "spend" | "chat",
  seriesGroup?: SeriesGroup
): string {
  const filters: ChartPreset[] = ["7d", "14d", "30d", "cycle"];
  const chips = filters
    .map(
      (p) =>
        `<button class="chip chart-chip ${p === chartPreset ? "active" : ""}" data-chart="${p}" data-kind="${kind}">${
          p === "cycle" ? "Cycle" : p === "7d" ? "Week" : p === "14d" ? "2 weeks" : "Month"
        }</button>`
    )
    .join("");
  const groupChips =
    kind === "chat"
      ? `<span class="chip-sep"></span>
        <button class="chip series-chip ${seriesGroup === "chat" ? "active" : ""}" data-series="chat">By chat</button>
        <button class="chip series-chip ${seriesGroup === "model" ? "active" : ""}" data-series="model">By model</button>
        <button class="chip series-chip ${seriesGroup === "pair" ? "active" : ""}" data-series="pair">By chat×model</button>`
      : "";
  return `${chips}${groupChips}<button class="chip chart-refresh" data-refresh="${kind}" title="Re-fetch events">Refresh</button>`;
}

function chartCardShell(
  title: string,
  chartPreset: ChartPreset,
  note: string,
  kind: "spend" | "chat",
  body: string,
  seriesGroup?: SeriesGroup
): string {
  return `<div class="card chart-card" data-chart-card="${kind}">
    <div class="chart-head">
      <h2>${esc(title)}</h2>
      <div class="chart-filters">${chartFilterChips(chartPreset, kind, seriesGroup)}</div>
    </div>
    <p class="muted chart-note">${note}</p>
    ${body}
  </div>`;
}

function dailySpendBody(points: DailySpendPoint[], titles: Map<string, string>): string {
  const active = points.filter((p) => p.spendCents > 0);
  const avgCents =
    active.length > 0 ? active.reduce((s, p) => s + p.spendCents, 0) / active.length : 0;
  const maxSpend = Math.max(...points.map((p) => p.spendCents), avgCents, 1);
  const maxCpr = Math.max(...points.map((p) => p.costPerReqCents), 1);
  const totalSpend = points.reduce((s, p) => s + p.spendCents, 0);

  const W = 640;
  const H = 240;
  const padL = 44;
  const padR = 44;
  const padT = 16;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = points.length;
  const gap = n <= 8 ? 0.28 : n <= 16 ? 0.2 : 0.12;
  const slot = plotW / n;
  const barW = Math.max(4, slot * (1 - gap));

  const bars = points
    .map((p, i) => {
      const x = padL + i * slot + (slot - barW) / 2;
      const h = (p.spendCents / maxSpend) * plotH;
      const y = padT + plotH - h;
      const top =
        p.topChatId != null
          ? ` · top chat ${chatDisplayLabel(p.topChatId, titles)} $${(p.topChatCents / 100).toFixed(2)}`
          : "";
      const tip = `${p.label}: $${(p.spendCents / 100).toFixed(2)} · ${p.requests} req · $${(p.costPerReqCents / 100).toFixed(2)}/req${top}`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(h, p.spendCents > 0 ? 2 : 0).toFixed(1)}" class="chart-bar" data-tip="${esc(tip)}"><title>${esc(tip)}</title></rect>`;
    })
    .join("");

  const cprLine = points
    .map((p, i) => {
      const x = padL + i * slot + slot / 2;
      const y = padT + plotH - (p.costPerReqCents / maxCpr) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const avgY = padT + plotH - (avgCents / maxSpend) * plotH;
  const labelEvery = n <= 8 ? 1 : n <= 16 ? 2 : Math.ceil(n / 8);
  const xLabels = points
    .map((p, i) => {
      if (i % labelEvery !== 0 && i !== n - 1) return "";
      const x = padL + i * slot + slot / 2;
      return `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" class="chart-label">${esc(p.label)}</text>`;
    })
    .join("");

  const yTicks = [0, 0.5, 1]
    .map((f) => {
      const v = maxSpend * f;
      const y = padT + plotH - f * plotH;
      return `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" class="chart-label">$${(v / 100).toFixed(0)}</text>
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid" />`;
    })
    .join("");

  const dayRows = [...points]
    .reverse()
    .map((p) => {
      const above = avgCents > 0 && p.spendCents > avgCents * 1.5;
      const chatCell =
        p.topChatId != null
          ? `<span title="${esc(p.topChatId)}">${esc(truncateLabel(chatDisplayLabel(p.topChatId, titles), 48))}</span>
             <span class="muted"> ${usd(Math.round(p.topChatCents))}</span>`
          : `<span class="muted">—</span>`;
      return `<tr class="${above ? "day-hot" : ""}">
        <td>${esc(p.label)}</td>
        <td class="num"><strong>${usd(Math.round(p.spendCents))}</strong></td>
        <td class="num">${p.requests}</td>
        <td class="num">${p.requests ? `$${(p.costPerReqCents / 100).toFixed(2)}` : "-"}</td>
        <td class="chat-cell">${chatCell}</td>
      </tr>`;
    })
    .join("");

  return `
    <p class="muted chart-note">Total ${usd(Math.round(totalSpend))} · avg day ${usd(Math.round(avgCents))} · last 2d may be partial</p>
    <div class="chart-legend">
      <span><i class="swatch spend"></i> Day spend</span>
      <span><i class="swatch cpr"></i> $/req</span>
      <span><i class="swatch avg"></i> avg day</span>
    </div>
    <svg class="spend-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily spend chart">
      ${yTicks}
      ${bars}
      <polyline points="${cprLine}" class="chart-cpr" fill="none" />
      <line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W - padR}" y2="${avgY.toFixed(1)}" class="chart-avg" />
      ${xLabels}
    </svg>
    <table class="day-table">
      <thead><tr><th>Day (UTC)</th><th class="num">Spend</th><th class="num">Reqs</th><th class="num">$/req</th><th>Top chat</th></tr></thead>
      <tbody>${dayRows}</tbody>
    </table>`;
}

function seriesSpendBody(
  stacked: ChatDailyStackedSeries,
  ranks: ChatSpendPoint[],
  titles: Map<string, string>,
  seriesGroup: SeriesGroup
): string {
  const days = stacked.days;
  const seriesIds = stacked.chatIds.filter((id) => id !== "__other__");
  const labelFor = (id: string) => {
    if (seriesGroup === "model") return id;
    if (id === "__other__") return "Other";
    if (seriesGroup === "pair") {
      const parts = splitChatModelPairKey(id);
      if (!parts) return id;
      return `${truncateLabel(chatDisplayLabel(parts.chatId, titles), 22)} · ${parts.model}`;
    }
    return chatDisplayLabel(id, titles);
  };
  const noun =
    seriesGroup === "model" ? "models" : seriesGroup === "pair" ? "chat×model pairs" : "chats";
  const col1 =
    seriesGroup === "model" ? "Model" : seriesGroup === "pair" ? "Chat × model" : "Chat";

  const valueOnDay = (dayIdx: number, id: string): number => {
    const seg = days[dayIdx].segments.find((s) => s.conversationId === id);
    return seg?.spendCents ?? 0;
  };

  let maxSpend = 1;
  for (let i = 0; i < days.length; i++) {
    for (const id of seriesIds) {
      maxSpend = Math.max(maxSpend, valueOnDay(i, id));
    }
  }

  const namedTotal = ranks
    .filter((c) => seriesIds.includes(c.conversationId))
    .reduce((s, c) => s + c.spendCents, 0);
  const allTotal = days.reduce((s, d) => s + d.totalCents, 0);
  const otherTotal = Math.max(0, allTotal - namedTotal);

  const W = 640;
  const H = 240;
  const padL = 44;
  const padR = 44;
  const padT = 16;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const n = Math.max(days.length, 1);
  const slot = plotW / n;

  const colorById = new Map<string, string>();
  seriesIds.forEach((id, i) => colorById.set(id, chatColor(i)));

  const xAt = (i: number) => padL + i * slot + slot / 2;
  const yAt = (cents: number) => padT + plotH - (cents / maxSpend) * plotH;

  const lines = seriesIds
    .map((id) => {
      const color = colorById.get(id) ?? "#a78bfa";
      const pts: string[] = [];
      const dots: string[] = [];
      for (let i = 0; i < days.length; i++) {
        const v = valueOnDay(i, id);
        const x = xAt(i);
        const y = yAt(v);
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        if (v > 0) {
          const tip = `${days[i].label} · ${labelFor(id)} · $${(v / 100).toFixed(2)}`;
          dots.push(
            `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="${color}"><title>${esc(tip)}</title></circle>`
          );
        }
      }
      return `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="2" opacity="0.95" />${dots.join("")}`;
    })
    .join("");

  const labelEvery = n <= 8 ? 1 : n <= 16 ? 2 : Math.ceil(n / 8);
  const xLabels = days
    .map((d, i) => {
      if (i % labelEvery !== 0 && i !== n - 1) return "";
      return `<text x="${xAt(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" class="chart-label">${esc(d.label)}</text>`;
    })
    .join("");

  const yTicks = [0, 0.5, 1]
    .map((f) => {
      const v = maxSpend * f;
      const y = padT + plotH - f * plotH;
      return `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" class="chart-label">$${(v / 100).toFixed(0)}</text>
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid" />`;
    })
    .join("");

  const legend = seriesIds
    .map((id) => {
      const fill = colorById.get(id) ?? "#a78bfa";
      return `<span><i class="swatch" style="background:${fill};height:8px"></i>${esc(truncateLabel(labelFor(id), 28))}</span>`;
    })
    .join("");

  const rows = ranks
    .map((c) => {
      const when = new Date(c.lastTs).toISOString().slice(0, 16).replace("T", " ");
      const cpr = c.requests > 0 ? c.spendCents / c.requests : 0;
      const sub =
        seriesGroup === "chat"
          ? `<div class="muted chat-id">${esc(shortChatLabel(c.conversationId))}</div>`
          : seriesGroup === "pair"
            ? `<div class="muted chat-id">${esc(c.models[0] || "")}</div>`
            : "";
      return `<tr>
        <td>
          <div class="chat-title" title="${esc(c.conversationId)}">${esc(c.label)}</div>
          ${sub}
        </td>
        <td class="num"><strong>${usd(Math.round(c.spendCents))}</strong></td>
        <td class="num">${c.requests}</td>
        <td class="num">${c.requests ? `$${(cpr / 100).toFixed(2)}` : "-"}</td>
        <td class="muted">${esc(when)}Z</td>
      </tr>`;
    })
    .join("");

  return `
    <p class="muted chart-note">Lines = top ${seriesIds.length} ${noun} · ${usd(Math.round(namedTotal))} shown · other ${usd(Math.round(otherTotal))} · hover dots for day $ · switch to see model spikes</p>
    <div class="chart-legend">${legend}</div>
    <svg class="spend-chart chat-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(seriesGroup)} spend by day">
      ${yTicks}
      ${lines}
      ${xLabels}
    </svg>
    <table class="day-table">
      <thead><tr><th>${esc(col1)}</th><th class="num">Spend</th><th class="num">Reqs</th><th class="num">$/req</th><th>Last</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="5" class="muted">No data</td></tr>`}</tbody>
    </table>`;
}

function chatColor(index: number): string {
  return CHAT_LINE_COLORS[index % CHAT_LINE_COLORS.length];
}

const CHAT_LINE_COLORS = [
  "#a78bfa",
  "#60a5fa",
  "#34d399",
  "#fbbf24",
  "#f472b6",
  "#38bdf8",
];


function chartLoadingShell(chartPreset: ChartPreset, hasCache: boolean): string {
  const msg = hasCache
    ? "Updating from cache…"
    : "Loading chart cache (covers Week → Cycle)…";
  return (
    chartCardShell("Daily spend", chartPreset, msg, "spend", `<p class="muted">${msg}</p>`) +
    chartCardShell(
      lastSeriesGroup === "model"
        ? "Model spend"
        : lastSeriesGroup === "pair"
          ? "Chat × model spend"
          : "Chat spend",
      chartPreset,
      msg,
      "chat",
      `<p class="muted">${msg}</p>`,
      lastSeriesGroup
    )
  );
}

function renderHtml(args: {
  snapshot: UsageSnapshot | null;
  planHint?: string;
  delta: SpendDelta | null;
  agg: AggregatedUsage;
  events: EventsPage;
  findings: PracticeFinding[];
  bpLookbackHours: number;
  preset: RangePreset;
  rangeLabel: string;
  sessionCostCents: number | null;
  prevCycleCents: number | null;
  chartPreset: ChartPreset;
  showAdmin?: boolean;
}): string {
  const groups = groupModels(args.agg.models);
  const shares = modelShares(args.agg.models);
  const presets: RangePreset[] = ["1d", "7d", "30d", "mtd", "cycle"];
  const buttons = presets
    .map(
      (p) =>
        `<button class="chip ${p === args.preset ? "active" : ""}" data-preset="${p}">${p === "mtd" ? "MTD" : p === "cycle" ? "Cycle" : p}</button>`
    )
    .join("");

  const windowTokens = groups.cursorTotal + groups.otherTotal;
  const cursorTokenPct = windowTokens > 0 ? (groups.cursorTotal / windowTokens) * 100 : 0;
  const otherTokenPct = windowTokens > 0 ? (groups.otherTotal / windowTokens) * 100 : 0;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  :root {
    color-scheme: light dark;
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --card: color-mix(in srgb, var(--vscode-sideBar-background, var(--vscode-editorWidget-background)) 85%, transparent);
    --border: var(--vscode-widget-border, rgba(127,127,127,.18));
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --od: #fdba74;
    --inc: #86efac;
    --team: #93c5fd;
    --bonus: #fde68a;
    --shadow: 0 1px 3px rgba(0,0,0,.08), 0 4px 12px rgba(0,0,0,.04);
    --radius: 12px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px 20px 48px;
    font-family: var(--vscode-font-family), system-ui, -apple-system, sans-serif;
    font-size: 13px;
    line-height: 1.5;
    color: var(--fg);
    background: var(--bg);
    -webkit-font-smoothing: antialiased;
  }
  h1 {
    font-size: 20px;
    font-weight: 700;
    margin: 0 0 2px;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  h2 {
    font-size: 13px;
    font-weight: 600;
    margin: 0 0 10px;
    letter-spacing: -0.01em;
  }
  .muted { color: var(--muted); margin: 0 0 14px; line-height: 1.5; }
  .footnotes { margin-top: 12px !important; margin-bottom: 0 !important; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    margin: 6px 0 18px;
  }
  .chip {
    border: 1px solid var(--border);
    background: color-mix(in srgb, var(--fg) 4%, transparent);
    color: var(--fg);
    border-radius: 999px;
    padding: 5px 12px;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    transition: background 120ms ease, border-color 120ms ease, transform 80ms ease;
  }
  .chip:hover { background: color-mix(in srgb, var(--fg) 10%, transparent); }
  .chip:active { transform: scale(0.97); }
  .chip.active {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: transparent;
    box-shadow: 0 1px 4px rgba(0,0,0,.15);
  }
  .btn {
    margin-left: auto;
    border: 1px solid var(--border);
    background: color-mix(in srgb, var(--fg) 4%, transparent);
    color: var(--fg);
    border-radius: 8px;
    padding: 5px 12px;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    transition: background 120ms ease, transform 80ms ease;
  }
  .btn:hover { background: color-mix(in srgb, var(--fg) 10%, transparent); }
  .btn:active { transform: scale(0.97); }
  .grid { display: grid; gap: 14px; }
  @media (min-width: 900px) {
    .grid-2 { grid-template-columns: 1fr 1fr; }
  }
  .card {
    background: var(--card);
    backdrop-filter: blur(16px) saturate(160%);
    -webkit-backdrop-filter: blur(16px) saturate(160%);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px 18px;
    box-shadow: var(--shadow);
    transition: box-shadow 200ms ease, border-color 200ms ease;
  }
  .card:hover {
    box-shadow: 0 2px 8px rgba(0,0,0,.10), 0 6px 20px rgba(0,0,0,.06);
  }
  table { width: 100%; border-collapse: collapse; }
  th, td {
    padding: 8px 6px;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
    text-align: left;
    vertical-align: middle;
  }
  th { color: var(--muted); font-weight: 500; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: var(--vscode-editor-font-family), ui-monospace, monospace; font-size: 12px; }
  .kv { display: flex; justify-content: space-between; gap: 12px; padding: 7px 0; }
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    border: 1px solid var(--border);
  }
  .pill.od { color: var(--od); border-color: color-mix(in srgb, var(--od) 40%, var(--border)); }
  .pill.inc { color: var(--inc); border-color: color-mix(in srgb, var(--inc) 40%, var(--border)); }
  .card.warn { border-color: color-mix(in srgb, var(--od) 50%, var(--border)); }
  .card.ok { border-color: color-mix(in srgb, var(--inc) 40%, var(--border)); }
  ul.bp { margin: 8px 0 0; padding-left: 18px; }
  ul.bp li { margin-bottom: 12px; line-height: 1.5; }
  .meter { margin: 0 0 16px; }
  .meter:last-of-type { margin-bottom: 4px; }
  .meter-head { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 4px; font-size: 12px; }
  .meter-hint { margin: 0 0 8px; font-size: 11px; color: var(--muted); line-height: 1.5; }
  .subh { font-size: 11px; font-weight: 600; margin: 18px 0 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; }
  .notes { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--border); }
  .notes .subh { margin-top: 0; }
  .notes ul { margin: 0; padding-left: 18px; color: var(--muted); }
  .notes li { margin: 6px 0; line-height: 1.5; }
  .track, .mini-track {
    height: 6px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 10%, transparent);
    overflow: hidden;
  }
  .mini-track { height: 4px; margin-top: 4px; max-width: 220px; }
  .fill {
    height: 100%;
    border-radius: 999px;
    transition: width 300ms cubic-bezier(.4, 0, .2, 1);
  }
  .fill.inc { background: var(--inc); }
  .fill.od { background: var(--od); }
  .fill.team { background: var(--team); }
  .fill.bonus { background: var(--bonus); }
  .fill.muted { background: color-mix(in srgb, var(--fg) 40%, transparent); }
  .model-name { margin-bottom: 2px; }
  .tier-note { font-size: 12px; color: var(--muted); margin: 0 0 10px; line-height: 1.5; }
  .od-text { color: var(--od); }
  .muted-row { font-size: 11px; opacity: 0.7; }
  .agent-split {
    margin-bottom: 12px;
    padding: 10px 14px;
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
    border-radius: 8px;
    font-size: 12px;
    line-height: 1.5;
  }
  .chart-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .chart-head h2 { margin: 0; }
  .chart-filters { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
  .chart-note { font-size: 11px; margin: 8px 0 0; }
  .chart-sub { margin: 18px 0 0; font-size: 13px; font-weight: 600; }
  .chart-legend { display: flex; flex-wrap: wrap; gap: 14px; margin: 10px 0 6px; font-size: 11px; color: var(--muted); }
  .chart-legend .swatch {
    display: inline-block; width: 12px; height: 3px; margin-right: 6px; vertical-align: middle; border-radius: 2px;
  }
  .chart-legend .swatch.spend { background: #60a5fa; height: 8px; opacity: 0.85; }
  .chart-legend .swatch.chat { background: #a78bfa; height: 8px; opacity: 0.9; }
  .chart-legend .swatch.cpr { background: var(--fg); opacity: 0.55; border-top: 1px dashed var(--fg); height: 0; }
  .chart-legend .swatch.avg { background: var(--od); border-top: 1px dashed var(--od); height: 0; }
  .spend-chart { width: 100%; height: auto; display: block; }
  .chart-card { margin-top: 14px; }
  .chart-card:first-child { margin-top: 0; }
  .chart-label { fill: var(--muted); font-size: 10px; font-family: inherit; }
  .chart-grid { stroke: color-mix(in srgb, var(--fg) 8%, transparent); stroke-width: 1; }
  .chart-bar { fill: #60a5fa; opacity: 0.85; }
  .chart-bar.chat-bar { fill: #a78bfa; }
  .chart-cpr { stroke: var(--fg); stroke-width: 1.5; stroke-dasharray: 4 3; opacity: 0.55; }
  .chart-avg { stroke: var(--od); stroke-width: 1.5; stroke-dasharray: 5 4; opacity: 0.9; }
  .day-table { margin-top: 12px; }
  .day-table tr.day-hot td { color: var(--od); }
  .day-table .chat-cell { font-size: 11px; max-width: 220px; }
  .day-table code { font-size: 11px; }
  .chat-title { font-weight: 600; line-height: 1.3; }
  .chat-id { font-size: 10px; margin-top: 2px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .chart-refresh { margin-left: 4px; }
  .chip-sep { width: 1px; height: 16px; background: var(--border); margin: 0 4px; }
  .series-chip { border-style: dashed; }
  .anomaly-list { list-style: none; padding-left: 0; }
  .anomaly-item {
    margin: 0 0 14px; padding: 10px 12px;
    border: 1px solid color-mix(in srgb, var(--od) 35%, var(--border));
    border-radius: 8px;
    background: color-mix(in srgb, var(--od) 6%, transparent);
  }
  .anomaly-badge {
    display: inline-block; font-size: 10px; font-weight: 600; text-transform: uppercase;
    letter-spacing: 0.04em; color: var(--od); margin-bottom: 6px;
  }
  .anomaly-what { margin: 0 0 8px; line-height: 1.45; }
  .anomaly-bp { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
  .anomaly-bp strong { color: var(--fg); }
</style>
</head>
<body>
  <h1>Cursor Usage</h1>
  <p class="muted">${args.sessionCostCents && args.sessionCostCents > 0 ? `Session ${usd(args.sessionCostCents)} · ` : ""}${esc(args.rangeLabel)}</p>

  <div class="grid grid-2">
    ${summaryCard(args.snapshot, args.delta, args.planHint, args.prevCycleCents)}
    ${usageActivityCard(args.snapshot, args.agg)}
  </div>

  <div style="margin-top:14px" id="daily-spend-slot">
    ${chartLoadingShell(args.chartPreset, !!chartEventCache)}
  </div>

  <div class="grid grid-2" style="margin-top:14px">
    ${cycleCard(args.snapshot)}
    ${anomaliesCard(args.findings, args.bpLookbackHours)}
  </div>
  <div class="toolbar">
    ${buttons}
    <button class="btn" id="refresh">Refresh</button>
    <button class="btn" id="dash">Open cursor.com</button>
    ${args.showAdmin ? `<button class="btn" id="admin">Admin</button>` : ""}
  </div>

  <div class="grid grid-2">
    <div class="card">
      <h2>Your models</h2>
      <p class="tier-note">
        Cursor models ${cursorTokenPct.toFixed(1)}% · Other ${otherTokenPct.toFixed(1)}% of tokens
        · total ${esc(formatUsdFromCents(args.agg.totalCostCents))}
        <br /><span class="muted">Your personal usage this cycle (not team-wide). Includes included + bonus. Not all of this is billed.</span>
      </p>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th class="num">Tokens</th>
            <th class="num">Token %</th>
            <th class="num">Cost</th>
            <th class="num">Cost %</th>
          </tr>
        </thead>
        <tbody>
          ${modelTableRows(shares)}
        </tbody>
      </table>
    </div>

    <div class="card">
      ${agentSplitHtml(args.events)}
      <h2>Recent requests (${args.events.total} in range)</h2>
      <table>
        <thead>
          <tr>
            <th>Date (UTC)</th>
            <th>Type</th>
            <th>Model</th>
            <th class="num">Tokens</th>
            <th class="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          ${eventRows(args.events) || `<tr><td colspan="5" class="muted">No events</td></tr>`}
        </tbody>
      </table>
    </div>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  let preset = ${JSON.stringify(args.preset)};
  let chartPreset = ${JSON.stringify(args.chartPreset)};
  let seriesGroup = ${JSON.stringify(lastSeriesGroup)};

  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      preset = btn.getAttribute('data-preset');
      vscode.postMessage({ type: 'setRange', preset });
    });
  });
  document.getElementById('refresh').addEventListener('click', () => {
    vscode.postMessage({ type: 'refresh', preset });
  });
  document.getElementById('dash').addEventListener('click', () => {
    vscode.postMessage({ type: 'openDashboard' });
  });
  const adminBtn = document.getElementById('admin');
  if (adminBtn) adminBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'openAdmin' });
  });

  function bindChartChips(root) {
    (root || document).querySelectorAll('[data-chart]').forEach(btn => {
      btn.addEventListener('click', () => {
        chartPreset = btn.getAttribute('data-chart');
        vscode.postMessage({ type: 'setChartRange', chartPreset, seriesGroup });
      });
    });
    (root || document).querySelectorAll('[data-series]').forEach(btn => {
      btn.addEventListener('click', () => {
        seriesGroup = btn.getAttribute('data-series');
        vscode.postMessage({ type: 'setSeriesGroup', seriesGroup });
      });
    });
    (root || document).querySelectorAll('[data-refresh]').forEach(btn => {
      btn.addEventListener('click', () => {
        const slot = document.getElementById('daily-spend-slot');
        if (slot) {
          slot.innerHTML = '<div class="card"><h2>Daily spend</h2><p class="muted">Refreshing chart cache…</p></div><div class="card"><h2>Chat / model spend</h2><p class="muted">Refreshing chart cache…</p></div>';
        }
        vscode.postMessage({ type: 'refreshChart', chartPreset });
      });
    });
  }
  bindChartChips();

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.type !== 'chartReady') return;
    const slot = document.getElementById('daily-spend-slot');
    if (!slot) return;
    slot.innerHTML = msg.html;
    if (msg.chartPreset) chartPreset = msg.chartPreset;
    if (msg.seriesGroup) seriesGroup = msg.seriesGroup;
    bindChartChips(slot);
  });
</script>
</body>
</html>`;
}

function loadingHtml(): string {
  return `<!DOCTYPE html><html><body style="font-family:system-ui;padding:24px;color:var(--vscode-foreground)">Loading usage…</body></html>`;
}

function errorHtml(msg: string): string {
  return `<!DOCTYPE html><html><body style="font-family:system-ui;padding:24px;color:var(--vscode-foreground)">
    <h1>Usage</h1>
    <p>${esc(msg)}</p>
  </body></html>`;
}
