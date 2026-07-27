import type { UsageSnapshot } from "./types";

export type AlertConfig = {
  enabled: boolean;
  /** Toast when your extra (on-demand) reaches this USD. 0 = off */
  extraUsd: number;
  /** Toast when team pool used % reaches this. 0 = off */
  teamPoolPercent: number;
  /** Toast once when included allowance hits 0 */
  includedExhausted: boolean;
};

export type AlertEvent = {
  id: string;
  message: string;
};

function cycleKey(snapshot: UsageSnapshot): string {
  return snapshot.billingCycleStart ?? "nocycle";
}

function dayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Pure: which new alerts should fire given already-fired ids.
 * Dedupe is once per calendar day (UTC) while threshold still met —
 * so you get a reminder each day, not silence for the whole billing cycle.
 */
export function evaluateAlerts(
  snapshot: UsageSnapshot,
  cfg: AlertConfig,
  alreadyFired: ReadonlySet<string>,
  now = Date.now()
): AlertEvent[] {
  if (!cfg.enabled || snapshot.kind !== "cents") return [];
  const out: AlertEvent[] = [];
  const ck = cycleKey(snapshot);
  const day = dayKey(now);

  if (cfg.includedExhausted && snapshot.remaining != null && snapshot.remaining <= 0) {
    const id = `included:${ck}:${day}`;
    if (!alreadyFired.has(id)) {
      out.push({
        id,
        message:
          "Cursor Usage: your included allowance is fully used — further usage is on-demand / team pool.",
      });
    }
  }

  if (cfg.extraUsd > 0 && snapshot.onDemandUsedCents != null) {
    const thresholdCents = Math.round(cfg.extraUsd * 100);
    if (snapshot.onDemandUsedCents >= thresholdCents) {
      const id = `extra:${thresholdCents}:${ck}:${day}`;
      if (!alreadyFired.has(id)) {
        out.push({
          id,
          message: `Cursor Usage: your on-demand (extra) spend is $${(snapshot.onDemandUsedCents / 100).toFixed(2)} (alert at ≥ $${cfg.extraUsd}).`,
        });
      }
    }
  }

  if (
    cfg.teamPoolPercent > 0 &&
    snapshot.teamPoolUsedCents != null &&
    snapshot.teamPoolLimitCents != null &&
    snapshot.teamPoolLimitCents > 0
  ) {
    const pct = (snapshot.teamPoolUsedCents / snapshot.teamPoolLimitCents) * 100;
    if (pct >= cfg.teamPoolPercent) {
      const id = `team:${cfg.teamPoolPercent}:${ck}:${day}`;
      if (!alreadyFired.has(id)) {
        out.push({
          id,
          message: `Cursor Usage: team pool is at ${pct.toFixed(0)}% ($${(snapshot.teamPoolUsedCents / 100).toFixed(0)} / $${(snapshot.teamPoolLimitCents / 100).toFixed(0)}) — alert at ≥ ${cfg.teamPoolPercent}%.`,
        });
      }
    }
  }

  return out;
}
