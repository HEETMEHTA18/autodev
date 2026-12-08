import { parseArgs } from "node:util";
import { runAutofix } from "./autofix.mjs";

try {
  const [command, ...args] = process.argv.slice(2);
  const { values } = parseArgs({
    args,
    options: Object.fromEntries(["report", "site", "project", "layout", "approve"].map((name) => [name, { type: "string" }])),
  });
  const result = await runAutofix(command, values);
  console.log(`${result.state} ${result.path}\nPlan SHA-256 ${result.digest}`);
  if (command === "plan") process.stdout.write("\n" + result.content);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
