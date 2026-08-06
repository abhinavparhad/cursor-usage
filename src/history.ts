import type { UsageSnapshot } from "./types";

export type UsageSample = {
  at: number;
  extraCents: number | null;
  teamCents: number | null;
  includedUsedCents: number | null;
};

export type SpendDelta = {
  windowMs: number;
  sampleAt: number | null;
  extraDeltaCents: number | null;
  teamDeltaCents: number | null;
  includedDeltaCents: number | null;
};

const MAX_SAMPLES = 48;

export function sampleFromSnapshot(snapshot: UsageSnapshot): UsageSample {
  return {
    at: snapshot.fetchedAt,
    // Prefer billable on-demand; else seat spend past included (bonus + overage)
    extraCents: snapshot.onDemandUsedCents ?? snapshot.pastIncludedCents,
    teamCents: snapshot.teamPoolUsedCents,
    includedUsedCents: snapshot.kind === "cents" ? snapshot.used : null,
  };
}

export function pushSample(history: UsageSample[], sample: UsageSample): UsageSample[] {
  const next = [...history, sample];
  if (next.length > MAX_SAMPLES) return next.slice(next.length - MAX_SAMPLES);
  return next;
}

/** Find sample closest to (now - windowMs), at least windowMs/2 ago if possible. */
export function computeSpendDelta(
  history: UsageSample[],
  current: UsageSample,
  windowMs: number
): SpendDelta {
  const target = current.at - windowMs;
  let best: UsageSample | null = null;
  let bestDist = Infinity;
  for (const s of history) {
    if (s.at >= current.at) continue;
    const dist = Math.abs(s.at - target);
    // prefer samples at least half-window old so "last hour" means something
    if (current.at - s.at < windowMs * 0.25) continue;
    if (dist < bestDist) {
      bestDist = dist;
      best = s;
    }
  }
  if (!best) {
    return {
      windowMs,
      sampleAt: null,
      extraDeltaCents: null,
      teamDeltaCents: null,
      includedDeltaCents: null,
    };
  }
  return {
    windowMs,
    sampleAt: best.at,
    extraDeltaCents:
      current.extraCents != null && best.extraCents != null
        ? current.extraCents - best.extraCents
        : null,
    teamDeltaCents:
      current.teamCents != null && best.teamCents != null
        ? current.teamCents - best.teamCents
        : null,
    includedDeltaCents:
      current.includedUsedCents != null && best.includedUsedCents != null
        ? current.includedUsedCents - best.includedUsedCents
        : null,
  };
}

export function formatDeltaCents(delta: number | null): string | null {
  if (delta == null) return null;
  const sign = delta >= 0 ? "+" : "-";
  const abs = Math.abs(delta) / 100;
  const body = abs >= 1000 ? `$${(abs / 1000).toFixed(1)}k` : `$${abs.toFixed(2)}`;
  return `${sign}${body.replace("+", "")}`; // keep sign separate
}

/** e.g. +$12.00 */
export function formatDeltaSigned(delta: number | null): string | null {
  if (delta == null) return null;
  const abs = Math.abs(delta) / 100;
  const num = abs >= 1000 ? `${(abs / 1000).toFixed(1)}k` : abs.toFixed(2);
  return `${delta >= 0 ? "+" : "-"}$${num}`;
}
