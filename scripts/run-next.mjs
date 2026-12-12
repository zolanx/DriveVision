import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRuntimeConfig } from "./config.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const command = process.argv[2];

try {
  loadRuntimeConfig({
    allowCreate: command === "dev",
    validate: command !== "build"
  });
} catch (error) {
  console.error(
    `[drivevision] ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}

const env = { ...process.env };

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
