import * as fs from "fs";
import * as https from "https";
import * as path from "path";
import type { PlanCatalog } from "./types";

const MEMBERSHIP_MAP: Record<string, string> = {
  free: "hobby",
  hobby: "hobby",
  pro: "pro",
  pro_plus: "pro_plus",
  "pro+": "pro_plus",
  ultra: "ultra",
  team: "teams_standard",
  teams: "teams_standard",
  teams_standard: "teams_standard",
  teams_premium: "teams_premium",
  business: "teams_standard",
};

export function loadBundledCatalog(extensionPath: string): PlanCatalog {
  const p = path.join(extensionPath, "media", "pricing.json");
  return JSON.parse(fs.readFileSync(p, "utf8")) as PlanCatalog;
}

export function mapMembershipToPlanKey(membershipType: string | null): string | null {
  if (!membershipType) return null;
  const k = membershipType.trim().toLowerCase().replace(/\s+/g, "_");
  return MEMBERSHIP_MAP[k] ?? null;
}

export function planHint(catalog: PlanCatalog, membershipType: string | null): string | undefined {
  const key = mapMembershipToPlanKey(membershipType);
  if (!key) return undefined;
  const row = catalog.plans[key];
  if (!row) return undefined;
  const label = row.label ?? key;
  if (row.otherModelsIncludedUsd == null) {
    return `Plan: ${label} ($${row.priceUsd}/mo seat) — included $ from Cursor API`;
  }
  return `Plan: ${label} ($${row.priceUsd}/mo, $${row.otherModelsIncludedUsd} Other Models included)`;
}

function httpsGetJson(url: URL): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          reject(new Error(`HTTP ${status}`));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("timeout"));
    });
  });
}

/** Optional remote override; fail soft to bundled */
export async function loadCatalog(
  extensionPath: string,
  pricingUrl: string
): Promise<PlanCatalog> {
  const bundled = loadBundledCatalog(extensionPath);
  if (!pricingUrl) return bundled;
  try {
    const u = new URL(pricingUrl);
    if (u.protocol !== "https:") return bundled;
    return (await httpsGetJson(u)) as PlanCatalog;
  } catch {
    return bundled;
  }
}
