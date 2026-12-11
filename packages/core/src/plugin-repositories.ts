import { z } from "zod";
import { AppError } from "./errors";
import { PLUGIN_ID_PATTERN } from "./plugins";

const STABLE_PLUGIN_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const REPOSITORY_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

const pluginRepositoryEntrySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(500),
    version: z
      .string()
      .trim()
      .max(64)
      .regex(
        STABLE_PLUGIN_VERSION_PATTERN,
        "仓库插件版本必须是稳定语义化版本。"
      ),
    author: z.string().trim().min(1).max(120),
    icon: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine(
        (value) =>
          !value.startsWith("/") &&
          !value.includes("\\") &&
          !value.includes("\u0000") &&
          /\.(?:svg|png|webp|jpe?g)$/i.test(value) &&
          value
            .split("/")
            .every((segment) => segment && segment !== "." && segment !== ".."),
        "仓库图标必须是安全的相对图片路径。"
      ),
    apiVersion: z.string().trim().min(1).max(20),
    release: z.boolean(),
    labels: z
      .union([
        z.string().max(500),
        z.array(z.string().trim().min(1).max(40)).max(16)
      ])
      .optional(),
    readme: z.string().trim().min(1).max(500).optional(),
    releaseTag: z.string().trim().min(1).max(200).optional(),
    asset: z.string().trim().min(1).max(200).optional(),
    sha256: z
      .string()
      .trim()
      .regex(SHA256_PATTERN, "SHA-256 必须是 64 位十六进制字符串。")
      .transform((value) => value.toLowerCase())
      .optional()
  })
  .strict();

const pluginRepositoryIndexSchema = z
  .object({
    schemaVersion: z.literal(1),
    plugins: z.record(
      z.string().trim().regex(PLUGIN_ID_PATTERN, "插件 ID 不合法。"),
      pluginRepositoryEntrySchema
    )
  })
  .strict();

export type PluginRepositoryEntry = z.infer<
  typeof pluginRepositoryEntrySchema
>;

export interface PluginRepositoryIndex {
  schemaVersion: 1;
  plugins: Record<string, PluginRepositoryEntry>;
}

export interface GitHubPluginRepositoryRef {
  owner: string;
  repo: string;
  url: string;
}

export function parsePluginRepositoryIndex(
  value: unknown,
  sourceLabel = "plugins.json"
): PluginRepositoryIndex {
  const parsed = pluginRepositoryIndexSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      `${sourceLabel} 不合法：${
        parsed.error.issues[0]?.message ?? "请检查索引格式。"
      }`,
      { details: parsed.error.flatten() }
    );
  }
  return parsed.data;
}

export function parseGitHubRepositoryUrl(value: string): GitHubPluginRepositoryRef {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "请输入有效的 GitHub 仓库地址。"
    );
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (
    url.protocol !== "https:" ||
    url.hostname.toLowerCase() !== "github.com" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    segments.length !== 2 ||
    !segments.every((segment) => REPOSITORY_SEGMENT_PATTERN.test(segment))
  ) {
    throw new AppError(
      "PLUGIN_REPOSITORY_INVALID",
      "只支持公开 GitHub 仓库地址，例如 https://github.com/owner/repo。"
    );
  }
  const owner = segments[0]!;
  const repo = segments[1]!.replace(/\.git$/i, "");
  return {
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`
  };
}

export function repositoryIndexUrl(
  repository: Pick<GitHubPluginRepositoryRef, "owner" | "repo">
): string {
  return `https://raw.githubusercontent.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/HEAD/plugins.json`;
}

export function repositoryRawUrl(
  repository: Pick<GitHubPluginRepositoryRef, "owner" | "repo">,
  relativePath: string
): string {
  const encodedPath = relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://raw.githubusercontent.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/HEAD/${encodedPath}`;
}

export function repositoryBlobUrl(
  repository: Pick<GitHubPluginRepositoryRef, "owner" | "repo">,
  relativePath: string
): string {
  const encodedPath = relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://github.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/blob/HEAD/${encodedPath}`;
}

export function pluginRepositoryLabels(
  entry: PluginRepositoryEntry
): string[] {
  if (Array.isArray(entry.labels)) {
    return entry.labels;
  }
  if (typeof entry.labels === "string") {
    return entry.labels
      .split(/[,，]/)
      .map((label) => label.trim())
      .filter(Boolean);
  }
  return [];
}
