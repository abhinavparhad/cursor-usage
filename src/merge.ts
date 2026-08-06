import type { UsageKind, UsagePartial, UsageSnapshot } from "./types";

function emptySnapshot(fetchedAt: number, stale: boolean, source: string[]): UsageSnapshot {
  return {
    kind: "unknown",
    used: null,
    limit: null,
    remaining: null,
    onDemandUsedCents: null,
    onDemandLimitCents: null,
    bonusSpendCents: null,
    pastIncludedCents: null,
    totalSpendCents: null,
    teamPoolUsedCents: null,
    teamPoolLimitCents: null,
    teamPoolRemainingCents: null,
    autoPercentUsed: null,
    apiPercentUsed: null,
    displayMessage: null,
    billingCycleStart: null,
    billingCycleEnd: null,
    membershipType: null,
    fetchedAt,
    stale,
    source,
  };
}

function firstDefined<T>(values: Array<T | null | undefined>): T | null {
  for (const v of values) {
    if (v != null) return v;
  }
  return null;
}

export function mergePartials(
  partials: UsagePartial[],
  opts?: { fetchedAt?: number; previous?: UsageSnapshot | null }
): UsageSnapshot {
  const fetchedAt = opts?.fetchedAt ?? Date.now();
  const source = partials.map((p) => p.source);

  if (partials.length === 0) {
    if (opts?.previous) {
      return { ...opts.previous, fetchedAt, stale: true };
    }
    return emptySnapshot(fetchedAt, false, []);
  }

  const cents = partials.find((p) => p.kind === "cents" && p.limit != null && p.limit > 0);
  const requests = partials.find((p) => p.kind === "requests" && p.limit != null && p.limit > 0);
  const pick = cents ?? requests;

  if (!pick) {
    if (opts?.previous) {
      return { ...opts.previous, fetchedAt, stale: true, source };
    }
    return emptySnapshot(fetchedAt, false, source);
  }

  const kind = pick.kind as UsageKind;
  let used = pick.used ?? null;
  const limit = pick.limit ?? null;
  let remaining = pick.remaining ?? null;
  if (remaining == null && used != null && limit != null) {
    remaining = Math.max(0, limit - used);
  }
  if (used == null && remaining != null && limit != null) {
    used = Math.max(0, limit - remaining);
  }

  const bonusSpendCents = firstDefined(partials.map((p) => p.bonusSpendCents));
  const totalSpendCents = firstDefined(partials.map((p) => p.totalSpendCents));
  let pastIncludedCents = firstDefined(partials.map((p) => p.pastIncludedCents));
  if (pastIncludedCents == null && totalSpendCents != null && used != null) {
    pastIncludedCents = Math.max(0, totalSpendCents - used);
  }

  return {
    kind,
    used,
    limit,
    remaining,
    onDemandUsedCents: firstDefined(partials.map((p) => p.onDemandUsedCents)),
    onDemandLimitCents: firstDefined(partials.map((p) => p.onDemandLimitCents)),
    bonusSpendCents,
    pastIncludedCents,
    totalSpendCents,
    teamPoolUsedCents: firstDefined(partials.map((p) => p.teamPoolUsedCents)),
    teamPoolLimitCents: firstDefined(partials.map((p) => p.teamPoolLimitCents)),
    teamPoolRemainingCents: firstDefined(partials.map((p) => p.teamPoolRemainingCents)),
    autoPercentUsed: firstDefined(partials.map((p) => p.autoPercentUsed)),
    apiPercentUsed: firstDefined(partials.map((p) => p.apiPercentUsed)),
    displayMessage: firstDefined(partials.map((p) => p.displayMessage)),
    billingCycleStart: firstDefined(partials.map((p) => p.billingCycleStart)),
    billingCycleEnd: firstDefined(partials.map((p) => p.billingCycleEnd)),
    membershipType: firstDefined(partials.map((p) => p.membershipType)),
    fetchedAt,
    stale: false,
    source,
  };
}
