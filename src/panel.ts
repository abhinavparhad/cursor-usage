import * as vscode from "vscode";
import { readAccessToken } from "./auth";
import { fetchAggregatedUsageRaw, fetchUsageEventsRaw } from "./api";
import {
  agentCostSplit,
  displayModelName,
  formatTokenCount,
  formatUsdFromCents,
  groupModels,
  modelShares,
  parseAggregated,
  parseEvents,
  rangeForPreset,
  type AggregatedUsage,
  type EventsPage,
  type RangePreset,
} from "./dashboardData";
import {
  analyzeBestPractices,
  parsePracticeEvents,
  type PracticeFinding,
} from "./bestPractices";
import {
  buildGlanceLines,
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
};

let panel: vscode.WebviewPanel | undefined;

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
    } else if (msg?.type === "refresh") {
      await loadAndRender(panel, deps, (msg.preset as RangePreset) || "cycle");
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
    // Same window as notifications — all chats in lookback, not current chat / not range chips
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
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    p.webview.html = errorHtml(msg);
  }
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

function summaryCard(snapshot: UsageSnapshot | null, delta: SpendDelta | null, planHint?: string): string {
  if (!snapshot || snapshot.kind === "unknown") {
    return `<div class="card"><p class="muted">No period snapshot yet.</p></div>`;
  }
  const meters: string[] = [];

  if (snapshot.used != null && snapshot.limit != null && snapshot.limit > 0) {
    const pct = Math.min(100, (snapshot.used / snapshot.limit) * 100);
    meters.push(
      meterRow(
        "Included allowance",
        pct,
        `${usd(snapshot.used)} / ${usd(snapshot.limit)} (${pct.toFixed(0)}%)`,
        "inc",
        "Monthly included credits. Once empty, usage continues from bonus or on-demand."
      )
    );
  }

  if (snapshot.pastIncludedCents != null && snapshot.pastIncludedCents > 0) {
    meters.push(
      meterRow(
        "Your usage past included",
        100,
        usd(snapshot.pastIncludedCents),
        "od",
        "Your seat's spend beyond the included allowance (bonus + any overage). Not from the shared team pool."
      )
    );
  }

  if (snapshot.onDemandUsedCents != null) {
    if (snapshot.onDemandLimitCents != null && snapshot.onDemandLimitCents > 0) {
      const pct = Math.min(100, (snapshot.onDemandUsedCents / snapshot.onDemandLimitCents) * 100);
      meters.push(
        meterRow(
          "Your on-demand spend",
          pct,
          `${usd(snapshot.onDemandUsedCents)} / ${usd(snapshot.onDemandLimitCents)} (${pct.toFixed(0)}%)`,
          "od",
          "Charges beyond your plan. Billed to your account this cycle."
        )
      );
    } else {
      meters.push(
        meterRow(
          "Your on-demand spend",
          100,
          usd(snapshot.onDemandUsedCents),
          "od",
          "Charges beyond your plan. Billed to your account this cycle."
        )
      );
    }
  }

  if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
    const incl = snapshot.used ?? 0;
    const free = snapshot.bonusSpendCents;
    const tracked = snapshot.totalSpendCents ?? incl + free;
    const pct = tracked > 0 ? Math.min(100, (free / tracked) * 100) : 0;
    meters.push(
      meterRow(
        "Free bonus",
        pct,
        `${usd(free)} (${pct.toFixed(0)}% of total usage)`,
        "bonus",
        `Promotional credits from Cursor or model providers. Not billed.`
      )
    );
  }

  if (
    snapshot.teamPoolUsedCents != null &&
    snapshot.teamPoolLimitCents != null &&
    snapshot.teamPoolLimitCents > 0
  ) {
    const pct = Math.min(100, (snapshot.teamPoolUsedCents / snapshot.teamPoolLimitCents) * 100);
    meters.push(
      meterRow(
        "Team pool (shared)",
        pct,
        `${usd(snapshot.teamPoolUsedCents)} / ${usd(snapshot.teamPoolLimitCents)} (${pct.toFixed(0)}%)`,
        "team",
        "Shared across your entire team. Every teammate sees the same number here."
      )
    );
  }

  if (snapshot.autoPercentUsed != null || snapshot.apiPercentUsed != null) {
    meters.push(`<h3 class="subh">Model usage (%)</h3>`);
  }
  if (snapshot.autoPercentUsed != null) {
    meters.push(
      meterRow(
        "Auto & Cursor models",
        snapshot.autoPercentUsed,
        `${snapshot.autoPercentUsed.toFixed(1)}%`,
        "inc",
        "Usage of Cursor's built-in models (Auto, Composer, etc.)"
      )
    );
  }
  if (snapshot.apiPercentUsed != null) {
    meters.push(
      meterRow(
        "API models (Claude, GPT, etc.)",
        snapshot.apiPercentUsed,
        `${snapshot.apiPercentUsed.toFixed(1)}%`,
        "od",
        "Usage of third-party models you select manually."
      )
    );
  }

  const glance = buildGlanceLines(snapshot, delta);
  if (planHint) glance.push(planHint);

  return `<div class="card">
    <h2>Spend this cycle</h2>
    ${meters.join("") || `<p class="muted">No spend meters yet.</p>`}
    ${
      glance.length
        ? `<div class="notes"><h3 class="subh">At a glance</h3><ul>${glance
            .map((n) => `<li>${esc(n)}</li>`)
            .join("")}</ul></div>`
        : ""
    }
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

function findingsCard(findings: PracticeFinding[], lookbackHours: number): string {
  const scope = `Checks last <strong>${lookbackHours}h</strong> of <strong>all account chats</strong> (usage API), not only the open chat. Range chips above do not change this.`;
  if (!findings.length) {
    return `<div class="card ok"><h2>Best practices</h2><p class="muted">${scope}</p><p class="muted">No issues in that window. Prefer default / composer-2.5; avoid -fast.</p></div>`;
  }
  const items = findings
    .map((f) => `<li><strong>${esc(f.title)}</strong><br/>${esc(f.message)}</li>`)
    .join("");
  return `<div class="card warn"><h2>Best practice nags</h2><p class="muted">${scope}</p><ul class="bp">${items}</ul></div>`;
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
  .agent-split {
    margin-bottom: 12px;
    padding: 10px 14px;
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 20%, var(--border));
    border-radius: 8px;
    font-size: 12px;
    line-height: 1.5;
  }
</style>
</head>
<body>
  <h1>Usage</h1>
  <p class="muted">Billing cycle spend · models &amp; events: ${esc(args.rangeLabel)}${args.sessionCostCents && args.sessionCostCents > 0 ? ` · <strong>session ${usd(args.sessionCostCents)}</strong>` : ""}</p>

  <div class="grid grid-2">
    ${summaryCard(args.snapshot, args.delta, args.planHint)}
    ${cycleCard(args.snapshot)}
  </div>

  ${findingsCard(args.findings, args.bpLookbackHours)}

  <div class="toolbar">
    ${buttons}
    <button class="btn" id="refresh">Refresh</button>
    <button class="btn" id="dash">Open cursor.com</button>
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
