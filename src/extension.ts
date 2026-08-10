import * as vscode from "vscode";
import { defaultStateDbPath, readAccessToken } from "./auth";
import { enrichPersonalOnDemand, fetchAggregatedUsageRaw, fetchPrevCycleOnDemandCents, fetchUsageEventsRaw, fetchUsagePartials } from "./api";
import { evaluateAlerts, type AlertConfig } from "./alerts";
import {
  analyzeBestPractices,
  parsePracticeEvents,
  practiceDayKey,
  type PracticeConfig,
  type PracticeFinding,
} from "./bestPractices";
import { mergePartials } from "./merge";
import { formatCopySnapshot, formatDetailsPlain } from "./format";
import {
  computeSpendDelta,
  pushSample,
  sampleFromSnapshot,
  type SpendDelta,
  type UsageSample,
} from "./history";
import { loadCatalog, planHint } from "./pricing";
import { clearAdminApiKey, classifyModelSpeed, fetchAdminUsageEvents, getAdminApiKey } from "./adminApi";
import { openAdminPanel, promptAndSaveAdminKey } from "./adminPanel";
import { openUsagePanel } from "./panel";
import {
  advanceWatermark,
  formatSpeedHitsToast,
  newSpeedHits,
} from "./speedAlerts";
import { UsageStatusBar } from "./statusBar";
import type { DisplayFormat, UsageSnapshot } from "./types";

const STATE_FIRED = "cursorUsage.firedAlerts";
const STATE_HISTORY = "cursorUsage.sampleHistory";
const STATE_BP_FIRED = "cursorUsage.bpFired";
const STATE_SPEED_WM = "cursorUsage.speedWatermarkMs";
const STATE_ADMIN_SPEED_WM = "cursorUsage.adminSpeedWatermarkMs";
const STATE_ADMIN_SPEED_LAST = "cursorUsage.adminSpeedLastRunMs";

let bar: UsageStatusBar | undefined;
let timer: NodeJS.Timeout | undefined;
let last: UsageSnapshot | null = null;
let lastPlanHint: string | undefined;
let lastDelta: SpendDelta | null = null;
let lastFindings: PracticeFinding[] = [];
let lastPrevCycleCents: number | null = null;
let sessionStartCents: number | null = null;
let sessionToastShownCents = 0;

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
    startExpanded: c.get<boolean>("startExpanded", false),
    lockView: c.get<boolean>("lockView", false),
    alertsEnabled: c.get<boolean>("alertsEnabled", true),
    alertExtraUsd: c.get<number>("alertExtraUsd", 50),
    alertTeamPoolPercent: c.get<number>("alertTeamPoolPercent", 80),
    alertIncludedExhausted: c.get<boolean>("alertIncludedExhausted", true),
    deltaWindowHours: Math.max(0.25, c.get<number>("deltaWindowHours", 1)),
    bestPracticesEnabled: c.get<boolean>("bestPracticesEnabled", true),
    bpWarnFast: c.get<boolean>("bpWarnFast", true),
    bpWarnMax: c.get<boolean>("bpWarnMax", true),
    bpWarnLongChat: c.get<boolean>("bpWarnLongChat", true),
    bpLongChatMaxRequests: c.get<number>("bpLongChatMaxRequests", 30),
    bpLongChatMaxHours: c.get<number>("bpLongChatMaxHours", 24),
    bpWarnExpensiveShort: c.get<boolean>("bpWarnExpensiveShort", true),
    bpShortOutputTokens: c.get<number>("bpShortOutputTokens", 800),
    bpWarnPremiumHeavy: c.get<boolean>("bpWarnPremiumHeavy", true),
    bpPremiumSharePercent: c.get<number>("bpPremiumSharePercent", 40),
    bpLookbackHours: Math.max(1, c.get<number>("bpLookbackHours", 24)),
    bpNotify: c.get<boolean>("bpNotify", true),
    speedModelAlerts: c.get<boolean>("speedModelAlerts", true),
    adminSpeedModelAlerts: c.get<boolean>("adminSpeedModelAlerts", true),
    adminSpeedAlertIntervalMinutes: Math.max(
      5,
      c.get<number>("adminSpeedAlertIntervalMinutes", 10)
    ),
  };
}

