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
    const extra = snapshot.onDemandUsedCents ?? 0;
    const teamRatio = teamUsedRatio(snapshot);

    if (!expanded) {
      if (snapshot.remaining <= 0) {
        // Included exhausted: show real cost (the bill)
        const costLabel = extra > 0 ? `+${centsToUsdCompact(extra)} billed` : "$0 extra";
        const d =
          delta?.extraDeltaCents != null && delta.extraDeltaCents !== 0
            ? ` ${formatDeltaSigned(delta.extraDeltaCents)}/h`
            : "";
        core = `${inclBar} ${costLabel}${d}`;
      } else if (displayFormat === "fraction" && snapshot.used != null) {
        core = `${inclBar} ${centsToUsdCompact(snapshot.used)}/${centsToUsdCompact(snapshot.limit)}`;
      } else {
        core = `${inclBar} ${centsToUsdCompact(snapshot.remaining)} left`;
      }
    } else {
      const parts: string[] = [
        `${inclBar} incl ${centsToUsdCompact(snapshot.used ?? 0)}/${centsToUsdCompact(snapshot.limit)}`,
      ];
      if (extra > 0) {
        const d =
          delta?.extraDeltaCents != null && delta.extraDeltaCents !== 0
            ? ` (${formatDeltaSigned(delta.extraDeltaCents)}/h)`
            : "";
        parts.push(`+${centsToUsdCompact(extra)} billed${d}`);
      } else {
        parts.push("$0 extra");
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
    "_Click to open the full panel._",
  ];

  // On-demand line
  const realCost = snapshot.onDemandUsedCents ?? 0;
  const grossCents = snapshot.totalSpendCents ?? (snapshot.used ?? 0);
  const d = delta?.extraDeltaCents != null && delta.extraDeltaCents !== 0
    ? ` (${formatDeltaSigned(delta.extraDeltaCents)} last hour)`
    : "";

  if (grossCents > 0) {
    lines.push(`Total usage: ${centsToUsd(grossCents)}`);
  }
  lines.push(`On-demand (billed extra): **${centsToUsd(realCost)}**${d}`);

  // Context metrics
  if (snapshot.kind === "cents" && snapshot.used != null && snapshot.limit != null) {
    const ratio = includedUsedRatio(snapshot);
    const left = Math.max(0, (snapshot.remaining ?? (snapshot.limit - snapshot.used)));
    lines.push(
      `Included: \`${progressBar(ratio, 12)}\` ${centsToUsd(snapshot.used)} / ${centsToUsd(snapshot.limit)}${left <= 0 ? " (used up)" : ""}`
    );
  } else if (snapshot.kind === "requests" && snapshot.used != null && snapshot.limit != null) {
    lines.push(`Included requests: ${snapshot.used} / ${snapshot.limit}`);
  }

  if (snapshot.bonusSpendCents != null && snapshot.bonusSpendCents > 0) {
    lines.push(`Free bonus (not billed): ${centsToUsd(snapshot.bonusSpendCents)}`);
  }

  if (snapshot.teamPoolUsedCents != null && snapshot.teamPoolLimitCents != null) {
    const tr = teamUsedRatio(snapshot) ?? 0;
    const td = delta?.teamDeltaCents != null && delta.teamDeltaCents !== 0
      ? ` (${formatDeltaSigned(delta.teamDeltaCents)}/h)`
      : "";
    lines.push(
      `Team pool: \`${progressBar(tr, 12)}\` ${centsToUsd(snapshot.teamPoolUsedCents)} / ${centsToUsd(snapshot.teamPoolLimitCents)}${td}`
    );
  }

  const reset = cycleCountdown(snapshot.billingCycleEnd);
  if (reset) lines.push(`Cycle ${reset}`);

  if (sessionCostCents != null && sessionCostCents > 0) {
    lines.push(`This session: ${centsToUsd(sessionCostCents)}`);
  }
  if (planHint) lines.push(planHint);
  if (snapshot.stale) lines.push("_Showing cached data._");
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

/** Plain-English "At a glance" lines for the Usage panel. */
export function buildGlanceLines(
  snapshot: UsageSnapshot,
  delta?: SpendDelta | null
): string[] {
  const lines: string[] = [];

  lines.push(
    "Billing order: included allowance, then free bonus (not billed), then on-demand (billed)."
  );

  if (delta?.extraDeltaCents != null && delta.extraDeltaCents !== 0) {
    lines.push(`On-demand change last hour: ${formatDeltaSigned(delta.extraDeltaCents)}.`);
  }
  if (delta?.teamDeltaCents != null && delta.teamDeltaCents !== 0) {
    lines.push(`Team pool change last hour: ${formatDeltaSigned(delta.teamDeltaCents)}.`);
  }

  const reset = cycleCountdown(snapshot.billingCycleEnd);
  if (reset && snapshot.billingCycleStart) {
    const start = snapshot.billingCycleStart.slice(0, 10);
    const end = snapshot.billingCycleEnd?.slice(0, 10) ?? "?";
    lines.push(`Cycle: ${start} to ${end} (${reset}).`);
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
