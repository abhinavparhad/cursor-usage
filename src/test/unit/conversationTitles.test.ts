import assert from "node:assert/strict";
import test from "node:test";
import { chatDisplayLabel, truncateLabel } from "../../conversationTitles";

test("chatDisplayLabel prefers title over id", () => {
  const titles = new Map([["0c96ad5a-5558-4db8-b671-847eea46b649", "Custom insight feature overview"]]);
  assert.equal(
    chatDisplayLabel("0c96ad5a-5558-4db8-b671-847eea46b649", titles),
    "Custom insight feature overview"
  );
});

test("chatDisplayLabel falls back to short id", () => {
  assert.equal(
    chatDisplayLabel("0c96ad5a-5558-4db8-b671-847eea46b649", new Map()),
    "0c96ad5a…b649"
  );
});

test("truncateLabel ellipsizes", () => {
  assert.equal(truncateLabel("short", 20), "short");
  assert.equal(truncateLabel("abcdefghijklmnopqrstuvwxyz", 10).endsWith("…"), true);
});
