import * as vscode from "vscode";
import { defaultStateDbPath } from "./auth";
import {
  clearAdminApiKey,
  fetchAdminMembers,
  fetchAdminSpendAll,
  fetchAdminUsageEvents,
  getAdminApiKey,
  leaderboardCsv,
  setAdminApiKey,
  teamModelMix,
  type AdminSpendRow,
} from "./adminApi";
import {
  buildChatDailyStackedSeries,
  buildChatModelPairDailySeries,
  buildChatModelPairSpendSeries,
  buildChatSpendSeries,
  buildDailySpendSeries,
  buildModelDailySeries,
  buildModelSpendSeries,
  splitChatModelPairKey,
  type ChatDailyStackedSeries,
  type ChatSpendPoint,
  type DailySpendPoint,
  type UsageEventRow,
} from "./dashboardData";
import { chatDisplayLabel, loadConversationTitles, truncateLabel } from "./conversationTitles";

type ChartPreset = "7d" | "14d" | "30d" | "cycle";
type SeriesGroup = "chat" | "model" | "pair";

type AdminDeps = {
  secrets: vscode.SecretStorage;
  getCycleStartMs: () => number | null;
};

// ponytail: no TTL — only Refresh / key change clears (avoids rate-limit from re-fetch storms)
const LINE_COLORS = ["#a78bfa", "#60a5fa", "#34d399", "#fbbf24", "#f472b6", "#38bdf8"];

let panel: vscode.WebviewPanel | undefined;
let lastPreset: ChartPreset = "7d";
let lastSeries: SeriesGroup = "model";
let lastEmail: string | null = null;

let spendCache: { at: number; rows: AdminSpendRow[]; cycleStartMs: number | null } | null =
  null;
/** One wide fetch; presets slice in memory. */
let wideEventCache: {
  at: number;
  startMs: number;
  endMs: number;
  events: UsageEventRow[];
  total: number;
} | null = null;
let userEventCache = new Map<
  string,
  { at: number; startMs: number; endMs: number; events: UsageEventRow[]; total: number }
>();
let titlesCache: { at: number; map: Map<string, string> } | null = null;

export async function openAdminPanel(deps: AdminDeps) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    await renderAdmin(panel, deps, false);
    return;
  }
  panel = vscode.window.createWebviewPanel(
    "cursorUsageAdmin",
    "Cursor Usage · Admin",
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true }
  );
  panel.onDidDispose(() => {
    panel = undefined;
  });
  panel.webview.onDidReceiveMessage(async (msg) => {
    if (!panel) return;
    try {
      if (msg?.type === "setKey") {
        const key = await vscode.window.showInputBox({
          prompt: "Paste Team Admin API key (crsr_…)",
          password: true,
          ignoreFocusOut: true,
        });
        if (key?.trim()) {
          await setAdminApiKey(deps.secrets, key);
          void vscode.window.showInformationMessage("Cursor Usage: admin key saved.");
        }
        clearCaches();
        await renderAdmin(panel, deps, true);
      } else if (msg?.type === "clearKey") {
        await clearAdminApiKey(deps.secrets);
        clearCaches();
        await renderAdmin(panel, deps, true);
      } else if (msg?.type === "refresh") {
        clearCaches();
        await renderAdmin(panel, deps, true);
      } else if (msg?.type === "setPreset") {
        lastPreset = (msg.preset as ChartPreset) || lastPreset;
        await renderAdmin(panel, deps, false); // cache hit — no API
      } else if (msg?.type === "setSeries") {
        lastSeries = (msg.series as SeriesGroup) || lastSeries;
        await renderAdmin(panel, deps, false);
      } else if (msg?.type === "selectUser") {
        lastEmail = typeof msg.email === "string" ? msg.email : null;
        await renderAdmin(panel, deps, false);
      } else if (msg?.type === "exportCsv") {
        await exportLeaderboard(deps);
      }
      // search is client-side — no handler
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      panel.webview.html = errorHtml(err);
    }
  });
  await renderAdmin(panel, deps, false);
}

