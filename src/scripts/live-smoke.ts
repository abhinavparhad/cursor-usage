import { defaultStateDbPath, readAccessToken } from "../auth";
import { fetchUsagePartials } from "../api";
import { mergePartials } from "../merge";
import { formatStatusText, formatTooltipMarkdown } from "../format";

async function main() {
  const db = process.env.CURSOR_STATE_DB || defaultStateDbPath();
  const token = await readAccessToken(db);
  if (!token) {
    console.error("No token at", db);
    process.exit(1);
  }
  const partials = await fetchUsagePartials("https://api2.cursor.sh", token);
  const snap = mergePartials(partials);
  console.log(formatStatusText(snap));
  console.log("---");
  console.log(formatTooltipMarkdown(snap));
  console.log(JSON.stringify(snap, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
