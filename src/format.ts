import type { DisplayFormat, UsageSnapshot } from "./types";
import type { SpendDelta } from "./history";
import { formatDeltaSigned } from "./history";

function centsToUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function centsToUsdCompact(cents: number): string {
  const n = cents / 100;
  if (n >= 1000) {
    const k = n / 1000;
    return Number.isInteger(k) ? `$${k}k` : `$${k.toFixed(1)}k`;
  }
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/** Claude-style block bar. filled 0..1 */
export function progressBar(filled01: number, width = 10): string {
  const f = Math.max(0, Math.min(1, filled01));
  const filled = Math.round(f * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

export function remainingPercent(snapshot: UsageSnapshot): number | null {
  if (snapshot.limit == null || snapshot.limit <= 0 || snapshot.remaining == null) return null;
  return (snapshot.remaining / snapshot.limit) * 100;
}

function includedUsedRatio(snapshot: UsageSnapshot): number {
  if (snapshot.limit == null || snapshot.limit <= 0 || snapshot.used == null) return 0;
  return Math.min(1, snapshot.used / snapshot.limit);
}

function teamUsedRatio(snapshot: UsageSnapshot): number | null {
  if (snapshot.teamPoolLimitCents == null || snapshot.teamPoolLimitCents <= 0) return null;
  if (snapshot.teamPoolUsedCents == null) return null;
  return Math.min(1, snapshot.teamPoolUsedCents / snapshot.teamPoolLimitCents);
}

/** Human cycle countdown, e.g. "resets in 8d" */
export function cycleCountdown(endIso: string | null, now = Date.now()): string | null {
  if (!endIso) return null;
  const end = Date.parse(endIso);
  if (!Number.isFinite(end)) return null;
  const ms = end - now;
  if (ms <= 0) return "cycle ended";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 48) return `resets in ${Math.max(1, hours)}h`;
  const days = Math.floor(hours / 24);
  return `resets in ${days}d`;
}

/** 0–1 progress through billing cycle (start → end). */
export function cycleProgressRatio(
  startIso: string | null,
  endIso: string | null,
  now = Date.now()
): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.min(1, Math.max(0, (now - start) / (end - start)));
}

export function formatCycleDate(iso: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

export type StatusFormatOpts = {
  expanded?: boolean;
  barWidth?: number;
  delta?: SpendDelta | null;
};

export function formatStatusText(
  snapshot: UsageSnapshot,
  displayFormat: DisplayFormat = "remaining",
  opts: StatusFormatOpts = {}
): string {
  const expanded = opts.expanded === true;
  const barWidth = opts.barWidth ?? (expanded ? 10 : 8);
  const delta = opts.delta ?? null;

  if (snapshot.kind === "unknown" || snapshot.remaining == null || snapshot.limit == null) {
    return "Usage: error";
  }

  let core: string;

  if (snapshot.kind === "cents") {
    const inclRatio = includedUsedRatio(snapshot);
    const inclBar = progressBar(inclRatio, barWidth);
    const extra = snapshot.onDemandUsedCents;
    const pastIncluded = snapshot.pastIncludedCents;
    const teamRatio = teamUsedRatio(snapshot);

    if (!expanded) {
      if (snapshot.remaining <= 0) {
        const bar =
          teamRatio != null ? progressBar(teamRatio, barWidth) : inclBar;
        // Prefer personal billable on-demand; else this seat's spend past included (not team pool)
        const seatExtra = extra != null && extra > 0 ? extra : pastIncluded;
        let extraBit = " limit";
        if (seatExtra != null && seatExtra > 0) {
          extraBit =
            extra != null && extra > 0
              ? ` +${centsToUsdCompact(extra)}`
              : ` ~${centsToUsdCompact(seatExtra)}`;
        } else if (snapshot.teamPoolUsedCents != null && snapshot.teamPoolUsedCents > 0) {
          extraBit = ` team ${centsToUsdCompact(snapshot.teamPoolUsedCents)}`;
        }
        const d =
          delta?.extraDeltaCents != null && delta.extraDeltaCents !== 0
            ? ` ${formatDeltaSigned(delta.extraDeltaCents)}/h`
            : delta?.teamDeltaCents != null && delta.teamDeltaCents !== 0
              ? ` ${formatDeltaSigned(delta.teamDeltaCents)}/h`
              : "";
        core = `${bar}${extraBit}${d}`;
      } else if (displayFormat === "fraction" && snapshot.used != null) {
        core = `${inclBar} ${centsToUsdCompact(snapshot.used)}/${centsToUsdCompact(snapshot.limit)}`;
      } else {
        core = `${inclBar} ${centsToUsdCompact(snapshot.remaining)}`;
      }
    } else {
      const parts: string[] = [
        `${inclBar} incl ${centsToUsdCompact(snapshot.used ?? 0)}/${centsToUsdCompact(snapshot.limit)}`,
      ];
      if (extra != null && extra > 0) {
        const d =
          delta?.extraDeltaCents != null && delta.extraDeltaCents !== 0
            ? ` (${formatDeltaSigned(delta.extraDeltaCents)}/h)`
            : "";
        parts.push(`+${centsToUsdCompact(extra)} on-demand${d}`);
      } else if (pastIncluded != null && pastIncluded > 0) {
        parts.push(`~${centsToUsdCompact(pastIncluded)} past incl`);
      }
      if (teamRatio != null && snapshot.teamPoolUsedCents != null && snapshot.teamPoolLimitCents != null) {
        const td =
          delta?.teamDeltaCents != null && delta.teamDeltaCents !== 0
            ? ` (${formatDeltaSigned(delta.teamDeltaCents)}/h)`
            : "";
        parts.push(
          `team ${progressBar(teamRatio, barWidth)} ${centsToUsdCompact(snapshot.teamPoolUsedCents)}/${centsToUsdCompact(snapshot.teamPoolLimitCents)}${td}`
        );
      }
      if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
        parts.push(`bonus ${centsToUsdCompact(snapshot.bonusSpendCents)}`);
      }
      const reset = cycleCountdown(snapshot.billingCycleEnd);
      if (reset) parts.push(reset);
      core = parts.join(" · ");
    }
  } else {
    const used = snapshot.used ?? 0;
    const limit = snapshot.limit;
    const ratio = limit > 0 ? used / limit : 0;
    const bar = progressBar(ratio, barWidth);
    if (!expanded) {
      core =
        displayFormat === "fraction"
          ? `${bar} ${used}/${limit}`
          : `${bar} ${snapshot.remaining}`;
    } else {
      const reset = cycleCountdown(snapshot.billingCycleEnd);
      core = `${bar} ${used}/${limit} requests${reset ? ` · ${reset}` : ""}`;
    }
  }

  const tip = expanded ? "$(chevron-down)" : "$(chevron-right)";
  const text = `${tip} ${core}`;
  return snapshot.stale ? `${text} · stale` : text;
}

export function formatTooltipMarkdown(
  snapshot: UsageSnapshot,
  planHint?: string,
  delta?: SpendDelta | null,
  sessionCostCents?: number | null
): string {
  const lines: string[] = [
    "**Cursor Usage**",
    "_Click to open the Usage panel._",
  ];

  if (snapshot.kind === "cents" && snapshot.used != null && snapshot.limit != null) {
    const ratio = includedUsedRatio(snapshot);
    lines.push(
      `Included: \`${progressBar(ratio, 12)}\` ${centsToUsd(snapshot.used)} / ${centsToUsd(snapshot.limit)}`
    );
    if (snapshot.remaining != null && snapshot.remaining <= 0) {
      lines.push("_Included allowance used up._");
    }
  } else if (snapshot.kind === "requests" && snapshot.used != null && snapshot.limit != null) {
    lines.push(`Included requests: ${snapshot.used} / ${snapshot.limit}`);
  }

  if (snapshot.onDemandUsedCents != null) {
    const lim =
      snapshot.onDemandLimitCents != null ? ` / ${centsToUsd(snapshot.onDemandLimitCents)}` : "";
    const d =
      delta?.extraDeltaCents != null ? ` · ${formatDeltaSigned(delta.extraDeltaCents)} vs ~1h ago` : "";
    lines.push(`On-demand: **${centsToUsd(snapshot.onDemandUsedCents)}**${lim}${d}`);
  }
  if (snapshot.pastIncludedCents != null && snapshot.pastIncludedCents > 0) {
    lines.push(
      `Usage past included: **${centsToUsd(snapshot.pastIncludedCents)}** _(your seat, mostly bonus, not billed)_`
    );
  }
  if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
    lines.push(`Free bonus: ${centsToUsd(snapshot.bonusSpendCents)}`);
  }
  if (snapshot.totalSpendCents != null) {
    lines.push(`Total usage value: ${centsToUsd(snapshot.totalSpendCents)}`);
  }
  if (snapshot.teamPoolUsedCents != null && snapshot.teamPoolLimitCents != null) {
    const tr = teamUsedRatio(snapshot) ?? 0;
    const rem =
      snapshot.teamPoolRemainingCents != null
        ? ` · ${centsToUsd(snapshot.teamPoolRemainingCents)} left`
        : "";
    const d =
      delta?.teamDeltaCents != null ? ` · ${formatDeltaSigned(delta.teamDeltaCents)} vs ~1h ago` : "";
    lines.push(
      `Team pool (shared): \`${progressBar(tr, 12)}\` ${centsToUsd(snapshot.teamPoolUsedCents)} / ${centsToUsd(snapshot.teamPoolLimitCents)}${rem}${d}`
    );
  }

  const reset = cycleCountdown(snapshot.billingCycleEnd);
  if (reset) lines.push(`Cycle ${reset}`);

  if (snapshot.autoPercentUsed != null || snapshot.apiPercentUsed != null) {
    const auto =
      snapshot.autoPercentUsed != null ? `${snapshot.autoPercentUsed.toFixed(0)}% Auto` : null;
    const api =
      snapshot.apiPercentUsed != null ? `${snapshot.apiPercentUsed.toFixed(0)}% API` : null;
    lines.push([auto, api].filter(Boolean).join(" · "));
  }

  if (snapshot.displayMessage) lines.push(snapshot.displayMessage);

  const pct = remainingPercent(snapshot);
  if (pct != null) lines.push(`Included remaining: ${pct.toFixed(1)}%`);
  if (snapshot.billingCycleStart && snapshot.billingCycleEnd) {
    lines.push(
      `Cycle: ${snapshot.billingCycleStart.slice(0, 10)} → ${snapshot.billingCycleEnd.slice(0, 10)}`
    );
  }
  if (planHint) lines.push(planHint);
  if (snapshot.stale) lines.push("_Showing cached data._");
  if (sessionCostCents != null && sessionCostCents > 0) {
    lines.push(`This session: ${centsToUsd(sessionCostCents)}`);
  }
  lines.push(`Updated: ${new Date(snapshot.fetchedAt).toISOString()}`);
  return lines.join("\n\n");
}

