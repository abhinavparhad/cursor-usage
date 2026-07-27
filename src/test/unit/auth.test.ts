import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readAccessToken } from "../../auth";

test("reads cursorAuth/accessToken from fixture db", async () => {
  const dbPath = path.join(__dirname, "../fixtures/state.vscdb");
  const token = await readAccessToken(dbPath);
  assert.equal(token, "fixture-access-token");
});
