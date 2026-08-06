import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGlanceLines,
  cycleCountdown,
  cycleProgressRatio,
  formatCycleDate,
  formatStatusText,
  progressBar,
  remainingPercent,
} from "../../format";
import type { UsageSnapshot } from "../../types";

function snap(over: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    kind: "cents",
    used: 760,
    limit: 2000,
    remaining: 1240,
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
    fetchedAt: 1,
    stale: false,
    source: [],
    ...over,
  };
}

test("progress bar fills", () => {
  assert.equal(progressBar(0, 10), "░░░░░░░░░░");
  assert.equal(progressBar(1, 10), "██████████");
  assert.equal(progressBar(0.5, 10), "█████░░░░░");
});

test("glance explains included pool vs on-demand", () => {
  const lines = buildGlanceLines(
    snap({
      used: 2000,
      remaining: 0,
      bonusSpendCents: 7500,
      pastIncludedCents: 7500,
      onDemandUsedCents: 5300,
      autoPercentUsed: 3,
      apiPercentUsed: 36,
      billingCycleStart: "2026-08-05T06:12:11.000Z",
      billingCycleEnd: "2026-09-05T06:12:11.000Z",
    })
  );
  const text = lines.join("\n");
  assert.match(text, /Billing order/i);
  assert.match(text, /\$20\.00 \/ \$20\.00/);
  assert.match(text, /used up/i);
  assert.match(text, /Free bonus: \$75\.00/);
  assert.match(text, /on-demand: \$53\.00/i);
  assert.match(text, /usage past included/i);
});

test("compact default has bar and chevron-right", () => {
  const t = formatStatusText(snap(), "remaining", { expanded: false });
  assert.match(t, /\$\(chevron-right\)/);
  assert.match(t, /█/);
  assert.match(t, /\$12\.40|\$12/);
});

test("expanded shows incl breakdown and chevron-down", () => {
  const t = formatStatusText(
    snap({
      used: 2000,
      remaining: 0,
      onDemandUsedCents: 12500,
      teamPoolUsedCents: 450000,
      teamPoolLimitCents: 1000000,
    }),
    "remaining",
    { expanded: true }
  );
  assert.match(t, /\$\(chevron-down\)/);
  assert.match(t, /incl/);
  assert.match(t, /on-demand/);
  assert.match(t, /team/);
});

test("exhausted compact shows bar + extra", () => {
  const t = formatStatusText(
    snap({ used: 2000, remaining: 0, onDemandUsedCents: 12500 }),
    "remaining",
    { expanded: false }
  );
  assert.match(t, /████████/);
  assert.match(t, /\+\$125/);
});

test("exhausted compact uses past-included when no personal on-demand", () => {
  const t = formatStatusText(
    snap({
      used: 2000,
      remaining: 0,
      onDemandUsedCents: null,
      pastIncludedCents: 10500,
      teamPoolUsedCents: 5372,
      teamPoolLimitCents: 2_400_000,
    }),
    "remaining",
    { expanded: false }
  );
  assert.match(t, /░/);
  assert.match(t, /~\$105/);
  assert.doesNotMatch(t, /team \$/);
});

test("exhausted compact uses team pool bar when no seat extra", () => {
  const t = formatStatusText(
    snap({
      used: 2000,
      remaining: 0,
      onDemandUsedCents: null,
      pastIncludedCents: null,
      teamPoolUsedCents: 5372,
      teamPoolLimitCents: 2_400_000,
    }),
    "remaining",
    { expanded: false }
  );
  assert.match(t, /team \$53\.72|team \$54/);
});

test("exhausted compact shows personal +extra when individualUsed present", () => {
  const t = formatStatusText(
    snap({
      used: 2000,
      remaining: 0,
      onDemandUsedCents: 12500,
      teamPoolUsedCents: 450000,
      teamPoolLimitCents: 1_000_000,
    }),
    "remaining",
    { expanded: false }
  );
  assert.match(t, /\+\$125/);
});

test("remaining percent", () => {
  assert.equal(remainingPercent(snap()), 62);
});

test("cycle progress + dates", () => {
  const now = Date.parse("2026-07-16T00:00:00.000Z");
  assert.equal(
    cycleProgressRatio("2026-07-01T00:00:00.000Z", "2026-07-31T00:00:00.000Z", now),
    0.5
  );
  assert.equal(cycleCountdown("2026-07-20T00:00:00.000Z", now), "resets in 4d");
  assert.match(formatCycleDate("2026-07-01T00:00:00.000Z") ?? "", /Jul/);
});
