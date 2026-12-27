// Run by `pnpm run lint`. Fails when code outside worker/store/ names a binding of cloudflare.config.ts:
// only the store layer reads or writes KV, D1, the queue, the assets or a Durable Object, so that
// what is behind a store function can change without touching its callers.
//
// The check is on the name, as a whole word, anywhere in a file: in code, in a string, in a
// comment. That is stricter than "no `env.NAME`", and it can't be got around by destructuring
// the env or passing a binding on.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = join(import.meta.dirname, "..");

// Where the Worker's code and the code it shares with the app and the scripts live.
const checkedFolders = ["worker/", "shared/", "src/"];
const storeFolder = "worker/store/";
const exempt = new Set([
  // Writes a deployment's resource IDs into the Worker config, by binding name.
  "shared/deploy-config.ts",
]);
const checkedExtensions = [".ts", ".svelte"];

// A binding in cloudflare.config.ts: matches `DASHBOARD_CACHE: bindings.kv(` and
// `SUMMARY_QUOTA: bindings.durableObject(`; rejects a variable, `ANTHROPIC_SUMMARY_MODEL:
// bindings.text(`, which any code may read.
// https://regex101.com/?regex=%5Cb%28%5BA-Z%5D%5BA-Z%5Cd_%5D*%29%3A%5Cs*bindings%5C.%28%3F%21text%5Cb%29&flags=g&testString=SUMMARY_QUOTA%3A%20bindings.durableObject%28
const bindingPattern = /\b([A-Z][A-Z\d_]*):\s*bindings\.(?!text\b)/g;

async function bindingNames(): Promise<string[]> {
  const config = await readFile(join(root, "cloudflare.config.ts"), "utf8");
  return [...new Set([...config.matchAll(bindingPattern)].map((match) => match[1] ?? ""))];
}

async function checkedFiles(): Promise<string[]> {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...checkedFolders],
    { cwd: root, maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout
    .split("\0")
    .filter(
      (name) =>
        name &&
        !name.startsWith(storeFolder) &&
        !name.endsWith(".d.ts") &&
        !exempt.has(name) &&
        checkedExtensions.some((extension) => name.endsWith(extension)),
    );
}

const names = await bindingNames();
// The config must have yielded the bindings, or the check would pass by finding nothing to look for.
for (const expected of ["ASSETS", "DASHBOARD_CACHE", "DB", "REFRESH_QUEUE", "BUILD_COORDINATOR"]) {
  if (!names.includes(expected)) {
    throw new Error(
      `cloudflare.config.ts: binding ${expected} not found; found ${names.join(", ")}`,
    );
  }
}
const namePattern = new RegExp(String.raw`\b(?:${names.join("|")})\b`, "g");

const violations: string[] = [];
for (const name of await checkedFiles()) {
  let source: string;
  try {
    source = await readFile(join(root, name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
    throw error;
  }
  source.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(namePattern)) {
      violations.push(`${name}:${index + 1}: ${match[0]}`);
    }
  });
}

if (violations.length > 0) {
  for (const violation of violations) console.error(violation);
  console.error(
    `\nOnly ${storeFolder} may name a binding (${names.join(", ")}). ` +
      "Call a function of the store layer, or add one.",
  );
  process.exitCode = 1;
} else {
  console.log(`No binding is named outside ${storeFolder} (${names.length} bindings).`);
}