function practiceCfg(): PracticeConfig {
  const c = cfg();
  return {
    enabled: c.bestPracticesEnabled,
    warnFast: c.bpWarnFast,
    warnMax: c.bpWarnMax,
    warnLongChat: c.bpWarnLongChat,
    longChatMaxRequests: c.bpLongChatMaxRequests,
    longChatMaxHours: c.bpLongChatMaxHours,
    warnExpensiveShort: c.bpWarnExpensiveShort,
    shortOutputTokens: c.bpShortOutputTokens,
    warnPremiumHeavy: c.bpWarnPremiumHeavy,
    premiumSharePercent: c.bpPremiumSharePercent,
  };
}

function alertCfg(): AlertConfig {
  const c = cfg();
  return {
    enabled: c.alertsEnabled,
    extraUsd: c.alertExtraUsd,
    teamPoolPercent: c.alertTeamPoolPercent,
    includedExhausted: c.alertIncludedExhausted,
  };
}

function loadFired(context: vscode.ExtensionContext): Set<string> {
  return new Set(context.globalState.get<string[]>(STATE_FIRED, []));
}

async function saveFired(context: vscode.ExtensionContext, fired: Set<string>) {
  await context.globalState.update(STATE_FIRED, [...fired]);
}

function loadHistory(context: vscode.ExtensionContext): UsageSample[] {
  return context.globalState.get<UsageSample[]>(STATE_HISTORY, []);
}

async function saveHistory(context: vscode.ExtensionContext, history: UsageSample[]) {
  await context.globalState.update(STATE_HISTORY, history);
}

/** Sticky dialog — stays until user clicks a button (toasts auto-dismiss in Cursor). */
async function stickyWarning(
  message: string,
  detail: string | undefined,
  ...actions: string[]
): Promise<string | undefined> {
  const buttons = actions.length > 0 ? actions : ["Close"];
  return vscode.window.showWarningMessage(
    message,
    { modal: true, detail },
    ...buttons
  );
}

async function maybeAlert(context: vscode.ExtensionContext, snapshot: UsageSnapshot) {
  const fired = loadFired(context);
  const events = evaluateAlerts(snapshot, alertCfg(), fired);
  if (!events.length) return 0;

  for (const ev of events) fired.add(ev.id);
  await saveFired(context, fired);

  const detail = events.map((e, i) => `${i + 1}. ${e.message}`).join("\n\n");
  const choice = await stickyWarning(
    `Cursor Usage: ${events.length} spend alert(s)`,
    `${detail}\n\nThis dialog stays open until you click a button.`,
    "Open Panel",
    "Close"
  );
  if (choice === "Open Panel") {
    void vscode.commands.executeCommand("cursorUsage.openPanel");
  }
  return events.length;
}

async function maybeBestPracticeNags(
  context: vscode.ExtensionContext,
  token: string,
  opts: { force?: boolean; notify?: boolean } = {}
) {
  const notify = opts.notify !== false;
  const c = cfg();
  const now = Date.now();
  const start = now - c.bpLookbackHours * 3_600_000;

  if (!c.bestPracticesEnabled && !(c.speedModelAlerts && (c.bpWarnFast || c.bpWarnMax))) {
    lastFindings = [];
    bar?.setFindingCount(0);
    return;
  }

  const raw = await fetchUsageEventsRaw(c.apiBaseUrl, token, start, now, 1, 200);
  const practiceEvents = parsePracticeEvents(raw);

  if (c.bestPracticesEnabled) {
    lastFindings = analyzeBestPractices(practiceEvents, practiceCfg());
    bar?.setFindingCount(lastFindings.length);
  } else {
    lastFindings = [];
    bar?.setFindingCount(0);
  }

  // ASAP fast/max: toast on new events since watermark (not once-per-day)
  if (notify && c.speedModelAlerts && (c.bpWarnFast || c.bpWarnMax)) {
    await maybePersonalSpeedToasts(context, practiceEvents);
  }

  if (!c.bestPracticesEnabled || !notify || !c.bpNotify || lastFindings.length === 0) return;

  // Once/day sticky for non-speed rules (speed already toasted above)
  const day = practiceDayKey(now);
  const fired = new Set(context.globalState.get<string[]>(STATE_BP_FIRED, []));
  const todays = [...fired].filter((k) => k.endsWith(`:${day}`));
  const firedToday = new Set(todays);

  const toShow = lastFindings.filter((f) => {
    if (f.rule === "fast" || f.rule === "max") return false; // handled by speed toasts
    const id = `${f.key}:${day}`;
    if (!opts.force && firedToday.has(id)) return false;
    if (!opts.force) firedToday.add(id);
    return true;
  });

  if (!opts.force) {
    await context.globalState.update(STATE_BP_FIRED, [...firedToday]);
  }
  if (!toShow.length) return;

  const detail =
    `Scans last ${c.bpLookbackHours}h of all account usage (every chat), not just the open chat.\n\n` +
    toShow.map((f, i) => `${i + 1}. ${f.title}\n${f.message}`).join("\n\n") +
    `\n\nThis dialog stays open until you click a button.`;
  const choice = await stickyWarning(
    `Cursor Usage: ${toShow.length} anomal${toShow.length === 1 ? "y" : "ies"}`,
    detail,
    "Open Panel",
    "Close"
  );
  if (choice === "Open Panel") {
    void vscode.commands.executeCommand("cursorUsage.openPanel");
  }
}

