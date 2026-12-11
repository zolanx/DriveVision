import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(projectRoot, ".env");
const env = { ...process.env };

if (existsSync(envPath)) {
  const fileEnv = parseEnv(readFileSync(envPath, "utf8"));
  for (const [key, value] of Object.entries(fileEnv)) {
    if (!(key in env)) {
      env[key] = value;
    }
  }
}

for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
  if (!env[key]) {
    continue;
  }
  try {
    const proxyUrl = new URL(env[key]);
    if (proxyUrl.hostname === "host.docker.internal") {
      proxyUrl.hostname = "127.0.0.1";
      env[key] = proxyUrl.toString();
    }
  } catch {
    // Leave malformed proxy values untouched so the underlying request reports them.
  }
}

const child = spawn(
  process.execPath,
  [resolve(projectRoot, "node_modules/next/dist/bin/next"), ...process.argv.slice(2)],
  {
    cwd: projectRoot,
    env,
    stdio: "inherit"
  }
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
