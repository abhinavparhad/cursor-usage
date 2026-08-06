import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAlerts } from "../../alerts";
import type { UsageSnapshot } from "../../types";

function snap(over: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    kind: "cents",
    used: 2000,
    limit: 2000,
    remaining: 0,
    onDemandUsedCents: 6000,
    onDemandLimitCents: null,
    bonusSpendCents: null,
    pastIncludedCents: null,
    totalSpendCents: null,
    teamPoolUsedCents: 850000,
    teamPoolLimitCents: 1000000,
    teamPoolRemainingCents: 150000,
    autoPercentUsed: null,
    apiPercentUsed: null,
    displayMessage: null,
    billingCycleStart: "2026-07-01T00:00:00.000Z",
    billingCycleEnd: "2026-08-01T00:00:00.000Z",
    membershipType: null,
    fetchedAt: 1,
    stale: false,
    source: [],
    ...over,
  };
}

const noon = Date.parse("2026-07-15T12:00:00.000Z");

test("fires included + extra + team once", () => {
  const events = evaluateAlerts(
    snap(),
    { enabled: true, extraUsd: 50, teamPoolPercent: 80, includedExhausted: true },
    new Set(),
    noon
  );
  assert.equal(events.length, 3);
  assert.ok(events.every((e) => e.id.includes("2026-07-15")));
});

test("skips already fired today", () => {
  const s = snap();
  const fired = new Set([
    "included:2026-07-01T00:00:00.000Z:2026-07-15",
    "extra:5000:2026-07-01T00:00:00.000Z:2026-07-15",
    "team:80:2026-07-01T00:00:00.000Z:2026-07-15",
  ]);
  const events = evaluateAlerts(
    s,
    { enabled: true, extraUsd: 50, teamPoolPercent: 80, includedExhausted: true },
    fired,
    noon
  );
  assert.equal(events.length, 0);
});

test("re-fires next calendar day", () => {
  const fired = new Set([
    "included:2026-07-01T00:00:00.000Z:2026-07-15",
    "extra:5000:2026-07-01T00:00:00.000Z:2026-07-15",
    "team:80:2026-07-01T00:00:00.000Z:2026-07-15",
  ]);
  const nextDay = Date.parse("2026-07-16T12:00:00.000Z");
  const events = evaluateAlerts(
    snap(),
    { enabled: true, extraUsd: 50, teamPoolPercent: 80, includedExhausted: true },
    fired,
    nextDay
  );
  assert.equal(events.length, 3);
});

test("0 thresholds disable", () => {
  const events = evaluateAlerts(
    snap(),
    { enabled: true, extraUsd: 0, teamPoolPercent: 0, includedExhausted: false },
    new Set(),
    noon
  );
  assert.equal(events.length, 0);
});