async function maybePersonalSpeedToasts(
  context: vscode.ExtensionContext,
  events: { timestamp: number; model: string }[]
) {
  const c = cfg();
  const watermark = context.globalState.get<number>(STATE_SPEED_WM, 0);
  const next = advanceWatermark(events, watermark);
  if (watermark === 0) {
    // Bootstrap: don't spam historical hits on first install
    await context.globalState.update(STATE_SPEED_WM, next || Date.now());
    return;
  }
  const hits = newSpeedHits(events, watermark, {
    warnFast: c.bpWarnFast,
    warnMax: c.bpWarnMax,
  });
  await context.globalState.update(STATE_SPEED_WM, next);
  if (!hits.length) return;
  const detail = formatSpeedHitsToast(hits);
  void vscode.window
    .showWarningMessage(
      `Cursor Usage: ${hits[0].kind.toUpperCase()} — ${hits[0].model}${hits.length > 1 ? ` (+${hits.length - 1})` : ""}`,
      "Open Panel",
      "Dismiss"
    )
    .then((choice) => {
      if (choice === "Open Panel") {
        void vscode.commands.executeCommand("cursorUsage.openPanel");
      }
    });
  void vscode.window.setStatusBarMessage(`Fast/Max: ${detail.split("\n")[0]}`, 8000);
}

/** Team watch: 1 Admin API page every N minutes when key present. */
async function maybeAdminSpeedAlerts(context: vscode.ExtensionContext) {
  const c = cfg();
  if (!c.adminSpeedModelAlerts) return;
  if (!c.bpWarnFast && !c.bpWarnMax) return;
  const key = await getAdminApiKey(context.secrets);
  if (!key) return;

  const now = Date.now();
  const lastRun = context.globalState.get<number>(STATE_ADMIN_SPEED_LAST, 0);
  const intervalMs = c.adminSpeedAlertIntervalMinutes * 60_000;
  if (now - lastRun < intervalMs) return;
  await context.globalState.update(STATE_ADMIN_SPEED_LAST, now);

  try {
    const start = now - Math.max(2 * 60 * 60_000, intervalMs * 2);
    const { events } = await fetchAdminUsageEvents(key, start, now, {
      maxPages: 1,
      pageSize: 100,
    });
    const watermark = context.globalState.get<number>(STATE_ADMIN_SPEED_WM, 0);
    const next = advanceWatermark(events, watermark);
    if (watermark === 0) {
      await context.globalState.update(STATE_ADMIN_SPEED_WM, next || now);
      return;
    }
    const hits = newSpeedHits(
      events.map((e) => ({
        timestamp: e.timestamp,
        model: e.model,
        email: e.email,
      })),
      watermark,
      { warnFast: c.bpWarnFast, warnMax: c.bpWarnMax }
    ).filter((h) => {
      // Defense: only alert when classify agrees (same buckets as Admin UI)
      const cls = classifyModelSpeed(h.model);
      return cls === "fast" || cls === "max";
    });
    await context.globalState.update(STATE_ADMIN_SPEED_WM, next);
    if (!hits.length) return;
    const detail = formatSpeedHitsToast(hits);
    void vscode.window
      .showWarningMessage(
        `Team: ${hits.length} new fast/max request(s)`,
        { modal: false },
        "Open Admin",
        "Dismiss"
      )
      .then((choice) => {
        if (choice === "Open Admin") {
          void vscode.commands.executeCommand("cursorUsage.openAdminPanel");
        }
      });
    void vscode.window.setStatusBarMessage(`Team Fast/Max — ${detail.split("\n")[0]}`, 10_000);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Soft-fail: rate limits shouldn't break personal refresh
    void vscode.window.setStatusBarMessage(`Team speed watch skipped (${msg.slice(0, 60)})`, 5000);
  }
}


