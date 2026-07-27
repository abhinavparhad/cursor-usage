import * as vscode from "vscode";
import { readAccessToken } from "./auth";
import { fetchAggregatedUsageRaw, fetchUsageEventsRaw } from "./api";
import {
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
  cycleCountdown,
  cycleProgressRatio,
  formatCycleDate,
  remainingPercent,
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
};

let panel: vscode.WebviewPanel | undefined;

export function openUsagePanel(deps: PanelDeps) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    void loadAndRender(panel, deps, "7d");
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
      await loadAndRender(panel, deps, (msg.preset as RangePreset) || "7d");
    }
  });

  void loadAndRender(panel, deps, "7d");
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
      p.webview.html = errorHtml("Not signed in — open Cursor account, then refresh.");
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
        "Plan dollars included in your seat this cycle"
      )
    );
  }

  if (snapshot.onDemandUsedCents != null) {
    if (snapshot.onDemandLimitCents != null && snapshot.onDemandLimitCents > 0) {
      const pct = Math.min(100, (snapshot.onDemandUsedCents / snapshot.onDemandLimitCents) * 100);
      meters.push(
        meterRow(
          "Your on-demand (extra)",
          pct,
          `${usd(snapshot.onDemandUsedCents)} / ${usd(snapshot.onDemandLimitCents)} (${pct.toFixed(0)}%)`,
          "od",
          "Billed to you beyond included"
        )
      );
    } else if (snapshot.teamPoolLimitCents != null && snapshot.teamPoolLimitCents > 0) {
      // No personal cap — show seat spend vs team pool size so the bar still moves
      const pct = Math.min(100, (snapshot.onDemandUsedCents / snapshot.teamPoolLimitCents) * 100);
      meters.push(
        meterRow(
          "Your on-demand (extra)",
          pct,
          `${usd(snapshot.onDemandUsedCents)} (${pct.toFixed(1)}% of team pool)`,
          "od",
          "Billed to you beyond included. No personal spend cap — bar is your seat vs team pool limit."
        )
      );
    } else {
      meters.push(
        meterRow(
          "Your on-demand (extra)",
          100,
          usd(snapshot.onDemandUsedCents),
          "od",
          "Billed to you beyond included (no spend cap to compare against)"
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
        "Free bonus (not billed)",
        pct,
        `${usd(free)} (${pct.toFixed(0)}% of tracked plan usage)`,
        "bonus",
        `Provider/Cursor promo — not charged. Tracked = included ${usd(incl)} + free ${usd(free)} = ${usd(tracked)}.`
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
        "Team pool",
        pct,
        `${usd(snapshot.teamPoolUsedCents)} / ${usd(snapshot.teamPoolLimitCents)} (${pct.toFixed(0)}%)`,
        "team",
        "Shared org on-demand pool (all seats)"
      )
    );
  }

  if (snapshot.autoPercentUsed != null || snapshot.apiPercentUsed != null) {
    meters.push(`<h3 class="subh">Included allowance by model family</h3>`);
  }
  if (snapshot.autoPercentUsed != null) {
    meters.push(
      meterRow(
        "Auto & Cursor models",
        snapshot.autoPercentUsed,
        `${snapshot.autoPercentUsed.toFixed(1)}% of that included bucket used`,
        "inc",
        "Composer / Auto / Cursor models drawing from the Cursor-models included pool"
      )
    );
  }
  if (snapshot.apiPercentUsed != null) {
    meters.push(
      meterRow(
        "Other models (Claude, GPT, …)",
        snapshot.apiPercentUsed,
        `${snapshot.apiPercentUsed.toFixed(1)}% of that included bucket used`,
        "od",
        "Third-party models drawing from the Other-models included pool"
      )
    );
  }

  const rem = remainingPercent(snapshot);
  const notes: string[] = [];
  if (rem != null) {
    notes.push(
      rem <= 0
        ? `Your <strong>included</strong> allowance is fully used this cycle.`
        : `<strong>${rem.toFixed(0)}%</strong> of your included allowance is still unused.`
    );
  }
  if (planHint) notes.push(esc(planHint));
  if (delta?.extraDeltaCents != null) {
    const sign = delta.extraDeltaCents >= 0 ? "+" : "";
    const amt = `$${Math.abs(delta.extraDeltaCents / 100).toFixed(2)}`;
    notes.push(
      delta.extraDeltaCents >= 0
        ? `Your on-demand spend rose by <strong>${amt}</strong> in the last ~1 hour.`
        : `Your on-demand spend fell by <strong>${amt}</strong> in the last ~1 hour.`
    );
  }
  if (delta?.teamDeltaCents != null) {
    const amt = `$${Math.abs(delta.teamDeltaCents / 100).toFixed(2)}`;
    notes.push(
      delta.teamDeltaCents >= 0
        ? `Team pool spend rose by <strong>${amt}</strong> in the last ~1 hour (all seats).`
        : `Team pool spend fell by <strong>${amt}</strong> in the last ~1 hour (all seats).`
    );
  }

  return `<div class="card">
    <h2>Spend this cycle</h2>
    ${meters.join("") || `<p class="muted">No spend meters yet.</p>`}
    ${
      notes.length
        ? `<div class="notes"><h3 class="subh">At a glance</h3><ul>${notes.map((n) => `<li>${n}</li>`).join("")}</ul></div>`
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
    <div class="kv"><span>Started</span><strong>${esc(start ?? "—")}</strong></div>
    <div class="kv"><span>Resets</span><strong>${esc(end ?? "—")}</strong></div>
    <div class="kv"><span>Countdown</span><strong>${esc(reset ?? "—")}</strong></div>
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
    --card: var(--vscode-sideBar-background, var(--vscode-editorWidget-background));
    --border: var(--vscode-widget-border, rgba(127,127,127,.25));
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --od: #fdba74;
    --inc: #86efac;
    --team: #93c5fd;
    --bonus: #fde68a;
  }
  body {
    margin: 0;
    padding: 16px 18px 40px;
    font-family: var(--vscode-font-family), system-ui, sans-serif;
    font-size: 13px;
    color: var(--fg);
    background: var(--bg);
  }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  h2 { font-size: 13px; font-weight: 600; margin: 0 0 10px; letter-spacing: .01em; }
  .muted { color: var(--muted); margin: 0 0 12px; }
  .footnotes { margin-top: 12px !important; margin-bottom: 0 !important; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 4px 0 16px; }
  .chip {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 999px;
    padding: 4px 10px;
    cursor: pointer;
    font: inherit;
  }
  .chip.active { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
  .btn {
    margin-left: auto;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 6px;
    padding: 5px 10px;
    cursor: pointer;
    font: inherit;
  }
  .grid { display: grid; gap: 16px; }
  @media (min-width: 900px) {
    .grid-2 { grid-template-columns: 1fr 1fr; }
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 16px;
  }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 8px 6px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: middle; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: var(--vscode-editor-font-family), ui-monospace, monospace; font-size: 12px; }
  .kv { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; }
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    border: 1px solid var(--border);
  }
  .pill.od { color: var(--od); }
  .pill.inc { color: var(--inc); }
  .card.warn { border-color: color-mix(in srgb, var(--od) 50%, var(--border)); }
  .card.ok { border-color: color-mix(in srgb, var(--inc) 40%, var(--border)); }
  ul.bp { margin: 8px 0 0; padding-left: 18px; }
  ul.bp li { margin-bottom: 12px; line-height: 1.4; }
  .meter { margin: 0 0 16px; }
  .meter:last-of-type { margin-bottom: 4px; }
  .meter-head { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 4px; font-size: 12px; }
  .meter-hint { margin: 0 0 8px; font-size: 11px; color: var(--muted); line-height: 1.4; }
  .subh { font-size: 12px; font-weight: 600; margin: 18px 0 12px; color: var(--muted); }
  .notes { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--border); }
  .notes .subh { margin-top: 0; }
  .notes ul { margin: 0; padding-left: 18px; color: var(--muted); }
  .notes li { margin: 6px 0; line-height: 1.4; }
  .track, .mini-track {
    height: 8px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 12%, transparent);
    overflow: hidden;
  }
  .mini-track { height: 4px; margin-top: 4px; max-width: 220px; }
  .fill { height: 100%; border-radius: 999px; }
  .fill.inc { background: var(--inc); }
  .fill.od { background: var(--od); }
  .fill.team { background: var(--team); }
  .fill.bonus { background: var(--bonus); }
  .fill.muted { background: color-mix(in srgb, var(--fg) 45%, transparent); }
  .model-name { margin-bottom: 2px; }
  .tier-note { font-size: 12px; color: var(--muted); margin: 0 0 10px; }
</style>
</head>
<body>
  <h1>Usage</h1>
  <p class="muted">${esc(args.rangeLabel)} · unofficial in-editor view</p>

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
      <h2>Models in window</h2>
      <p class="tier-note">
        Cursor models ${cursorTokenPct.toFixed(1)}% · Other ${otherTokenPct.toFixed(1)}% of tokens
        · window cost ${esc(formatUsdFromCents(args.agg.totalCostCents))}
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