export function formatDetailsPlain(
  snapshot: UsageSnapshot,
  planHint?: string,
  delta?: SpendDelta | null
): string {
  return formatTooltipMarkdown(snapshot, planHint, delta)
    .replace(/\*\*/g, "")
    .replace(/_/g, "")
    .replace(/`/g, "");
}

/** Plain-English “At a glance” lines for the Usage panel. */
export function buildGlanceLines(
  snapshot: UsageSnapshot,
  delta?: SpendDelta | null
): string[] {
  const lines: string[] = [];

  lines.push(
    "Billing order: included allowance → free bonus (not billed) → on-demand (billed)."
  );

  if (snapshot.kind === "cents" && snapshot.used != null && snapshot.limit != null && snapshot.limit > 0) {
    const left = snapshot.remaining ?? Math.max(0, snapshot.limit - snapshot.used);
    if (left <= 0) {
      lines.push(
        `Included: ${centsToUsd(snapshot.used)} / ${centsToUsd(snapshot.limit)}. Used up.`
      );
    } else {
      const unusedPct = ((left / snapshot.limit) * 100).toFixed(0);
      lines.push(
        `Included API pool: ${centsToUsd(snapshot.used)} of ${centsToUsd(snapshot.limit)} used (${unusedPct}% still left). Separate from model usage % below.`
      );
    }
  }

  if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
    lines.push(
      `Free bonus: ${centsToUsd(snapshot.bonusSpendCents)}. Promotional credits, not charged.`
    );
  }

  if (snapshot.onDemandUsedCents != null) {
    lines.push(
      `Your on-demand: ${centsToUsd(snapshot.onDemandUsedCents)} billed this cycle.`
    );
  }
  if (snapshot.pastIncludedCents != null && snapshot.pastIncludedCents > 0) {
    lines.push(
      `Your usage past included: ${centsToUsd(snapshot.pastIncludedCents)} (mostly bonus, not the shared team pool).`
    );
  }
  if (
    snapshot.onDemandUsedCents == null &&
    (snapshot.pastIncludedCents == null || snapshot.pastIncludedCents <= 0) &&
    snapshot.teamPoolUsedCents != null &&
    snapshot.teamPoolLimitCents != null &&
    snapshot.teamPoolLimitCents > 0
  ) {
    lines.push(
      "No personal on-demand charges this cycle. Team pool below is shared across your team."
    );
  }

  if (
    snapshot.teamPoolUsedCents != null &&
    snapshot.teamPoolLimitCents != null &&
    snapshot.teamPoolLimitCents > 0
  ) {
    const pct = (snapshot.teamPoolUsedCents / snapshot.teamPoolLimitCents) * 100;
    lines.push(
      `Team pool (shared): ${centsToUsd(snapshot.teamPoolUsedCents)} / ${centsToUsd(snapshot.teamPoolLimitCents)} (${pct.toFixed(0)}% used).`
    );
  }

  if (snapshot.autoPercentUsed != null || snapshot.apiPercentUsed != null) {
    const auto =
      snapshot.autoPercentUsed != null
        ? `Auto ${snapshot.autoPercentUsed.toFixed(0)}%`
        : null;
    const api =
      snapshot.apiPercentUsed != null
        ? `API models ${snapshot.apiPercentUsed.toFixed(0)}%`
        : null;
    const parts = [auto, api].filter(Boolean).join(" · ");
    lines.push(parts);
  }

  if (delta?.extraDeltaCents != null) {
    const amt = formatDeltaSigned(delta.extraDeltaCents);
    lines.push(`Last hour: on-demand ${amt}.`);
  }
  if (delta?.teamDeltaCents != null) {
    const amt = formatDeltaSigned(delta.teamDeltaCents);
    lines.push(`Last hour: team pool ${amt}.`);
  }

  const reset = cycleCountdown(snapshot.billingCycleEnd);
  if (reset && snapshot.billingCycleStart) {
    const start = snapshot.billingCycleStart.slice(0, 10);
    const end = snapshot.billingCycleEnd?.slice(0, 10) ?? "?";
    lines.push(`Cycle: ${start} → ${end} (${reset}).`);
  }

  return lines;
}

/** Slack/paste friendly block */
export function formatCopySnapshot(
  snapshot: UsageSnapshot,
  planHint?: string,
  delta?: SpendDelta | null
): string {
  const lines: string[] = ["Cursor Usage snapshot"];
  if (snapshot.kind === "cents" && snapshot.used != null && snapshot.limit != null) {
    lines.push(`Included: ${centsToUsd(snapshot.used)} / ${centsToUsd(snapshot.limit)}`);
  }
  if (snapshot.onDemandUsedCents != null) {
    lines.push(`On-demand: ${centsToUsd(snapshot.onDemandUsedCents)}`);
  }
  if (snapshot.pastIncludedCents != null && snapshot.pastIncludedCents > 0) {
    lines.push(`Past included: ${centsToUsd(snapshot.pastIncludedCents)}`);
  }
  if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
    lines.push(`Bonus: ${centsToUsd(snapshot.bonusSpendCents)}`);
  }
  if (snapshot.teamPoolUsedCents != null && snapshot.teamPoolLimitCents != null) {
    lines.push(
      `Team pool: ${centsToUsd(snapshot.teamPoolUsedCents)} / ${centsToUsd(snapshot.teamPoolLimitCents)}`
    );
  }
  if (delta?.extraDeltaCents != null) {
    lines.push(`Extra Δ ~1h: ${formatDeltaSigned(delta.extraDeltaCents)}`);
  }
  if (delta?.teamDeltaCents != null) {
    lines.push(`Team Δ ~1h: ${formatDeltaSigned(delta.teamDeltaCents)}`);
  }
  const reset = cycleCountdown(snapshot.billingCycleEnd);
  if (reset) lines.push(reset);
  if (snapshot.billingCycleStart && snapshot.billingCycleEnd) {
    lines.push(
      `Cycle: ${snapshot.billingCycleStart.slice(0, 10)} → ${snapshot.billingCycleEnd.slice(0, 10)}`
    );
  }
  if (planHint) lines.push(planHint);
  lines.push(`Fetched: ${new Date(snapshot.fetchedAt).toISOString()}`);
  return lines.join("\n");
}
