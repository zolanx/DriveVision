import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function checkLocalCi(projectRoot = repoRoot) {
  const errors = [];
  let configuredHooksPath;

  try {
    configuredHooksPath = execFileSync(
      "git",
      ["config", "--get", "core.hooksPath"],
      {
        cwd: projectRoot,
        encoding: "utf8"
      }
    ).trim();
  } catch {
    errors.push("未配置 Git hooks；运行 `npm run hooks:install`。");
    return { errors, hooksPath: "", hookFile: "" };
  }

  if (configuredHooksPath.length === 0) {
    errors.push("core.hooksPath 为空；运行 `npm run hooks:install`。");
  }

  const resolvedHooksPath = resolve(projectRoot, configuredHooksPath);
  const expectedHooksPath = resolve(projectRoot, ".githooks");
  if (
    resolvedHooksPath.toLowerCase() !== expectedHooksPath.toLowerCase()
  ) {
    errors.push(
      `core.hooksPath 应指向 ${expectedHooksPath}，实际为 ${resolvedHooksPath}。`
    );
  }

  const hookFile = resolve(projectRoot, ".githooks", "pre-push");
  if (!existsSync(hookFile)) {
    errors.push("缺少 .githooks/pre-push。");
  } else if (!readFileSync(hookFile, "utf8").includes("npm run check")) {
    errors.push(".githooks/pre-push 未运行 npm run check。");
  }

  return { errors, hooksPath: resolvedHooksPath, hookFile };
}

if (import.meta.main) {
  const result = checkLocalCi();
  if (result.errors.length > 0) {
    console.error("本地 CI 检查失败：");
    for (const error of result.errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
  } else {
    console.log("本地 CI 已启用：.githooks/pre-push -> npm run check。");
  }
}
