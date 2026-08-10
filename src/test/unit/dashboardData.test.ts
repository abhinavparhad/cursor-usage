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
  buildDailySpendSeries,
  buildChatSpendSeries,
  buildChatDailyStackedSeries,
  buildModelDailySeries,
  buildChatModelPairDailySeries,
  splitChatModelPairKey,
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

test("daily spend series buckets by UTC day", () => {
  const start = Date.parse("2026-08-01T00:00:00.000Z");
  const end = Date.parse("2026-08-03T12:00:00.000Z");
  const series = buildDailySpendSeries(
    [
      {
        timestamp: Date.parse("2026-08-01T10:00:00.000Z"),
        model: "a",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 10,
        costLabel: "-",
        chargedCents: null,
        usageCents: 100,
        conversationId: "chat-aaa",
        isHeadless: false,
      },
      {
        timestamp: Date.parse("2026-08-01T18:00:00.000Z"),
        model: "b",
        kind: "USAGE_BASED",
        typeLabel: "On-Demand",
        tokens: 20,
        costLabel: "US$0.50",
        chargedCents: 50,
        usageCents: 200,
        conversationId: "chat-bbb",
        isHeadless: false,
      },
      {
        timestamp: Date.parse("2026-08-03T01:00:00.000Z"),
        model: "c",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 5,
        costLabel: "-",
        chargedCents: null,
        usageCents: 50,
        conversationId: "chat-aaa",
        isHeadless: true,
      },
    ],
    start,
    end
  );
  assert.equal(series.length, 3); // Aug 1, 2, 3
  assert.equal(series[0].spendCents, 300);
  assert.equal(series[0].requests, 2);
  assert.equal(series[0].costPerReqCents, 150);
  assert.equal(series[0].topChatId, "chat-bbb");
  assert.equal(series[0].topChatCents, 200);
  assert.equal(series[1].spendCents, 0);
  assert.equal(series[2].spendCents, 50);
});

test("chat spend series ranks by cost", () => {
  const start = Date.parse("2026-08-01T00:00:00.000Z");
  const end = Date.parse("2026-08-02T00:00:00.000Z");
  const chats = buildChatSpendSeries(
    [
      {
        timestamp: start + 1000,
        model: "opus",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 500,
        conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        isHeadless: false,
      },
      {
        timestamp: start + 2000,
        model: "sonnet",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 100,
        conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        isHeadless: false,
      },
      {
        timestamp: start + 3000,
        model: "auto",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 50,
        conversationId: "other-chat",
        isHeadless: false,
      },
    ],
    start,
    end,
    5
  );
  assert.equal(chats[0].conversationId.startsWith("aaaaaaaa"), true);
  assert.equal(chats[0].spendCents, 600);
  assert.equal(chats[0].requests, 2);
  assert.equal(chats[1].spendCents, 50);
});

test("chat daily stacked series uses day X axis", () => {
  const start = Date.parse("2026-08-01T00:00:00.000Z");
  const end = Date.parse("2026-08-02T12:00:00.000Z");
  const stacked = buildChatDailyStackedSeries(
    [
      {
        timestamp: Date.parse("2026-08-01T10:00:00.000Z"),
        model: "a",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 300,
        conversationId: "chat-a",
        isHeadless: false,
      },
      {
        timestamp: Date.parse("2026-08-01T12:00:00.000Z"),
        model: "b",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 100,
        conversationId: "chat-b",
        isHeadless: false,
      },
      {
        timestamp: Date.parse("2026-08-02T09:00:00.000Z"),
        model: "a",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 50,
        conversationId: "chat-a",
        isHeadless: false,
      },
    ],
    start,
    end,
    6
  );
  assert.equal(stacked.days.length, 2);
  assert.equal(stacked.days[0].totalCents, 400);
  assert.equal(stacked.days[0].segments[0].conversationId, "chat-a");
  assert.equal(stacked.chatIds[0], "chat-a");
  assert.equal(stacked.days[1].totalCents, 50);
});

test("model daily series groups by model name", () => {
  const start = Date.parse("2026-08-01T00:00:00.000Z");
  const end = Date.parse("2026-08-01T23:00:00.000Z");
  const series = buildModelDailySeries(
    [
      {
        timestamp: start + 1000,
        model: "claude-4.6-opus-high-thinking",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 400,
        conversationId: "c1",
        isHeadless: false,
      },
      {
        timestamp: start + 2000,
        model: "composer-2.5",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 50,
        conversationId: "c2",
        isHeadless: false,
      },
    ],
    start,
    end,
    6
  );
  assert.equal(series.chatIds[0].includes("opus") || series.chatIds[0].includes("claude"), true);
  assert.equal(series.days[0].totalCents, 450);
});

test("chat×model pair key splits and aggregates", () => {
  const start = Date.parse("2026-08-01T00:00:00.000Z");
  const end = Date.parse("2026-08-01T23:00:00.000Z");
  const series = buildChatModelPairDailySeries(
    [
      {
        timestamp: start + 1000,
        model: "default",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 200,
        conversationId: "chat-a",
        isHeadless: false,
      },
      {
        timestamp: start + 2000,
        model: "default",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 50,
        conversationId: "chat-a",
        isHeadless: false,
      },
      {
        timestamp: start + 3000,
        model: "claude-4.6-opus-high-thinking",
        kind: "INCLUDED",
        typeLabel: "Included",
        tokens: 1,
        costLabel: "-",
        chargedCents: null,
        usageCents: 80,
        conversationId: "chat-a",
        isHeadless: false,
      },
    ],
    start,
    end,
    6
  );
  assert.equal(series.chatIds[0], "chat-a\tauto");
  assert.equal(series.days[0].segments.find((s) => s.conversationId === "chat-a\tauto")?.spendCents, 250);
  const parts = splitChatModelPairKey("chat-a\tauto");
  assert.equal(parts?.chatId, "chat-a");
  assert.equal(parts?.model, "auto");
});