function centsToUsdShort(c: number): string {
  return c >= 100 ? `$${(c / 100).toFixed(0)}` : `$${(c / 100).toFixed(2)}`;
}

function maybeSessionToast(snapshot: UsageSnapshot) {
  const current = snapshot.totalSpendCents;
  if (current == null) return;
  if (sessionStartCents == null) {
    sessionStartCents = current;
    return;
  }
  const spent = current - sessionStartCents;
  if (spent <= 0) return;
  // ponytail: toast every $5 increment, not on every poll
  const threshold = 500;
  const nextNotch = sessionToastShownCents + threshold;
  if (spent >= nextNotch) {
    sessionToastShownCents = Math.floor(spent / threshold) * threshold;
    void vscode.window.showInformationMessage(
      `This session: ${centsToUsdShort(spent)} spent since opening Cursor.`
    );
  }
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
    let snapshot = mergePartials(partials, { previous: last });
    if (snapshot.kind === "unknown" && !snapshot.stale) {
      bar.showError("Could not parse usage from Cursor API.");
      return;
    }
    if (!snapshot.stale) {
      snapshot = await enrichPersonalOnDemand(c.apiBaseUrl, token, snapshot);
      if (lastPrevCycleCents == null) {
        lastPrevCycleCents = await fetchPrevCycleOnDemandCents(c.apiBaseUrl, token, snapshot.billingCycleStart);
      }
    }

    const sample = sampleFromSnapshot(snapshot);
    let history = loadHistory(context);
    lastDelta = computeSpendDelta(history, sample, c.deltaWindowHours * 3_600_000);
    history = pushSample(history, sample);
    await saveHistory(context, history);

    last = snapshot;
    const catalog = await loadCatalog(context.extensionPath, c.pricingUrl);
    lastPlanHint = planHint(catalog, snapshot.membershipType);
    bar.update(
      snapshot,
      c.displayFormat,
      c.warningRemainingPercent,
      c.criticalRemainingPercent,
      lastPlanHint,
      lastDelta
    );

    if (!snapshot.stale) {
      maybeSessionToast(snapshot);
      const sessionSpent = (sessionStartCents != null && snapshot.totalSpendCents != null)
        ? Math.max(0, snapshot.totalSpendCents - sessionStartCents) : null;
      bar.setSessionCost(sessionSpent);
      await maybeAlert(context, snapshot);
      try {
        await maybeBestPracticeNags(context, token);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        void vscode.window.setStatusBarMessage(
          `Cursor Usage: anomaly scan failed (${msg})`,
          5000
        );
      }
      void maybeAdminSpeedAlerts(context);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : "refresh failed";
    if (last) {
      const c2 = cfg();
      bar.update(
        { ...last, stale: true },
        c2.displayFormat,
        c2.warningRemainingPercent,
        c2.criticalRemainingPercent,
        lastPlanHint,
        lastDelta
      );
    } else {
      bar.showError(msg);
    }
  }
}

function showDetails() {
  if (!last) {
    void vscode.window.showInformationMessage("Cursor Usage: no data yet. Try Refresh.");
    return;
  }
  const text = formatDetailsPlain(last, lastPlanHint, lastDelta);
  void vscode.window
    .showInformationMessage(text, { modal: false }, "Copy", "Open Dashboard", "Refresh")
    .then((choice) => {
      if (choice === "Copy") {
        void vscode.commands.executeCommand("cursorUsage.copySnapshot");
      } else if (choice === "Open Dashboard") {
        void vscode.env.openExternal(vscode.Uri.parse("https://cursor.com/dashboard/usage"));
      } else if (choice === "Refresh") {
        void vscode.commands.executeCommand("cursorUsage.refresh");
      }
    });
}

