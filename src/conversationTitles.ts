import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import initSqlJs from "sql.js";
import { shortChatLabel } from "./dashboardData";

/** Cursor stores chat titles next to state.vscdb. */
export function conversationSearchDbPath(stateDbPath: string): string {
  return path.join(path.dirname(stateDbPath), "conversation-search.db");
}

let cached: { at: number; map: Map<string, string> } | null = null;

function sqlJsLocateFile(file: string): string {
  return path.join(path.dirname(require.resolve("sql.js")), file);
}

function parseTitleRows(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split("\n")) {
    const pipe = line.indexOf("|");
    if (pipe <= 0) continue;
    const id = line.slice(0, pipe).trim();
    const title = line.slice(pipe + 1).trim();
    if (id && title) map.set(id, title);
  }
  return map;
}

function viaSqlite3(dbPath: string): Map<string, string> | null {
  try {
    const out = execFileSync(
      "sqlite3",
      ["-separator", "|", dbPath, "SELECT id, title FROM conversations WHERE IFNULL(title,'') != '';"],
      { encoding: "utf8", maxBuffer: 20_000_000, timeout: 15_000 }
    );
    return parseTitleRows(out);
  } catch {
    return null;
  }
}

function viaPython(dbPath: string): Map<string, string> | null {
  const script = `
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
for id, title in con.execute("SELECT id, title FROM conversations WHERE IFNULL(title,'') != ''"):
    print(f"{id}|{title}")
`;
  try {
    const out = execFileSync("python3", ["-c", script, dbPath], {
      encoding: "utf8",
      maxBuffer: 20_000_000,
      timeout: 30_000,
    });
    return parseTitleRows(out);
  } catch {
    return null;
  }
}

async function viaSqlJs(dbPath: string): Promise<Map<string, string>> {
  const buf = fs.readFileSync(dbPath);
  const SQL = await initSqlJs({ locateFile: sqlJsLocateFile });
  const db = new SQL.Database(new Uint8Array(buf));
  try {
    const rows = db.exec(
      "SELECT id, title FROM conversations WHERE IFNULL(title,'') != '';"
    );
    const map = new Map<string, string>();
    if (!rows.length) return map;
    for (const row of rows[0].values) {
      const id = String(row[0] ?? "");
      const title = String(row[1] ?? "").trim();
      if (id && title) map.set(id, title);
    }
    return map;
  } finally {
    db.close();
  }
}

/** Load id→title from Cursor conversation-search.db (cached ~5 min). */
export async function loadConversationTitles(
  stateDbPath: string,
  forceRefresh = false
): Promise<Map<string, string>> {
  if (!forceRefresh && cached && Date.now() - cached.at < 5 * 60_000) {
    return cached.map;
  }
  const dbPath = conversationSearchDbPath(stateDbPath);
  if (!fs.existsSync(dbPath)) {
    cached = { at: Date.now(), map: new Map() };
    return cached.map;
  }
  const map =
    viaSqlite3(dbPath) ?? viaPython(dbPath) ?? (await viaSqlJs(dbPath));
  cached = { at: Date.now(), map };
  return map;
}

/** Prefer real chat title; fall back to short id. */
export function chatDisplayLabel(
  conversationId: string,
  titles: Map<string, string>
): string {
  if (conversationId.startsWith("no-chat:")) {
    return shortChatLabel(conversationId);
  }
  const title = titles.get(conversationId)?.trim();
  if (title) return title;
  return shortChatLabel(conversationId);
}

export function truncateLabel(s: string, max = 36): string {
  const t = s.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}