export async function promptAndSaveAdminKey(secrets: vscode.SecretStorage): Promise<boolean> {
  const key = await vscode.window.showInputBox({
    prompt: "Paste Team Admin API key (from cursor.com/dashboard → API Keys)",
    password: true,
    ignoreFocusOut: true,
    placeHolder: "crsr_…",
  });
  if (!key?.trim()) return false;
  await setAdminApiKey(secrets, key);
  try {
    await fetchAdminMembers(key.trim());
    void vscode.window.showInformationMessage("Cursor Usage: admin key saved and verified.");
    return true;
  } catch (e) {
    await clearAdminApiKey(secrets);
    const err = e instanceof Error ? e.message : String(e);
    void vscode.window.showErrorMessage(`Admin key invalid: ${err}`);
    return false;
  }
}

function clearCaches() {
  spendCache = null;
  wideEventCache = null;
  userEventCache.clear();
  titlesCache = null;
}

async function exportLeaderboard(deps: AdminDeps) {
  const key = await getAdminApiKey(deps.secrets);
  if (!key) {
    void vscode.window.showWarningMessage("Set an admin API key first.");
    return;
  }
  const spend = spendCache?.rows?.length
    ? { rows: spendCache.rows }
    : await fetchAdminSpendAll(key);
  const uri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file("cursor-team-spend.csv"),
    filters: { CSV: ["csv"] },
  });
  if (!uri) return;
  await vscode.workspace.fs.writeFile(uri, Buffer.from(leaderboardCsv(spend.rows), "utf8"));
  void vscode.window.showInformationMessage(`Exported ${spend.rows.length} rows.`);
}

function rangeMs(
  preset: ChartPreset,
  cycleStart: number | null,
  now = Date.now()
): { startMs: number; endMs: number } {
  const endMs = now;
  if (preset === "7d") return { startMs: endMs - 7 * 86_400_000, endMs };
  if (preset === "14d") return { startMs: endMs - 14 * 86_400_000, endMs };
  if (preset === "30d") return { startMs: endMs - 30 * 86_400_000, endMs };
  if (cycleStart && Number.isFinite(cycleStart)) return { startMs: cycleStart, endMs };
  return { startMs: endMs - 30 * 86_400_000, endMs };
}

/** Widest window so Week/2w/Month/Cycle all slice from one fetch. */
function wideRangeMs(cycleStart: number | null, now = Date.now()) {
  const endMs = now;
  const m30 = endMs - 30 * 86_400_000;
  const startMs =
    cycleStart && Number.isFinite(cycleStart) ? Math.min(cycleStart, m30) : m30;
  return { startMs, endMs };
}

function filterEvents(events: UsageEventRow[], startMs: number, endMs: number) {
  return events.filter(
    (e) => Number.isFinite(e.timestamp) && e.timestamp >= startMs && e.timestamp <= endMs
  );
}

async function loadTitles(): Promise<Map<string, string>> {
  if (titlesCache) return titlesCache.map;
  const map = await loadConversationTitles(defaultStateDbPath()).catch(
    () => new Map<string, string>()
  );
  titlesCache = { at: Date.now(), map };
  return map;
}

