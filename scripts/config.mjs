import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configDir = resolve(projectRoot, "config");
const localConfigPath = resolve(configDir, "local.json");

const logSchema = z.object({
  path: z.string().trim().default("./logs"),
  maxFileSizeMb: z.number().int().positive().default(5),
  backupCount: z.number().int().positive().default(10)
});

const pluginsSchema = z.object({
  builtinDir: z.string().trim().default(""),
  thirdPartyDir: z.string().trim().default("")
});

const proxySchema = z.object({
  http: z.string().trim().default(""),
  https: z.string().trim().default(""),
  noProxy: z.string().trim().default(""),
  nodeUseEnvProxy: z.boolean().default(false)
});

const configSchema = z.object({
  databaseUrl: z.string().trim().min(1, "databaseUrl 不能为空"),
  adminUsername: z.string().trim().min(1, "adminUsername 不能为空"),
  adminPassword: z.string().min(1, "adminPassword 不能为空"),
  credentialEncryptionKey: z
    .string()
    .trim()
    .min(1, "credentialEncryptionKey 不能为空"),
  sessionCookieSecure: z.boolean().default(false),
  timeZone: z.string().trim().default("Asia/Shanghai"),
  log: logSchema.default({
    path: "./logs",
    maxFileSizeMb: 5,
    backupCount: 10
  }),
  plugins: pluginsSchema.default({
    builtinDir: "",
    thirdPartyDir: ""
  }),
  proxy: proxySchema.default({
    http: "",
    https: "",
    noProxy: "",
    nodeUseEnvProxy: false
  })
});

function createDefaultConfig() {
  return {
    databaseUrl: "postgresql://drivevision:drivevision@localhost:5432/drivevision",
    adminUsername: "admin",
    adminPassword: randomBytes(18).toString("base64url"),
    credentialEncryptionKey: randomBytes(32).toString("hex"),
    sessionCookieSecure: false,
    timeZone: "Asia/Shanghai",
    log: {
      path: "./logs",
      maxFileSizeMb: 5,
      backupCount: 10
    },
    plugins: {
      builtinDir: "",
      thirdPartyDir: ""
    },
    proxy: {
      http: "",
      https: "",
      noProxy: "",
      nodeUseEnvProxy: false
    }
  };
}

function readLocalConfig() {
  if (!existsSync(localConfigPath)) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(localConfigPath, "utf8"));
  } catch (error) {
    throw new Error(
      `配置文件 ${localConfigPath} 不是合法 JSON：${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  const result = configSchema.safeParse(parsed);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("；");
    throw new Error(
      `配置文件 ${localConfigPath} 校验失败：${details}。如果是复制 config/example.json，请删除该文件后运行 npm run config:init 自动生成管理员密码和加密密钥。`
    );
  }
  return result.data;
}

function writeLocalConfig(config) {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(localConfigPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  });
}

function setEnv(name, value) {
  if (value === undefined || value === null || value === "") {
    return;
  }
  if (process.env[name]?.trim()) {
    return;
  }
  process.env[name] = String(value);
}

function applyConfig(config) {
  setEnv("DATABASE_URL", config.databaseUrl);
  setEnv("ADMIN_USERNAME", config.adminUsername);
  setEnv("ADMIN_PASSWORD", config.adminPassword);
  setEnv("CREDENTIAL_ENCRYPTION_KEY", config.credentialEncryptionKey);
  setEnv("SESSION_COOKIE_SECURE", String(config.sessionCookieSecure));
  setEnv("TZ", config.timeZone);
  setEnv("LOG_PATH", config.log.path);
  setEnv("LOG_MAX_FILE_SIZE_MB", config.log.maxFileSizeMb);
  setEnv("LOG_BACKUP_COUNT", config.log.backupCount);
  setEnv("BUILTIN_PLUGINS_DIR", config.plugins.builtinDir);
  setEnv("PLUGINS_DIR", config.plugins.thirdPartyDir);
  setEnv("HTTP_PROXY", config.proxy.http);
  setEnv("http_proxy", config.proxy.http);
  setEnv("HTTPS_PROXY", config.proxy.https);
  setEnv("https_proxy", config.proxy.https);
  setEnv("NO_PROXY", config.proxy.noProxy);
  setEnv("no_proxy", config.proxy.noProxy);
  if (config.proxy.nodeUseEnvProxy) {
    setEnv("NODE_USE_ENV_PROXY", "1");
  }
}

function requireEnv(name) {
  if (process.env[name]?.trim()) {
    return;
  }
  throw new Error(
    `缺少配置项 ${name}。请在 ${localConfigPath} 中填写，或设置同名环境变量。`
  );
}

export function loadRuntimeConfig({ allowCreate = false, validate = true } = {}) {
  let config = readLocalConfig();

  if (!config) {
    if (!allowCreate) {
      if (validate) {
        const required = [
          "DATABASE_URL",
          "ADMIN_USERNAME",
          "ADMIN_PASSWORD",
          "CREDENTIAL_ENCRYPTION_KEY"
        ];
        const missing = required.filter((name) => !process.env[name]?.trim());
        if (missing.length > 0) {
          throw new Error(
            `缺少配置文件 ${localConfigPath}，且环境变量未提供：${missing.join(
              "、"
            )}。运行 npm run config:init 或 npm run dev 自动生成。`
          );
        }
      }
      return null;
    }

    config = createDefaultConfig();
    writeLocalConfig(config);
    console.log("");
    console.log("[drivevision] 已生成 config/local.json");
    console.log(`[drivevision] 管理员账号: ${config.adminUsername}`);
    console.log(`[drivevision] 管理员密码: ${config.adminPassword}`);
    console.log("[drivevision] 该密码只打印这一次，同时也保存在 config/local.json。");
    console.log("");
  }

  applyConfig(config);

  if (validate) {
    requireEnv("DATABASE_URL");
    requireEnv("ADMIN_USERNAME");
    requireEnv("ADMIN_PASSWORD");
    requireEnv("CREDENTIAL_ENCRYPTION_KEY");
  }

  return config;
}

if (import.meta.main) {
  try {
    const config = loadRuntimeConfig({
      allowCreate: process.argv.includes("--init"),
      validate: true
    });
    if (config) {
      console.log(`[drivevision] 配置文件: ${localConfigPath}`);
    }
  } catch (error) {
    console.error(
      `[drivevision] ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}
