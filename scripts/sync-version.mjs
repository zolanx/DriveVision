import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = readFileSync(join(repoRoot, "internal", "version", "VERSION"), "utf8").trim();
const checkOnly = process.argv.includes("--check");

const targets = [
  join(repoRoot, "web", "package.json"),
  join(repoRoot, "web", "package-lock.json")
];

let stale = false;
for (const target of targets) {
  const original = readFileSync(target, "utf8");
  const data = JSON.parse(original);
  data.version = version;
  if (data.packages?.[""]) {
    data.packages[""].version = version;
  }
  const next = JSON.stringify(data, null, 2) + "\n";
  if (next === original.replace(/\r\n/g, "\n")) {
    continue;
  }
  stale = true;
  if (checkOnly) {
    console.error(`${target} is out of sync with internal/version/VERSION (${version})`);
  } else {
    writeFileSync(target, next);
    console.log(`updated ${target} -> ${version}`);
  }
}

if (checkOnly && stale) {
  process.exitCode = 1;
}