export function activate(context: vscode.ExtensionContext) {
  bar = new UsageStatusBar();
  context.subscriptions.push(bar);

  const applyViewPrefs = () => {
    const c = cfg();
    bar?.configureView({ startExpanded: c.startExpanded, lockView: c.lockView });
  };
  applyViewPrefs();

  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.openPanel", async () => {
      if (!last) await refresh(context);
      const c = cfg();
      openUsagePanel({
        getSnapshot: () => last,
        getPlanHint: () => lastPlanHint,
        getDelta: () => lastDelta,
        getFindings: () => lastFindings,
        getPracticeConfig: () => ({
          lookbackHours: cfg().bpLookbackHours,
          config: practiceCfg(),
        }),
        getApiBaseUrl: () => c.apiBaseUrl,
        getStateDbPath: () => c.stateDbPath,
        getSessionCost: () => (sessionStartCents != null && last?.totalSpendCents != null)
          ? Math.max(0, last.totalSpendCents - sessionStartCents) : null,
        getPrevCycleCents: () => lastPrevCycleCents,
        openAdmin: () => {
          void vscode.commands.executeCommand("cursorUsage.openAdminPanel");
        },
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.openAdminPanel", async () => {
      await openAdminPanel({
        secrets: context.secrets,
        getCycleStartMs: () => {
          const s = last?.billingCycleStart;
          if (!s) return null;
          const ms = Date.parse(s);
          return Number.isFinite(ms) ? ms : null;
        },
      });
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.setAdminApiKey", async () => {
      const ok = await promptAndSaveAdminKey(context.secrets);
      if (ok) void vscode.commands.executeCommand("cursorUsage.openAdminPanel");
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.clearAdminApiKey", async () => {
      await clearAdminApiKey(context.secrets);
      void vscode.window.showInformationMessage("Cursor Usage: admin API key cleared.");
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.toggleExpand", async () => {
      if (!bar) return;
      if (!last) await refresh(context);
      const expanded = bar.toggleExpand();
      if (expanded === null) {
        void vscode.window.setStatusBarMessage("Cursor Usage: view locked (see settings)", 2000);
        return;
      }
      void vscode.window.setStatusBarMessage(
        expanded ? "Cursor Usage: expanded" : "Cursor Usage: compact",
        1500
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.refresh", () => refresh(context))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.showDetails", () => showDetails())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.copySnapshot", async () => {
      if (!last) {
        void vscode.window.showInformationMessage("Cursor Usage: nothing to copy yet.");
        return;
      }
      const text = formatCopySnapshot(last, lastPlanHint, lastDelta);
      await vscode.env.clipboard.writeText(text);
      void vscode.window.showInformationMessage("Cursor Usage: snapshot copied.");
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.openDashboard", () => {
      void vscode.env.openExternal(vscode.Uri.parse("https://cursor.com/dashboard/usage"));
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.resetAlerts", async () => {
      await context.globalState.update(STATE_FIRED, []);
      await context.globalState.update(STATE_BP_FIRED, []);
      await context.globalState.update(STATE_SPEED_WM, 0);
      await context.globalState.update(STATE_ADMIN_SPEED_WM, 0);
      await context.globalState.update(STATE_ADMIN_SPEED_LAST, 0);
      void vscode.window.showInformationMessage(
        "Cursor Usage: alert memory cleared. Refresh or Check Anomalies to see toasts again."
      );
      void refresh(context);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("cursorUsage.checkBestPractices", async () => {
      const c = cfg();
      const token = await readAccessToken(c.stateDbPath);
      if (!token) {
        void vscode.window.showErrorMessage("Cursor Usage: not signed in.");
        return;
      }
      // Scan only here — one modal (don't also toast inside maybeBestPracticeNags)
      await maybeBestPracticeNags(context, token, { force: true, notify: false });
      if (lastFindings.length === 0) {
        void vscode.window.showInformationMessage(
          `Anomalies: no issues in the last ${c.bpLookbackHours}h of account usage (all chats).`
        );
      } else {
        const detail =
          `Scans last ${c.bpLookbackHours}h of all account usage (every chat), not just the open chat.\n\n` +
          lastFindings
            .map((f, i) => `${i + 1}. ${f.title}\n${f.message}`)
            .join("\n\n") +
          `\n\nThis dialog stays open until you click a button.`;
        const choice = await stickyWarning(
          `Found ${lastFindings.length} anomal${lastFindings.length === 1 ? "y" : "ies"}`,
          detail,
          "Open Panel",
          "Close"
        );
        if (choice === "Open Panel") {
          void vscode.commands.executeCommand("cursorUsage.openPanel");
        }
      }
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
      if (e.affectsConfiguration("cursorUsage")) {
        applyViewPrefs();
        startTimer();
        void refresh(context);
      }
    })
  );

  void refresh(context);
}

export function deactivate() {
  if (timer) clearInterval(timer);
  bar = undefined;
  last = null;
  lastPlanHint = undefined;
  lastDelta = null;
  lastFindings = [];
  sessionStartCents = null;
  sessionToastShownCents = 0;
}
