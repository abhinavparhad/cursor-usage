/**
 * Cost / usage best-practice detectors from public Cursor usage events.
 * Detectable: -fast models, long chats, short premium answers, premium share.
 * Not detectable: bulk paste, MCP bloat, .cursorignore.
 */

export type PracticeEvent = {
  timestamp: number;
  model: string;
  conversationId: string | null;
  outputTokens: number;
  onDemand: boolean;
};

export type PracticeConfig = {
  enabled: boolean;
  /** Rule 1: never use -fast variants */
  warnFast: boolean;
  /** Alert on -max / sol-max style models */
  warnMax: boolean;
  /** Rule 4: long chats (many turns or >24h) */
  warnLongChat: boolean;
  longChatMaxRequests: number;
  longChatMaxHours: number;
  /** Rule 5: short answers on heavy models */
  warnExpensiveShort: boolean;
  shortOutputTokens: number;
  /** Rule 2-ish: heavy premium share in window */
  warnPremiumHeavy: boolean;
  premiumSharePercent: number;
};

export type PracticeFinding = {
  rule: "fast" | "max" | "longChat" | "expensiveShort" | "premiumHeavy";
  /** Dedupe key (include day stamp externally) */
  key: string;
  title: string;
  message: string;
  count: number;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

export function isFastModel(model: string): boolean {
  return /(-fast)(\b|$)/i.test(model) || /fast$/i.test(model);
}

/** Max / sol-max style escalations (not the word "maximum"). */
export function isMaxModel(model: string): boolean {
  const m = model.toLowerCase();
  return /(^|[-_])max(\b|$)/i.test(m) || /max$/i.test(m);
}

export function speedKind(model: string): "fast" | "max" | null {
  if (isFastModel(model)) return "fast";
  if (isMaxModel(model)) return "max";
  return null;
}

/** Heavy / escalate-only models (not default / composer-2.5). */
export function isPremiumModel(model: string): boolean {
  const m = model.toLowerCase();
  if (m === "default" || m === "auto" || m.startsWith("auto-")) return false;
  if (m === "composer-2.5" || m === "composer-2") return false;
  if (isFastModel(m) || isMaxModel(m)) return true;
  return (
    m.includes("opus") ||
    m.includes("thinking") ||
    m.includes("sol") ||
    m.includes("fable") ||
    /gpt-5\.[5-9]/.test(m) ||
    /claude-4\.[5-9]/.test(m) ||
    m.includes("high-thinking") ||
    m.includes("medium-thinking")
  );
}

export function parsePracticeEvents(json: unknown): PracticeEvent[] {
  if (!isRecord(json)) return [];
  const rows = Array.isArray(json.usageEventsDisplay) ? json.usageEventsDisplay : [];
  const out: PracticeEvent[] = [];
  for (const raw of rows) {
    if (!isRecord(raw)) continue;
    const tu = isRecord(raw.tokenUsage) ? raw.tokenUsage : {};
    const kind = str(raw.kind);
    out.push({
      timestamp: num(raw.timestamp),
      model: str(raw.model) || "unknown",
      conversationId: str(raw.conversationId) || null,
      outputTokens: num(tu.outputTokens),
      onDemand: kind.includes("USAGE_BASED") || kind.includes("ON_DEMAND"),
    });
  }
  return out;
}

export function analyzeBestPractices(
  events: PracticeEvent[],
  cfg: PracticeConfig
): PracticeFinding[] {
  if (!cfg.enabled || events.length === 0) return [];
  const findings: PracticeFinding[] = [];

  if (cfg.warnFast) {
    const fast = events.filter((e) => isFastModel(e.model));
    if (fast.length > 0) {
      const models = [...new Set(fast.map((e) => e.model))].slice(0, 3).join(", ");
      findings.push({
        rule: "fast",
        key: "bp:fast",
        title: "Avoid -fast models",
        message: `${fast.length} request(s) used a -fast variant (${models}). Same quality as non-fast, ~2.4–2.7× cost. Switch off -fast in the model picker.`,
        count: fast.length,
      });
    }
  }

  if (cfg.warnMax) {
    const max = events.filter((e) => isMaxModel(e.model));
    if (max.length > 0) {
      const models = [...new Set(max.map((e) => e.model))].slice(0, 3).join(", ");
      findings.push({
        rule: "max",
        key: "bp:max",
        title: "Max model in use",
        message: `${max.length} request(s) used a -max variant (${models}). Max is for hard escalations only — default/composer first.`,
        count: max.length,
      });
    }
  }

  if (cfg.warnLongChat) {
    const byConv = new Map<string, PracticeEvent[]>();
    for (const e of events) {
      if (!e.conversationId) continue;
      const list = byConv.get(e.conversationId) ?? [];
      list.push(e);
      byConv.set(e.conversationId, list);
    }
    let longCount = 0;
    let maxTurns = 0;
    for (const list of byConv.values()) {
      const turns = list.length;
      const times = list.map((e) => e.timestamp).filter((t) => t > 0);
      const spanH =
        times.length >= 2 ? (Math.max(...times) - Math.min(...times)) / 3_600_000 : 0;
      if (turns >= cfg.longChatMaxRequests || spanH >= cfg.longChatMaxHours) {
        longCount++;
        maxTurns = Math.max(maxTurns, turns);
      }
    }
    if (longCount > 0) {
      findings.push({
        rule: "longChat",
        key: "bp:longChat",
        title: "Close chats when the task is done",
        message: `${longCount} chat(s) look long-lived (≥${cfg.longChatMaxRequests} turns or ≥${cfg.longChatMaxHours}h). Late turns cost more for less. Start a new chat per task.`,
        count: longCount,
      });
    }
  }

  if (cfg.warnExpensiveShort) {
    const bad = events.filter(
      (e) =>
        isPremiumModel(e.model) &&
        e.outputTokens > 0 &&
        e.outputTokens < cfg.shortOutputTokens
    );
    if (bad.length > 0) {
      findings.push({
        rule: "expensiveShort",
        key: "bp:expensiveShort",
        title: "Heavy model for a short answer",
        message: `${bad.length} premium/thinking request(s) returned <${cfg.shortOutputTokens} output tokens. Use Ask mode or default/composer-2.5 for lookups.`,
        count: bad.length,
      });
    }
  }

  if (cfg.warnPremiumHeavy) {
    const premium = events.filter((e) => isPremiumModel(e.model) && !isFastModel(e.model));
    // fast already covered; count premium share of all
    const share = (premium.length / events.length) * 100;
    if (share >= cfg.premiumSharePercent && premium.length >= 5) {
      findings.push({
        rule: "premiumHeavy",
        key: "bp:premiumHeavy",
        title: "Start on default, escalate only if needed",
        message: `${share.toFixed(0)}% of recent requests (${premium.length}/${events.length}) used heavy models. Prefer default; escalate only after default fails.`,
        count: premium.length,
      });
    }
  }

  return findings;
}

/** Day key for once-per-day toasts */
export function practiceDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}
