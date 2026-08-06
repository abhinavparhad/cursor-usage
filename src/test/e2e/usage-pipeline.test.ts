import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fetchUsagePartials } from "../../api";
import { mergePartials } from "../../merge";
import { formatStatusText } from "../../format";

const fixture = JSON.parse(
  readFileSync(path.join(__dirname, "../fixtures/period-usage.json"), "utf8")
);

test("e2e: mock GetCurrentPeriodUsage → merge → compact/expanded status", async () => {
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url?.includes("GetCurrentPeriodUsage")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(fixture));
      return;
    }
    if (req.method === "GET" && req.url === "/api/usage/summary") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }
    if (req.method === "GET" && req.url === "/auth/usage") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    const partials = await fetchUsagePartials(base, "test-token");
    const snapshot = mergePartials(partials, { fetchedAt: 1 });
    assert.equal(snapshot.kind, "cents");
    assert.equal(snapshot.remaining, 1240);
    assert.equal(snapshot.used, 760);
    assert.equal(snapshot.limit, 2000);
    assert.equal(snapshot.onDemandUsedCents, 500);
    assert.equal(snapshot.teamPoolLimitCents, 100000);
    const compact = formatStatusText(snapshot, "remaining", { expanded: false });
    assert.match(compact, /\$\(chevron-right\)/);
    assert.match(compact, /█/);
    const expanded = formatStatusText(snapshot, "remaining", { expanded: true });
    assert.match(expanded, /\$\(chevron-down\)/);
    assert.match(expanded, /incl/);
    assert.match(expanded, /on-demand/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
