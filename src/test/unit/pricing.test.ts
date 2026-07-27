import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { loadBundledCatalog, mapMembershipToPlanKey, planHint } from "../../pricing";

test("maps teams membership", () => {
  assert.equal(mapMembershipToPlanKey("team"), "teams_standard");
  assert.equal(mapMembershipToPlanKey("pro_plus"), "pro_plus");
});

test("loads bundled catalog and teams hint", () => {
  const extensionPath = path.join(__dirname, "../../..");
  const catalog = loadBundledCatalog(extensionPath);
  assert.equal(catalog.plans.pro.priceUsd, 20);
  assert.equal(catalog.plans.teams_standard.otherModelsIncludedUsd, null);
  const hint = planHint(catalog, "team");
  assert.ok(hint?.includes("Teams Standard"));
});
