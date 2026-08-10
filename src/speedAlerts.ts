import { speedKind } from "./bestPractices";

export type SpeedHit = {
  timestamp: number;
  model: string;
  kind: "fast" | "max";
  email: string | null;
};

/** Events newer than watermark that used fast/max. */
export function newSpeedHits(
  events: { timestamp: number; model: string; email?: string | null }[],
  watermarkMs: number,
  opts: { warnFast: boolean; warnMax: boolean }
): SpeedHit[] {
  const out: SpeedHit[] = [];
  for (const e of events) {
    if (!Number.isFinite(e.timestamp) || e.timestamp <= watermarkMs) continue;
    const kind = speedKind(e.model);
    if (!kind) continue;
    if (kind === "fast" && !opts.warnFast) continue;
    if (kind === "max" && !opts.warnMax) continue;
    out.push({
      timestamp: e.timestamp,
      model: e.model,
      kind,
      email: e.email?.trim() || null,
    });
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/** Advance watermark to newest event (or keep if empty). */
export function advanceWatermark(
  events: { timestamp: number }[],
  watermarkMs: number
): number {
  let max = watermarkMs;
  for (const e of events) {
    if (Number.isFinite(e.timestamp) && e.timestamp > max) max = e.timestamp;
  }
  return max;
}

/** Compact toast body: "alice@x used max (gpt-…); bob used fast (…)" */
export function formatSpeedHitsToast(hits: SpeedHit[], limit = 4): string {
  const lines: string[] = [];
  for (const h of hits.slice(0, limit)) {
    const who = h.email || "You";
    lines.push(`${who} · ${h.kind} · ${h.model}`);
  }
  if (hits.length > limit) lines.push(`…+${hits.length - limit} more`);
  return lines.join("\n");
}