async function renderAdmin(p: vscode.WebviewPanel, deps: AdminDeps, force: boolean) {
  const key = await getAdminApiKey(deps.secrets);
  if (!key) {
    p.webview.html = setupHtml();
    return;
  }

  const now = Date.now();
  // Cache until Refresh (force) — no TTL
  const needSpend = force || !spendCache;
  const needEvents = force || !wideEventCache;

  const cycleHint = spendCache?.cycleStartMs ?? deps.getCycleStartMs();
  const wideHint = wideRangeMs(cycleHint, now);

  if (needSpend && !spendCache) p.webview.html = loadingHtml("Loading team spend…");

  const spendP = needSpend
    ? fetchAdminSpendAll(key).then((spend) => {
        spendCache = {
          at: Date.now(),
          rows: spend.rows,
          cycleStartMs: spend.cycleStartMs,
        };
      })
    : Promise.resolve();

  const eventsP = needEvents
    ? fetchAdminUsageEvents(key, wideHint.startMs, wideHint.endMs, {
        maxPages: 5,
        pageSize: 100,
      })
    : Promise.resolve(null);

  await spendP;

  const rows = spendCache!.rows;
  const cycleStart = spendCache!.cycleStartMs ?? deps.getCycleStartMs();
  const { startMs, endMs } = rangeMs(lastPreset, cycleStart);
  const wide = wideRangeMs(cycleStart, now);

  if (needEvents) {
    paint(p, {
      rows,
      cycleStart,
      startMs,
      endMs,
      teamEvents: [],
      teamTotal: 0,
      eventsLoading: true,
      userEvents: [],
      userTotal: 0,
      userLoading: !!lastEmail,
      titles: new Map(),
      cacheAgeMin: Math.round((Date.now() - spendCache!.at) / 60_000),
    });
    let teamEv = await eventsP;
    if (!teamEv || wide.startMs < wideHint.startMs - 60_000) {
      teamEv = await fetchAdminUsageEvents(key, wide.startMs, wide.endMs, {
        maxPages: 5,
        pageSize: 100,
      });
    }
    wideEventCache = {
      at: Date.now(),
      startMs: wide.startMs,
      endMs: wide.endMs,
      events: teamEv.events,
      total: teamEv.total,
    };
  }

  const teamInWindow = filterEvents(wideEventCache!.events, startMs, endMs);

  let userEvents: UsageEventRow[] = [];
  let userTotal = 0;
  let userLoading = false;
  if (lastEmail) {
    const ukey = `${lastEmail}:${wide.startMs}:${wide.endMs}`;
    const cached = userEventCache.get(ukey);
    if (!cached) {
      userLoading = true;
      paint(p, {
        rows,
        cycleStart,
        startMs,
        endMs,
        teamEvents: teamInWindow,
        teamTotal: wideEventCache!.total,
        eventsLoading: false,
        userEvents: [],
        userTotal: 0,
        userLoading: true,
        titles: await loadTitles(),
        cacheAgeMin: Math.round((Date.now() - spendCache!.at) / 60_000),
      });
      // Single-user drill-down only; modest page cap to stay under rate limits
      const ue = await fetchAdminUsageEvents(key, wide.startMs, wide.endMs, {
        email: lastEmail,
        maxPages: 5,
        pageSize: 100,
      });
      userEventCache.set(ukey, {
        at: Date.now(),
        startMs: wide.startMs,
        endMs: wide.endMs,
        events: ue.events,
        total: ue.total,
      });
      userEvents = filterEvents(ue.events, startMs, endMs);
      userTotal = ue.total;
      userLoading = false;
    } else {
      userEvents = filterEvents(cached.events, startMs, endMs);
      userTotal = cached.total;
    }
  }

  paint(p, {
    rows,
    cycleStart,
    startMs,
    endMs,
    teamEvents: teamInWindow,
    teamTotal: wideEventCache!.total,
    eventsLoading: false,
    userEvents,
    userTotal,
    userLoading,
    titles: await loadTitles(),
    cacheAgeMin: Math.round((Date.now() - spendCache!.at) / 60_000),
  });
}

function paint(
  p: vscode.WebviewPanel,
  args: {
    rows: AdminSpendRow[];
    cycleStart: number | null;
    startMs: number;
    endMs: number;
    teamEvents: UsageEventRow[];
    teamTotal: number;
    eventsLoading: boolean;
    userEvents: UsageEventRow[];
    userTotal: number;
    userLoading: boolean;
    titles: Map<string, string>;
    cacheAgeMin: number;
  }
) {
  p.webview.html = adminHtml({
    rows: args.rows,
    preset: lastPreset,
    series: lastSeries,
    selectedEmail: lastEmail,
    cycleStartMs: args.cycleStart,
    startMs: args.startMs,
    endMs: args.endMs,
    teamEventsSample: args.teamEvents,
    teamEventsTotal: args.teamTotal,
    eventsLoading: args.eventsLoading,
    userEvents: args.userEvents,
    userTotal: args.userTotal,
    userLoading: args.userLoading,
    titles: args.titles,
    cacheAgeMin: args.cacheAgeMin,
    alertUsd: vscode.workspace
      .getConfiguration("cursorUsage")
      .get<number>("adminAlertOndemandUsd", 100),
  });
}

function usd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function loadingHtml(msg = "Loading admin…"): string {
  return `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);padding:24px;color:var(--vscode-foreground)">${esc(msg)}</body></html>`;
}

