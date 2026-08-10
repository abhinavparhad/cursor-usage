import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceWatermark,
  formatSpeedHitsToast,
  newSpeedHits,
} from "../../speedAlerts";

test("newSpeedHits only returns events after watermark", () => {
  const hits = newSpeedHits(
    [
      { timestamp: 100, model: "composer-2.5-fast", email: "a@x.com" },
      { timestamp: 200, model: "gpt-5.6-sol-max", email: "b@x.com" },
      { timestamp: 50, model: "composer-2.5-fast", email: "old@x.com" },
      { timestamp: 250, model: "auto", email: "c@x.com" },
    ],
    100,
    { warnFast: true, warnMax: true }
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].email, "b@x.com");
  assert.equal(hits[0].kind, "max");
});

test("advanceWatermark takes max timestamp", () => {
  assert.equal(advanceWatermark([{ timestamp: 10 }, { timestamp: 30 }], 5), 30);
  assert.equal(advanceWatermark([], 9), 9);
});

test("formatSpeedHitsToast lists who", () => {
  const s = formatSpeedHitsToast([
    { timestamp: 1, model: "x-max", kind: "max", email: "a@example.com" },
  ]);
  assert.match(s, /a@example.com/);
  assert.match(s, /max/);
});
