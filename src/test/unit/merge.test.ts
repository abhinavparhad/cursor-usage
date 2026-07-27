import assert from "node:assert/strict";
import test from "node:test";
import { mergePartials } from "../../merge";

test("dashboard cents wins over empty auth", () => {
  const s = mergePartials(
    [
      { source: "auth/usage" },
      {
        source: "GetCurrentPeriodUsage",
        kind: "cents",
        used: 760,
        limit: 2000,
        remaining: 1240,
        billingCycleStart: "2026-07-01T00:00:00.000Z",
        billingCycleEnd: "2026-08-01T00:00:00.000Z",
      },
    ],
    { fetchedAt: 42 }
  );
  assert.equal(s.kind, "cents");
  assert.equal(s.remaining, 1240);
  assert.deepEqual(s.source, ["auth/usage", "GetCurrentPeriodUsage"]);
});

test("requests fallback when no cents", () => {
  const s = mergePartials(
    [{ source: "auth/usage", kind: "requests", used: 100, limit: 500, remaining: 400 }],
    { fetchedAt: 1 }
  );
  assert.equal(s.kind, "requests");
  assert.equal(s.remaining, 400);
});

test("stale previous on empty partials", () => {
  const prev = mergePartials(
    [{ source: "x", kind: "cents", used: 1, limit: 10, remaining: 9 }],
    { fetchedAt: 1 }
  );
  const s = mergePartials([], { fetchedAt: 2, previous: prev });
  assert.equal(s.stale, true);
  assert.equal(s.remaining, 9);
});
