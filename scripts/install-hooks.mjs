import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";

execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
  stdio: "inherit"
});

try {
  chmodSync(".githooks/pre-push", 0o755);
} catch {
  // Git for Windows runs the hook without POSIX executable bits.
}

console.log("Git hooks installed from .githooks.");