function errorHtml(msg: string): string {
  return `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);padding:24px"><h1>Admin</h1><p>${esc(msg)}</p></body></html>`;
}

function setupHtml(): string {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8" />
<style>
  body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:24px;max-width:640px}
  button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;padding:8px 14px;border-radius:6px;cursor:pointer}
  .muted{opacity:.75;font-size:12px}
</style></head><body>
  <h1>Admin mode</h1>
  <p>Paste a <strong>Team Admin API</strong> key (cursor.com/dashboard → API Keys, scope admin:*).</p>
  <p class="muted">Stored in Secret Storage. Never commit the key.</p>
  <button id="set">Set admin API key</button>
<script>
  const vscode = acquireVsCodeApi();
  document.getElementById('set').onclick = () => vscode.postMessage({ type: 'setKey' });
</script>
</body></html>`;
}

function adminHtml(args: {
  rows: AdminSpendRow[];
  preset: ChartPreset;
  series: SeriesGroup;
  selectedEmail: string | null;
  cycleStartMs: number | null;
  startMs: number;
  endMs: number;
  teamEventsSample: UsageEventRow[];
  teamEventsTotal: number;
  eventsLoading: boolean;
  userEvents: UsageEventRow[];
  userTotal: number;
  userLoading: boolean;
  titles: Map<string, string>;
  cacheAgeMin: number;
  alertUsd: number;
}): string {
  const onDemandTotal = args.rows.reduce((s, r) => s + r.spendCents, 0);
  const includedTotal = args.rows.reduce((s, r) => s + r.includedSpendCents, 0);
  const hot = args.rows.filter((r) => r.spendCents / 100 >= args.alertUsd);
  const mix = teamModelMix(args.teamEventsSample, 8);
  const mixMax = Math.max(...mix.map((m) => m.spendCents), 1);

  let detailCharts = `<p class="muted">Click a row to load that user’s events (cached until Refresh).</p>`;
  if (args.selectedEmail) {
    if (args.userLoading) {
      detailCharts = `<p class="muted">Loading events for ${esc(args.selectedEmail)}…</p>`;
    } else {
      detailCharts = userDetailHtml(
        args.selectedEmail,
        args.userEvents,
        args.userTotal,
        args.series,
        args.startMs,
        args.endMs,
        args.titles
      );
    }
  }

  const presetChips = (["7d", "14d", "30d", "cycle"] as ChartPreset[])
    .map(
      (p) =>
        `<button class="chip ${p === args.preset ? "active" : ""}" data-preset="${p}">${
          p === "cycle" ? "Cycle" : p === "7d" ? "Week" : p === "14d" ? "2 weeks" : "Month"
        }</button>`
    )
    .join("");

  const alertBanner =
    hot.length > 0
      ? `<div class="card warn"><strong>On-demand ≥ $${args.alertUsd}:</strong> ${hot
          .slice(0, 8)
          .map((r) => `${esc(r.email)} (${usd(r.spendCents)})`)
          .join(" · ")}${hot.length > 8 ? ` · +${hot.length - 8} more` : ""}</div>`
      : "";

  const tableRows = args.rows
    .map((r) => {
      const sel = r.email === args.selectedEmail ? "selected" : "";
      const hotCls = r.spendCents / 100 >= args.alertUsd ? "hot" : "";
      const hay = `${r.name} ${r.email} ${r.role}`.toLowerCase();
      return `<tr class="${sel} ${hotCls}" data-email="${esc(r.email)}" data-hay="${esc(hay)}">
        <td>${esc(r.name)}</td>
        <td>${esc(r.email)}</td>
        <td class="num">${usd(r.includedSpendCents)}</td>
        <td class="num"><strong>${usd(r.spendCents)}</strong></td>
        <td class="num">${usd(r.overallSpendCents)}</td>
        <td class="num">${r.autoPercentUsed == null ? "—" : r.autoPercentUsed.toFixed(0) + "%"}</td>
      </tr>`;
    })
    .join("");

  const mixBars = mix
    .map((m) => {
      const pct = (m.spendCents / mixMax) * 100;
      return `<div class="mix-row"><span>${esc(truncateLabel(m.model, 28))}</span>
        <div class="mix-track"><div class="mix-fill" style="width:${pct.toFixed(1)}%"></div></div>
        <span class="num">${usd(m.spendCents)}</span></div>`;
    })
    .join("");

  const sampleNote = args.eventsLoading
    ? "Loading event sample…"
    : `Model mix: sample ${args.teamEventsSample.length} in view · API total ~${args.teamEventsTotal.toLocaleString()} · cached ${args.cacheAgeMin}m · Refresh for live`;

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8" />
<style>
  :root { color-scheme: light dark; }
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 16px 20px 40px; margin: 0; }
  h1 { font-size: 18px; margin: 0; } h2 { font-size: 14px; margin: 0 0 8px; }
  .muted { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0 12px; }
  .chip, button.chip { background: transparent; border: 1px solid var(--vscode-widget-border, rgba(127,127,127,.3)); color: inherit; padding: 4px 10px; border-radius: 999px; cursor: pointer; font-size: 12px; }
  .chip.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border-color: transparent; }
  button.btn { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 0; padding: 6px 12px; border-radius: 6px; cursor: pointer; font-size: 12px; }
  button.btn.secondary { background: transparent; border: 1px solid var(--vscode-widget-border, rgba(127,127,127,.3)); color: inherit; }
  .card { border: 1px solid var(--vscode-widget-border, rgba(127,127,127,.2)); border-radius: 12px; padding: 12px 14px; margin: 12px 0; }
  .card.warn { border-color: color-mix(in srgb, #fdba74 50%, transparent); background: color-mix(in srgb, #fdba74 8%, transparent); }
  .pulse { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 10px; }
  .pulse .k { font-size: 11px; opacity: .7; } .pulse .v { font-size: 16px; font-weight: 600; }
  input[type=search] { flex: 1; min-width: 160px; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--vscode-input-border, rgba(127,127,127,.3)); background: var(--vscode-input-background); color: var(--vscode-input-foreground); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent); }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr[data-email] { cursor: pointer; }
  tr[data-email]:hover { background: color-mix(in srgb, var(--vscode-foreground) 6%, transparent); }
  tr.selected { background: color-mix(in srgb, var(--vscode-button-background) 22%, transparent); }
  tr.hot td.num strong { color: #fdba74; }
  tr.hidden { display: none; }
  .mix-row { display: grid; grid-template-columns: 150px 1fr 72px; gap: 8px; align-items: center; margin: 4px 0; font-size: 11px; }
  .mix-track { height: 10px; background: color-mix(in srgb, var(--vscode-foreground) 10%, transparent); border-radius: 4px; overflow: hidden; display: flex; }
  .mix-fill { height: 100%; background: #60a5fa; }
  .spend-chart { width: 100%; height: auto; display: block; }
  .chart-label { fill: var(--vscode-descriptionForeground); font-size: 10px; }
  .chart-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11px; margin: 8px 0; }
  .chart-legend .swatch { display: inline-block; width: 10px; height: 8px; border-radius: 2px; margin-right: 4px; }
</style></head><body>
  <div class="row">
    <h1 style="flex:1">Admin · team usage</h1>
    <div class="row" style="margin:0">${presetChips}</div>
    <button class="btn secondary" id="refresh">Refresh</button>
    <button class="btn secondary" id="export">CSV</button>
    <button class="btn secondary" id="clearKey">Clear key</button>
  </div>
  <p class="muted">${esc(sampleNote)}</p>
  ${alertBanner}

  <div class="card">
    <div class="pulse">
      <div><div class="k">Members</div><div class="v">${args.rows.length}</div></div>
      <div><div class="k">Included (cycle)</div><div class="v">${usd(includedTotal)}</div></div>
      <div><div class="k">On-demand (cycle)</div><div class="v">${usd(onDemandTotal)}</div></div>
      <div><div class="k">Sample in view</div><div class="v">${args.eventsLoading ? "…" : args.teamEventsSample.length}</div></div>
    </div>
  </div>

  <div class="card">
    <h2>Top models (event sample)</h2>
    ${args.eventsLoading ? `<p class="muted">Loading…</p>` : mixBars || `<p class="muted">No events.</p>`}
  </div>

  <div class="card">
    <div class="row">
      <h2 style="margin:0;flex:1">Leaderboard (cycle spend · live from API)</h2>
      <input type="search" id="search" placeholder="Filter name / email…" />
    </div>
    <table>
      <thead><tr>
        <th>Name</th><th>Email</th><th class="num">Included</th><th class="num">On-demand</th><th class="num">Total</th><th class="num">Auto%</th>
      </tr></thead>
      <tbody id="lb">${tableRows || `<tr><td colspan="6" class="muted">No members</td></tr>`}</tbody>
    </table>
  </div>

  <div class="card" id="detail">
    <h2>User detail ${args.selectedEmail ? `· ${esc(args.selectedEmail)}` : ""}</h2>
    ${detailCharts}
  </div>

<script>
  const vscode = acquireVsCodeApi();
  const saved = vscode.getState() || {};
  const applySearch = (q) => {
    document.querySelectorAll('#lb tr[data-hay]').forEach(tr => {
      tr.classList.toggle('hidden', q && !(tr.getAttribute('data-hay') || '').includes(q));
    });
  };
  const searchEl = document.getElementById('search');
  if (saved.search) { searchEl.value = saved.search; applySearch(String(saved.search).toLowerCase().trim()); }
  document.getElementById('refresh').onclick = () => vscode.postMessage({ type: 'refresh' });
  document.getElementById('export').onclick = () => vscode.postMessage({ type: 'exportCsv' });
  document.getElementById('clearKey').onclick = () => vscode.postMessage({ type: 'clearKey' });
  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.onclick = () => vscode.postMessage({ type: 'setPreset', preset: btn.getAttribute('data-preset') });
  });
  document.querySelectorAll('tr[data-email]').forEach(tr => {
    tr.onclick = () => vscode.postMessage({ type: 'selectUser', email: tr.getAttribute('data-email') });
  });
  searchEl.addEventListener('input', (e) => {
    const q = (e.target.value || '').toLowerCase().trim();
    vscode.setState({ ...saved, search: e.target.value || '' });
    applySearch(q);
  });
  document.querySelectorAll('[data-series]').forEach(btn => {
    btn.onclick = () => vscode.postMessage({ type: 'setSeries', series: btn.getAttribute('data-series') });
  });
</script>
</body></html>`;
}

