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
import { openUsagePanel } from "./panel";
import { UsageStatusBar } from "./statusBar";
import type { DisplayFormat, UsageSnapshot } from "./types";

const STATE_FIRED = "cursorUsage.firedAlerts";
const STATE_HISTORY = "cursorUsage.sampleHistory";
const STATE_BP_FIRED = "cursorUsage.bpFired";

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
    bpWarnLongChat: c.get<boolean>("bpWarnLongChat", true),
    bpLongChatMaxRequests: c.get<number>("bpLongChatMaxRequests", 30),
    bpLongChatMaxHours: c.get<number>("bpLongChatMaxHours", 24),
    bpWarnExpensiveShort: c.get<boolean>("bpWarnExpensiveShort", true),
    bpShortOutputTokens: c.get<number>("bpShortOutputTokens", 800),
    bpWarnPremiumHeavy: c.get<boolean>("bpWarnPremiumHeavy", true),
    bpPremiumSharePercent: c.get<number>("bpPremiumSharePercent", 40),
    bpLookbackHours: Math.max(1, c.get<number>("bpLookbackHours", 24)),
    bpNotify: c.get<boolean>("bpNotify", true),
  };
}

function practiceCfg(): PracticeConfig {
  const c = cfg();
  return {
    enabled: c.bestPracticesEnabled,
    warnFast: c.bpWarnFast,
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
  if (!c.bestPracticesEnabled) {
    lastFindings = [];
    bar?.setFindingCount(0);
    return;
  }
  const now = Date.now();
  const start = now - c.bpLookbackHours * 3_600_000;
  const raw = await fetchUsageEventsRaw(c.apiBaseUrl, token, start, now, 1, 200);
  const practiceEvents = parsePracticeEvents(raw);
  lastFindings = analyzeBestPractices(practiceEvents, practiceCfg());
  bar?.setFindingCount(lastFindings.length);

  if (!notify || !c.bpNotify || lastFindings.length === 0) return;

  const day = practiceDayKey(now);
  const fired = new Set(context.globalState.get<string[]>(STATE_BP_FIRED, []));
  const todays = [...fired].filter((k) => k.endsWith(`:${day}`));
  const firedToday = new Set(todays);

  const toShow = lastFindings.filter((f) => {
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
    `Cursor Usage: ${toShow.length} best-practice issue(s)`,
    detail,
    "Open Panel",
    "Close"
  );
  if (choice === "Open Panel") {
    void vscode.commands.executeCommand("cursorUsage.openPanel");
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
          `Cursor Usage: best-practice scan failed (${msg})`,
          5000
        );
      }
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
      });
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
      void vscode.window.showInformationMessage(
        "Cursor Usage: alert memory cleared. Refresh or Check Best Practices to see toasts again."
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
          `Best practices: no issues in the last ${c.bpLookbackHours}h of account usage (all chats).`
        );
      } else {
        const detail =
          `Scans last ${c.bpLookbackHours}h of all account usage (every chat), not just the open chat.\n\n` +
          lastFindings
            .map((f, i) => `${i + 1}. ${f.title}\n${f.message}`)
            .join("\n\n") +
          `\n\nThis dialog stays open until you click a button.`;
        const choice = await stickyWarning(
          `Found ${lastFindings.length} best-practice issue(s)`,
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
