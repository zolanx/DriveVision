import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function normalizePath(path) {
  return path.replaceAll("\\", "/");
}

function normalizeSource(source) {
  return normalizePath(source).replace(/^\.\//, "");
}

export function listWorkspaceManifests(packageJson, projectRoot) {
  const patterns = Array.isArray(packageJson.workspaces)
    ? packageJson.workspaces
    : [];
  const manifests = [];

  for (const pattern of patterns) {
    if (typeof pattern !== "string" || pattern.length === 0) {
      continue;
    }

    if (!pattern.endsWith("/*")) {
      const manifest = join(projectRoot, pattern, "package.json");
      if (existsSync(manifest)) {
        manifests.push(normalizePath(relative(projectRoot, manifest)));
      }
      continue;
    }

    const parent = join(projectRoot, pattern.slice(0, -2));
    if (!existsSync(parent)) {
      continue;
    }

    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifest = join(parent, entry.name, "package.json");
      if (existsSync(manifest)) {
        manifests.push(normalizePath(relative(projectRoot, manifest)));
      }
    }
  }

  return [...new Set(manifests)].sort();
}

export function listDepsCopySources(dockerfile) {
  const sources = [];
  let inDeps = false;

  for (const rawLine of dockerfile.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }

    const fromMatch = /^FROM\s+\S+\s+AS\s+(\S+)$/i.exec(line);
    if (fromMatch) {
      inDeps = fromMatch[1].toLowerCase() === "deps";
      continue;
    }

    if (inDeps && /^RUN\s+npm\s+(?:ci|install)\b/i.test(line)) {
      break;
    }

    if (!inDeps || !/^COPY\s+/i.test(line)) {
      continue;
    }

    const instruction = line.replace(/^COPY\s+/i, "");
    let tokens;
    if (instruction.startsWith("[")) {
      try {
        tokens = JSON.parse(instruction);
      } catch {
        continue;
      }
      if (!Array.isArray(tokens)) {
        continue;
      }
    } else {
      tokens = instruction.split(/\s+/);
    }

    tokens = tokens.filter(
      (token) => typeof token === "string" && !token.startsWith("--")
    );
    if (tokens.length < 2) {
      continue;
    }

    sources.push(...tokens.slice(0, -1).map(normalizeSource));
  }

  return sources;
}

export function findMissingWorkspaceManifests(
  packageJson,
  dockerfile,
  projectRoot
) {
  const manifests = listWorkspaceManifests(packageJson, projectRoot);
  const copiedSources = new Set(listDepsCopySources(dockerfile));
  return manifests.filter((manifest) => !copiedSources.has(manifest));
}

export function checkDockerWorkspaceManifests(projectRoot = repoRoot) {
  const packageJson = JSON.parse(
    readFileSync(join(projectRoot, "package.json"), "utf8")
  );
  const dockerfile = readFileSync(join(projectRoot, "Dockerfile"), "utf8");
  const manifests = listWorkspaceManifests(packageJson, projectRoot);
  const missing = findMissingWorkspaceManifests(
    packageJson,
    dockerfile,
    projectRoot
  );

  if (missing.length > 0) {
    console.error(
      "Dockerfile deps 阶段没有复制以下 workspace 的 package.json："
    );
    for (const manifest of missing) {
      console.error(`- ${manifest}`);
    }
    console.error(
      "在 RUN npm ci 前为每个 workspace 添加一条精确的 COPY 指令。"
    );
    return 1;
  }

  console.log(
    `Dockerfile deps 阶段已复制全部 ${manifests.length} 个 workspace package.json。`
  );
  return 0;
}

if (import.meta.main) {
  process.exitCode = checkDockerWorkspaceManifests();
}