function userDetailHtml(
  email: string,
  events: UsageEventRow[],
  total: number,
  series: SeriesGroup,
  startMs: number,
  endMs: number,
  titles: Map<string, string>
): string {
  const points = buildDailySpendSeries(events, startMs, endMs);
  let stacked: ChatDailyStackedSeries;
  let ranks: ChatSpendPoint[];
  if (series === "pair") {
    stacked = buildChatModelPairDailySeries(events, startMs, endMs, 6);
    ranks = buildChatModelPairSpendSeries(events, startMs, endMs, 12);
    for (const c of ranks) {
      const parts = splitChatModelPairKey(c.conversationId);
      if (parts) {
        c.label = `${truncateLabel(chatDisplayLabel(parts.chatId, titles), 40)} · ${parts.model}`;
      }
    }
  } else if (series === "chat") {
    stacked = buildChatDailyStackedSeries(events, startMs, endMs, 6);
    ranks = buildChatSpendSeries(events, startMs, endMs, 12);
    for (const r of ranks) r.label = chatDisplayLabel(r.conversationId, titles);
  } else {
    stacked = buildModelDailySeries(events, startMs, endMs, 6);
    ranks = buildModelSpendSeries(events, startMs, endMs, 12);
  }

  const seriesChips = (["chat", "model", "pair"] as SeriesGroup[])
    .map(
      (s) =>
        `<button class="chip ${s === series ? "active" : ""}" data-series="${s}">${
          s === "pair" ? "By chat×model" : s === "chat" ? "By chat" : "By model"
        }</button>`
    )
    .join("");

  return `
    <p class="muted">${esc(email)} · ${events.length} events in view / ${total} total in wide window · charts use usage $</p>
    <div class="row">${seriesChips}</div>
    ${dailyBarsSvg(points)}
    ${seriesLinesSvg(stacked, series, titles)}
    <h2 style="margin-top:14px">Top ${series === "model" ? "models" : series === "pair" ? "pairs" : "chats"}</h2>
    <table>
      <thead><tr><th>Name</th><th class="num">Spend</th><th class="num">Reqs</th></tr></thead>
      <tbody>${
        ranks
          .map((r) => {
            const tip =
              series === "pair"
                ? splitChatModelPairKey(r.conversationId)?.chatId ?? r.conversationId
                : r.conversationId;
            return `<tr><td title="${esc(tip)}">${esc(r.label)}</td><td class="num">${usd(r.spendCents)}</td><td class="num">${r.requests || "—"}</td></tr>`;
          })
          .join("") || `<tr><td colspan="3" class="muted">No data</td></tr>`
      }</tbody>
    </table>`;
}

