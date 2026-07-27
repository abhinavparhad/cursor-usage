import initSqlJs from "sql.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SQL = await initSqlJs();
const db = new SQL.Database();
db.run("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
db.run("INSERT INTO ItemTable VALUES (?, ?)", [
  "cursorAuth/accessToken",
  "fixture-access-token",
]);
const data = db.export();
fs.writeFileSync(path.join(__dirname, "state.vscdb"), Buffer.from(data));
console.log("wrote state.vscdb");
