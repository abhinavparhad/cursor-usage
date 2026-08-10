import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyModelSpeed,
  classSpendInOrder,
  leaderboardCsv,
  mapPool,
  parseAdminEvent,
  teamModelMix,
  userModelClassSpend,
  type AdminSpendRow,
} from "../../adminApi";

test("parseAdminEvent maps tokens + chargedCents + default→auto", () => {
  const row = parseAdminEvent({
    timestamp: 1_700_000_000_000,
    model: "default",
    kind: "USAGE_EVENT_KIND_USAGE_BASED",
    chargedCents: 250,
    conversationId: "abc",
    tokenUsage: {
      inputTokens: 10,
      outputTokens: 20,
      cacheWriteTokens: 0,
      cacheReadTokens: 5,
      totalCents: 300,
    },
  });
  assert.ok(row);
  assert.equal(row!.model, "auto");
  assert.equal(row!.typeLabel, "On-Demand");
  assert.equal(row!.tokens, 35);
  assert.equal(row!.chargedCents, 250);
  assert.equal(row!.usageCents, 300);
  assert.equal(row!.conversationId, "abc");
  assert.equal(row!.costLabel, "US$2.50");
});

test("parseAdminEvent included kind", () => {
  const row = parseAdminEvent({
    timestamp: 1,
    model: "gpt-4",
    kind: "USAGE_EVENT_KIND_INCLUDED_IN_PRO",
    tokenUsage: { totalCents: 0 },
  });
  assert.ok(row);
  assert.equal(row!.typeLabel, "Included");
  assert.equal(row!.costLabel, "-");
});

test("leaderboardCsv escapes commas", () => {
  const rows: AdminSpendRow[] = [
    {
      userId: "1",
      name: "Ada, Lovelace",
      email: "ada@example.com",
      role: "member",
      spendCents: 1234,
      includedSpendCents: 100,
      overallSpendCents: 1334,
      billingTier: null,
      autoPercentUsed: 12.5,
      apiPercentUsed: null,
      totalPercentUsed: 40,
      monthlyLimitDollars: null,
    },
  ];
  const csv = leaderboardCsv(rows);
  assert.ok(csv.includes('"Ada, Lovelace"'));
  assert.ok(csv.includes("12.34"));
  assert.ok(csv.includes("1.00"));
});

test("teamModelMix ranks by usage spend", () => {
  const mix = teamModelMix(
    [
      {
        timestamp: 1,
        model: "auto",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 50,
        usageCents: 100,
        conversationId: null,
        isHeadless: false,
      },
      {
        timestamp: 2,
        model: "auto",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 50,
        usageCents: 50,
        conversationId: null,
        isHeadless: false,
      },
      {
        timestamp: 3,
        model: "opus",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 200,
        usageCents: 0,
        conversationId: null,
        isHeadless: false,
      },
    ],
    5
  );
  assert.equal(mix[0].model, "opus");
  assert.equal(mix[0].spendCents, 200); // usageCents=0 → chargedCents
  assert.equal(mix[1].model, "auto");
  assert.equal(mix[1].spendCents, 150);
  assert.equal(mix[1].requests, 2);
});

test("classifyModelSpeed buckets fast / max / other", () => {
  assert.equal(classifyModelSpeed("claude-4.6-sonnet-fast"), "fast");
  assert.equal(classifyModelSpeed("gpt-5.6-sol-max"), "max");
  assert.equal(classifyModelSpeed("auto"), "other");
  assert.equal(classifyModelSpeed("composer-2.5"), "other");
});

test("userModelClassSpend ranks by fast+max", () => {
  const rows = userModelClassSpend(
    [
      {
        timestamp: 1,
        model: "gpt-5.6-sol-max",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 100,
        usageCents: 5000,
        conversationId: null,
        isHeadless: false,
        email: "a@example.com",
      },
      {
        timestamp: 2,
        model: "claude-fast",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 50,
        usageCents: 2000,
        conversationId: null,
        isHeadless: false,
        email: "b@example.com",
      },
      {
        timestamp: 3,
        model: "auto",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 10,
        usageCents: 9000,
        conversationId: null,
        isHeadless: false,
        email: "a@example.com",
      },
    ],
    5
  );
  assert.equal(rows[0].email, "a@example.com");
  assert.equal(rows[0].maxCents, 5000);
  assert.equal(rows[0].otherCents, 9000);
  assert.equal(rows[1].email, "b@example.com");
  assert.equal(rows[1].fastCents, 2000);
});

test("classSpendInOrder keeps leaderboard order and zeros missing", () => {
  const rows = classSpendInOrder(
    ["z@example.com", "a@example.com"],
    [
      {
        timestamp: 1,
        model: "gpt-5.6-sol-max",
        kind: "x",
        typeLabel: "On-Demand",
        tokens: 1,
        costLabel: "$1",
        chargedCents: 100,
        usageCents: 5000,
        conversationId: null,
        isHeadless: false,
        email: "a@example.com",
      },
    ]
  );
  assert.equal(rows[0].email, "z@example.com");
  assert.equal(rows[0].maxCents, 0);
  assert.equal(rows[1].email, "a@example.com");
  assert.equal(rows[1].maxCents, 5000);
});

test("mapPool respects concurrency and order", async () => {
  const started: number[] = [];
  const out = await mapPool([1, 2, 3, 4], 2, async (n, i) => {
    started.push(i);
    await new Promise((r) => setTimeout(r, 5));
    return n * 10;
  });
  assert.deepEqual(out, [10, 20, 30, 40]);
  assert.equal(started.length, 4);
});