function dailyBarsSvg(points: DailySpendPoint[]): string {
  if (!points.length) return `<p class="muted">No daily spend in sample.</p>`;
  const maxSpend = Math.max(...points.map((p) => p.spendCents), 1);
  const W = 640,
    H = 160,
    padL = 36,
    padR = 12,
    padT = 10,
    padB = 24;
  const plotW = W - padL - padR,
    plotH = H - padT - padB;
  const n = points.length;
  const slot = plotW / n;
  const barW = Math.max(3, slot * 0.7);
  const bars = points
    .map((p, i) => {
      const h = (p.spendCents / maxSpend) * plotH;
      const x = padL + i * slot + (slot - barW) / 2;
      const y = padT + plotH - h;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(h, p.spendCents > 0 ? 1 : 0).toFixed(1)}" fill="#60a5fa"><title>${esc(p.label)} ${usd(p.spendCents)}</title></rect>`;
    })
    .join("");
  const labelEvery = n <= 8 ? 1 : Math.ceil(n / 8);
  const labels = points
    .map((p, i) =>
      i % labelEvery === 0 || i === n - 1
        ? `<text x="${(padL + i * slot + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="chart-label">${esc(p.label)}</text>`
        : ""
    )
    .join("");
  return `<p class="muted">Daily spend (usage value)</p>
    <svg class="spend-chart" viewBox="0 0 ${W} ${H}">${bars}${labels}</svg>`;
}

