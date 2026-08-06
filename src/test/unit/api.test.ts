import assert from "node:assert/strict";
import test from "node:test";
import { parseDashboardPeriod } from "../../api";
import { readFileSync } from "fs";
import path from "path";

test("fixture keeps personal individualUsed as on-demand", () => {
  const json = JSON.parse(
    readFileSync(path.join(__dirname, "../fixtures/period-usage.json"), "utf8")
  );
  const p = parseDashboardPeriod(json);
  assert.ok(p);
  assert.equal(p!.onDemandUsedCents, 500);
  assert.equal(p!.teamPoolUsedCents, 5000);
  assert.equal(p!.teamPoolLimitCents, 100000);
});

test("team pool without individualUsed does not fake personal on-demand", () => {
  const p = parseDashboardPeriod({
    billingCycleStart: "1785910331000",
    billingCycleEnd: "1788588731000",
    planUsage: {
      limit: 2000,
      includedSpend: 2000,
      bonusSpend: 10000,
      totalSpend: 12000,
      autoPercentUsed: 5,
      apiPercentUsed: 30,
    },
    spendLimitUsage: {
      totalSpend: 8616,
      pooledLimit: 2400000,
      pooledUsed: 8616,
      pooledRemaining: 2391384,
      limitType: "team",
    },
    displayMessage: "You've hit your usage limit",
  });
  assert.ok(p);
  assert.equal(p!.onDemandUsedCents, undefined);
  assert.equal(p!.teamPoolUsedCents, 8616);
  assert.equal(p!.teamPoolLimitCents, 2400000);
  assert.equal(p!.used, 2000);
  assert.equal(p!.bonusSpendCents, 10000);
});
