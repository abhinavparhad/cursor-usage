export type UsageKind = "cents" | "requests" | "unknown";

export type UsageSnapshot = {
  kind: UsageKind;
  /** Included allowance used (cents or requests) */
  used: number | null;
  limit: number | null;
  remaining: number | null;
  /** Chargeable / on-demand beyond included (your seat), cents */
  onDemandUsedCents: number | null;
  onDemandLimitCents: number | null;
  /** Provider bonus free usage beyond included, cents */
  bonusSpendCents: number | null;
  /** This seat: plan totalSpend − included used (bonus + any overage), cents */
  pastIncludedCents: number | null;
  /** Total planUsage spend (included + bonus), cents */
  totalSpendCents: number | null;
  /** Team pooled spend limit (Teams), cents */
  teamPoolUsedCents: number | null;
  teamPoolLimitCents: number | null;
  teamPoolRemainingCents: number | null;
  autoPercentUsed: number | null;
  apiPercentUsed: number | null;
  displayMessage: string | null;
  billingCycleStart: string | null;
  billingCycleEnd: string | null;
  membershipType: string | null;
  fetchedAt: number;
  stale: boolean;
  source: string[];
};

/** Partial from one endpoint before merge */
export type UsagePartial = {
  source: string;
  kind?: UsageKind;
  used?: number;
  limit?: number;
  remaining?: number;
  onDemandUsedCents?: number;
  onDemandLimitCents?: number;
  bonusSpendCents?: number;
  pastIncludedCents?: number;
  totalSpendCents?: number;
  teamPoolUsedCents?: number;
  teamPoolLimitCents?: number;
  teamPoolRemainingCents?: number;
  autoPercentUsed?: number;
  apiPercentUsed?: number;
  displayMessage?: string;
  billingCycleStart?: string;
  billingCycleEnd?: string;
  membershipType?: string;
};

export type PlanRow = {
  label?: string;
  priceUsd: number;
  otherModelsIncludedUsd: number | null;
};

export type PlanCatalog = {
  updated: string;
  source: string;
  plans: Record<string, PlanRow>;
};

export type DisplayFormat = "remaining" | "fraction";