function seriesLinesSvg(
  stacked: ChatDailyStackedSeries,
  series: SeriesGroup,
  titles: Map<string, string>
): string {
  const days = stacked.days;
  const ids = stacked.chatIds.filter((id) => id !== "__other__");
  if (!days.length || !ids.length) return "";
  const labelFor = (id: string) => {
    if (series === "model") return id;
    if (series === "pair" && id.includes("\t")) {
      const [c, m] = id.split("\t");
      return `${truncateLabel(chatDisplayLabel(c, titles), 18)} · ${m}`;
    }
    return chatDisplayLabel(id, titles);
  };
  let maxSpend = 1;
  const val = (di: number, id: string) =>
    days[di].segments.find((s) => s.conversationId === id)?.spendCents ?? 0;
  for (let i = 0; i < days.length; i++) for (const id of ids) maxSpend = Math.max(maxSpend, val(i, id));

  const W = 640,
    H = 180,
    padL = 36,
    padR = 12,
    padT = 10,
    padB = 24;
  const plotW = W - padL - padR,
    plotH = H - padT - padB;
  const n = Math.max(days.length, 1);
  const slot = plotW / n;
  const xAt = (i: number) => padL + i * slot + slot / 2;
  const yAt = (c: number) => padT + plotH - (c / maxSpend) * plotH;
  const lines = ids
    .map((id, idx) => {
      const color = LINE_COLORS[idx % LINE_COLORS.length];
      const pts = days.map((_, i) => `${xAt(i).toFixed(1)},${yAt(val(i, id)).toFixed(1)}`).join(" ");
      return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" />`;
    })
    .join("");
  const legend = ids
    .map(
      (id, idx) =>
        `<span><i class="swatch" style="background:${LINE_COLORS[idx % LINE_COLORS.length]}"></i>${esc(truncateLabel(labelFor(id), 26))}</span>`
    )
    .join("");
  return `<div class="chart-legend">${legend}</div>
    <svg class="spend-chart" viewBox="0 0 ${W} ${H}">${lines}</svg>`;
}
