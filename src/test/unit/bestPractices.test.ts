import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeBestPractices,
  isFastModel,
  isMaxModel,
  isPremiumModel,
  parsePracticeEvents,
  type PracticeEvent,
} from "../../bestPractices";

const cfg = {
  enabled: true,
  warnFast: true,
  warnMax: true,
  warnLongChat: true,
  longChatMaxRequests: 30,
  longChatMaxHours: 24,
  warnExpensiveShort: true,
  shortOutputTokens: 800,
  warnPremiumHeavy: true,
  premiumSharePercent: 40,
};

test("detects fast models", () => {
  assert.equal(isFastModel("composer-2.5-fast"), true);
  assert.equal(isFastModel("composer-2.5"), false);
  assert.equal(isPremiumModel("claude-4.6-opus-high-thinking"), true);
  assert.equal(isPremiumModel("default"), false);
});

test("detects max models", () => {
  assert.equal(isMaxModel("gpt-5.6-sol-max"), true);
  assert.equal(isMaxModel("composer-2.5"), false);
  assert.equal(isMaxModel("maximum-effort"), false);
});

test("finds fast + short premium + long chat", () => {
  const events: PracticeEvent[] = [
    {
      timestamp: 1_000,
      model: "composer-2.5-fast",
      conversationId: "c1",
      outputTokens: 100,
      onDemand: true,
    },
    {
      timestamp: 2_000,
      model: "claude-4.6-opus-high-thinking",
      conversationId: "c1",
      outputTokens: 50,
      onDemand: false,
    },
  ];
  for (let i = 0; i < 35; i++) {
    events.push({
      timestamp: 10_000 + i * 60_000,
      model: "default",
      conversationId: "long",
      outputTokens: 200,
      onDemand: false,
    });
  }
  const findings = analyzeBestPractices(events, cfg);
  assert.ok(findings.some((f) => f.rule === "fast"));
  assert.ok(findings.some((f) => f.rule === "expensiveShort"));
  assert.ok(findings.some((f) => f.rule === "longChat"));
});

test("finds max model usage", () => {
  const findings = analyzeBestPractices(
    [
      {
        timestamp: 1,
        model: "gpt-5.6-sol-max",
        conversationId: "c",
        outputTokens: 5000,
        onDemand: true,
      },
    ],
    cfg
  );
  assert.ok(findings.some((f) => f.rule === "max"));
});

test("parse practice events from API shape", () => {
  const events = parsePracticeEvents({
    usageEventsDisplay: [
      {
        timestamp: "100",
        model: "composer-2.5-fast",
        kind: "USAGE_EVENT_KIND_USAGE_BASED",
        conversationId: "x",
        tokenUsage: { outputTokens: 10 },
      },
    ],
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].onDemand, true);
});
