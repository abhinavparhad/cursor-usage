import * as vscode from "vscode";
import { formatStatusText, formatTooltipMarkdown, remainingPercent } from "./format";
import type { SpendDelta } from "./history";
import type { DisplayFormat, UsageSnapshot } from "./types";

export class UsageStatusBar {
  private item: vscode.StatusBarItem;
  private expanded = false;
  private lockView = false;
  private lastSnapshot: UsageSnapshot | null = null;
  private lastFormat: DisplayFormat = "remaining";
  private lastWarn = 20;
  private lastCrit = 10;
  private lastPlanHint: string | undefined;
  private lastDelta: SpendDelta | null = null;
  private findingCount = 0;
  private sessionCostCents: number | null = null;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = "cursorUsage.openPanel";
    this.item.name = "Cursor Usage";
    this.item.show();
  }

  dispose() {
    this.item.dispose();
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  configureView(opts: { startExpanded: boolean; lockView: boolean }) {
    this.lockView = opts.lockView;
    this.expanded = opts.startExpanded;
    this.rerender();
  }

  toggleExpand(): boolean | null {
    if (this.lockView) return null;
    this.expanded = !this.expanded;
    this.rerender();
    return this.expanded;
  }

  setFindingCount(n: number) {
    this.findingCount = n;
    this.rerender();
  }

  setSessionCost(cents: number | null) {
    this.sessionCostCents = cents;
    this.rerender();
  }

  showSignIn() {
    this.lastSnapshot = null;
    this.item.text = "$(account) Usage: sign in";
    this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
    this.item.tooltip = "Cursor session not found. Sign in to Cursor, then refresh.";
  }

  showError(msg: string) {
    this.lastSnapshot = null;
    this.item.text = "$(warning) Usage: error";
    this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
    this.item.tooltip = msg;
  }

  update(
    snapshot: UsageSnapshot,
    displayFormat: DisplayFormat,
    warnPct: number,
    critPct: number,
    planHintText?: string,
    delta?: SpendDelta | null
  ) {
    this.lastSnapshot = snapshot;
    this.lastFormat = displayFormat;
    this.lastWarn = warnPct;
    this.lastCrit = critPct;
    this.lastPlanHint = planHintText;
    this.lastDelta = delta ?? null;
    this.rerender();
  }

  private rerender() {
    if (!this.lastSnapshot) return;
    const snapshot = this.lastSnapshot;
    let text = formatStatusText(snapshot, this.lastFormat, {
      expanded: this.expanded,
      delta: this.lastDelta,
    });
    if (this.findingCount > 0) {
      text = `$(bell) ${text}`;
    }
    this.item.text = text;
    const tip = new vscode.MarkdownString(
      formatTooltipMarkdown(snapshot, this.lastPlanHint, this.lastDelta, this.sessionCostCents) +
        (this.findingCount > 0
          ? `\n\n_$(bell) ${this.findingCount} anomal${this.findingCount === 1 ? "y" : "ies"}. Open panel → Anomalies, or run **Check Anomalies**._`
          : "")
    );
    tip.isTrusted = false;
    tip.supportThemeIcons = true;
    this.item.tooltip = tip;

    this.item.backgroundColor = undefined;
    const rem = remainingPercent(snapshot);
    const overIncluded =
      snapshot.kind === "cents" && snapshot.remaining != null && snapshot.remaining <= 0;
    const teamPct =
      snapshot.teamPoolLimitCents != null &&
      snapshot.teamPoolLimitCents > 0 &&
      snapshot.teamPoolUsedCents != null
        ? (snapshot.teamPoolUsedCents / snapshot.teamPoolLimitCents) * 100
        : null;

    if (overIncluded) {
      // Included API pool empty — warn; red only if team pool is actually hot
      if (teamPct != null && teamPct >= 100 - this.lastCrit) {
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      } else {
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      }
    } else if (rem != null) {
      if (rem <= this.lastCrit) {
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      } else if (rem <= this.lastWarn) {
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      }
    }
  }
}
