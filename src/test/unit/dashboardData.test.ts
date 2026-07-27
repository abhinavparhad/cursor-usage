import assert from "node:assert/strict";
import test from "node:test";
import {
  displayModelName,
  formatTokenCount,
  groupModels,
  modelShares,
  parseAggregated,
  parseEvents,
  rangeForPreset,
} from "../../dashboardData";

test("format tokens like dashboard", () => {
  assert.equal(formatTokenCount(465_900_000), "465.9m");
  assert.equal(formatTokenCount(193_800), "193.8k");
  assert.equal(displayModelName("default"), "auto");
});

test("parse aggregated + group tiers", () => {
  const agg = parseAggregated(
    {
      aggregations: [
        {
          modelIntent: "default",
          inputTokens: "1",
          outputTokens: "1",
          cacheReadTokens: "100",
          totalCents: 1,
          tier: 2,
        },
        {
          modelIntent: "claude-4.6-sonnet-medium-thinking",
          inputTokens: "10",
          outputTokens: "20",
          cacheReadTokens: "30",
          totalCents: 2,
          tier: 1,
        },
        {
          modelIntent: "auto-smart",
          inputTokens: "100",
          outputTokens: "0",
          cacheReadTokens: "0",
          totalCents: 3,
          tier: 1,
        },
        {
          modelIntent: "auto-smart",
          inputTokens: "50",
          outputTokens: "0",
          cacheReadTokens: "0",
          totalCents: 4,
          tier: 2,
        },
      ],
      totalCostCents: 10,
    },
    1,
    2
  );
  const g = groupModels(agg.models);
  assert.equal(g.cursor.length, 2); // default + merged auto-smart (tier 2 wins)
  assert.equal(g.other.length, 1);
  assert.ok(g.cursor.some((m) => m.model === "default"));
  const smart = agg.models.find((m) => m.model === "auto-smart");
  assert.ok(smart);
  assert.equal(smart!.totalTokens, 150);
  assert.equal(smart!.totalCents, 7);
  assert.equal(smart!.tier, 2);
  const shares = modelShares(agg.models);
  assert.equal(shares.filter((s) => s.model === "auto-smart").length, 1);
  assert.ok(Math.abs(shares.reduce((s, x) => s + x.tokenPct, 0) - 100) < 0.01);
});

test("parse events type labels", () => {
  const page = parseEvents({
    totalUsageEventsCount: 2,
    usageEventsDisplay: [
      {
        timestamp: "1000",
        model: "default",
        kind: "USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS",
        usageBasedCosts: "-",
        tokenUsage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3 },
      },
      {
        timestamp: "2000",
        model: "claude-4.6-opus-high-thinking",
        kind: "USAGE_EVENT_KIND_USAGE_BASED",
        usageBasedCosts: "$0.64",
        chargedCents: 64,
        tokenUsage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30 },
      },
    ],
  });
  assert.equal(page.events[0].typeLabel, "Included");
  assert.equal(page.events[1].typeLabel, "On-Demand");
  assert.equal(page.events[1].costLabel, "US$0.64");
});

test("7d range", () => {
  const now = Date.parse("2026-07-28T00:00:00.000Z");
  const r = rangeForPreset("7d", null, now);
  assert.equal(r.endMs, now);
  assert.equal(r.startMs, now - 7 * 86_400_000);
});
