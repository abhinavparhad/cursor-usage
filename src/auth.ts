import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import initSqlJs from "sql.js";

/** Node Buffer / sql.js can't load multi-GiB state.vscdb; use CLI/Python then. */
const SQLJS_MAX_BYTES = 1_500_000_000;

export function defaultStateDbPath(): string {
  const home = os.homedir();
  switch (process.platform) {
    case "darwin":
      return path.join(
        home,
        "Library/Application Support/Cursor/User/globalStorage/state.vscdb"
      );
    case "win32":
      return path.join(
        process.env.APPDATA ?? path.join(home, "AppData/Roaming"),
        "Cursor/User/globalStorage/state.vscdb"
      );
    default:
      return path.join(home, ".config/Cursor/User/globalStorage/state.vscdb");
  }
}

const TOKEN_SQL =
  "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken' LIMIT 1;";

function normalizeToken(raw: string): string | null {
  const t = raw.replace(/\r/g, "").trim();
  return t.length > 0 ? t : null;
}

function readViaSqlite3Cli(dbPath: string): string | null {
  try {
    const out = execFileSync("sqlite3", [dbPath, TOKEN_SQL], {
      encoding: "utf8",
      maxBuffer: 10_000_000,
      timeout: 30_000,
    });
    return normalizeToken(out);
  } catch {
    return null;
  }
}

function readViaPython(dbPath: string): string | null {
  const script = `
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
row = con.execute(${JSON.stringify(TOKEN_SQL.replace(";", ""))}).fetchone()
print(row[0] if row and row[0] is not None else "")
`;
  try {
    const out = execFileSync("python3", ["-c", script, dbPath], {
      encoding: "utf8",
      maxBuffer: 10_000_000,
      timeout: 60_000,
    });
    return normalizeToken(out);
  } catch {
    return null;
  }
}

function sqlJsLocateFile(file: string): string {
  return path.join(path.dirname(require.resolve("sql.js")), file);
}

async function readViaSqlJs(dbPath: string): Promise<string | null> {
  const buf = fs.readFileSync(dbPath);
  const SQL = await initSqlJs({ locateFile: sqlJsLocateFile });
  const db = new SQL.Database(new Uint8Array(buf));
  try {
    const rows = db.exec(TOKEN_SQL);
    if (!rows.length || !rows[0].values.length) return null;
    const value = rows[0].values[0][0];
    if (typeof value === "string") return normalizeToken(value);
    if (value instanceof Uint8Array) {
      return normalizeToken(Buffer.from(value).toString("utf8"));
    }
    return value == null ? null : normalizeToken(String(value));
  } finally {
    db.close();
  }
}

export async function readAccessToken(dbPath: string): Promise<string | null> {
  if (!fs.existsSync(dbPath)) return null;

  const viaCli = readViaSqlite3Cli(dbPath);
  if (viaCli) return viaCli;

  const viaPy = readViaPython(dbPath);
  if (viaPy) return viaPy;

  const size = fs.statSync(dbPath).size;
  if (size > SQLJS_MAX_BYTES) {
    return null;
  }
  return readViaSqlJs(dbPath);
}
