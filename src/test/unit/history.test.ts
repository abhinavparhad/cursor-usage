import assert from "node:assert/strict";
import test from "node:test";
import { computeSpendDelta, formatDeltaSigned, pushSample, type UsageSample } from "../../history";
import { cycleCountdown } from "../../format";

test("delta vs ~1h ago sample", () => {
  const now = 1_000_000_000_000;
  const history: UsageSample[] = [
    { at: now - 3_600_000, extraCents: 10000, teamCents: 500000, includedUsedCents: 2000 },
  ];
  const current: UsageSample = {
    at: now,
    extraCents: 15000,
    teamCents: 520000,
    includedUsedCents: 2000,
  };
  const d = computeSpendDelta(history, current, 3_600_000);
  assert.equal(d.extraDeltaCents, 5000);
  assert.equal(d.teamDeltaCents, 20000);
  assert.equal(formatDeltaSigned(5000), "+$50.00");
});

test("pushSample caps length", () => {
  let h: UsageSample[] = [];
  for (let i = 0; i < 60; i++) {
    h = pushSample(h, { at: i, extraCents: i, teamCents: null, includedUsedCents: null });
  }
  assert.equal(h.length, 48);
});

test("cycle countdown", () => {
  const now = Date.parse("2026-07-28T00:00:00.000Z");
  assert.equal(cycleCountdown("2026-08-05T00:00:00.000Z", now), "resets in 8d");
  assert.equal(cycleCountdown("2026-07-28T10:00:00.000Z", now), "resets in 10h");
});
