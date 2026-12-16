import "server-only";
import path from "node:path";
import { z } from "zod";
import {
  AppError,
  DEFAULT_CUSTOM_DIRECTORY_RULES,
  EPISODE_PADDING_FIELDS,
  MOVIE_NAMING_FIELDS,
  NAMING_FIELDS,
  NAMING_SEPARATORS,
  RESTRICTED_RATING_SCOPES,
  decryptSecret,
  encryptSecret,
  metadataProviderRegistry,
  normalizeLibraryRoot,
  parseCustomDirectoryRules,
  type MetadataConfigField,
  type MetadataProviderCapabilities,
  type NamingPart,
  type RestrictedRatingScope,
  type EpisodePaddingField
} from "@drivevision/core";
import { getEncryptionKey } from "./env.server";
import { query, withTransaction } from "./db.server";
import { errorDetails } from "./logger.server";
import { getPluginSecret } from "./plugin-data.server";
import {
  BUILTIN_MODELS,
  DEFAULT_MODEL_CONFIG_ID,
  isBuiltinModelId,
  type ModelConfigUpdateInput,
  type ModelConfigView
} from "./model-settings";

export interface ModelConfig extends Omit<ModelConfigView, "apiKeyConfigured"> {
  apiKey: string;
}

export type StrmPlaybackMode = "original" | "transcode";

export interface AppSettings {
  appBaseUrl: string;
  libraryRoot: string;
  strmEnabled: boolean;
  strmRoot: string;
  strmPlaybackMode: StrmPlaybackMode;
  customDirectoryRules: string;
  restrictedRatingScope: RestrictedRatingScope;
  inspectionTimes: string[];
  inspectionConcurrency: number;
  modelConfigs: ModelConfig[];
  activeModelId: string;
  panSouEnabled: boolean;
  panSouBaseUrl: string;
  jyingEnabled: boolean;
  jyingApiKey: string;
  defaultMetadataSource: string;
  searchMetadataSources: string[];
  metadataProviderIds: string[];
  metadataProviderConfigs: Record<string, Record<string, unknown>>;
  metadataProviderSecrets: Record<string, Record<string, string>>;
  subtitleLanguages: string[];
  sourcePreferences: string[];
  movieNamingParts: NamingPart[];
  namingParts: NamingPart[];
  episodePadding: 2 | 3;
  episodePaddingFields: EpisodePaddingField[];
  retryDelaysSeconds: number[];
}

export interface SettingsView {
  appBaseUrl: string;
  libraryRoot: string;
  strmEnabled: boolean;
  strmRoot: string;
  strmPlaybackMode: StrmPlaybackMode;
  customDirectoryRules: string;
  restrictedRatingScope: RestrictedRatingScope;
  inspectionTimes: string[];
  inspectionConcurrency: number;
  modelConfigs: ModelConfigView[];
  activeModelId: string;
  panSouEnabled: boolean;
  panSouBaseUrl: string;
  jyingEnabled: boolean;
  jyingApiKeyConfigured: boolean;
  defaultMetadataSource: string;
  searchMetadataSources: string[];
  metadataProviders: MetadataProviderSettingsView[];
  subtitleLanguages: string[];
  sourcePreferences: string[];
  movieNamingParts: NamingPart[];
  namingParts: NamingPart[];
  episodePadding: 2 | 3;
  episodePaddingFields: EpisodePaddingField[];
}

export interface ModelsView {
  modelConfigs: ModelConfigView[];
  activeModelId: string;
}

export interface MetadataProviderSettingsView {
  id: string;
  name: string;
  description: string;
  version: string;
  required: boolean;
  canDisable: boolean;
  capabilities: MetadataProviderCapabilities;
  fields: readonly MetadataConfigField[];
  values: Record<string, string | number>;
  secretConfigured: Record<string, boolean>;
}

export type SettingsUpdate = Partial<
  Omit<
    SettingsView,
    | "modelConfigs"
    | "jyingApiKeyConfigured"
    | "defaultMetadataSource"
    | "metadataProviders"
  >
> & {
  modelConfigs?: ModelConfigUpdateInput[];
  jyingApiKey?: string;
  defaultMetadataSource?: string;
};

const DEFAULT_NAMING_PARTS: NamingPart[] = [
  { type: "field", value: "titleZh" },
  { type: "separator", value: "." },
  { type: "field", value: "year" },
  { type: "separator", value: "." },
  { type: "field", value: "season" },
  { type: "field", value: "episodeE" }
];

const DEFAULT_MOVIE_NAMING_PARTS: NamingPart[] = [
  { type: "field", value: "titleZh" },
  { type: "separator", value: "." },
  { type: "field", value: "year" }
];

function firstMetadataSourceId(): string {
  const source = metadataProviderRegistry.list()[0]?.manifest.id;
  if (!source) {
    throw new Error("No metadata provider registered.");
  }
  return source;
}
const DEFAULT_METADATA_SOURCE = firstMetadataSourceId();

const DEFAULT_SETTINGS: AppSettings = {
  appBaseUrl: "http://localhost:3000",
  libraryRoot: "/DriveVision",
  strmEnabled: false,
  strmRoot: "",
  strmPlaybackMode: "original",
  customDirectoryRules: DEFAULT_CUSTOM_DIRECTORY_RULES,
  restrictedRatingScope: "source",
  inspectionTimes: ["03:00", "15:00"],
  inspectionConcurrency: 2,
  modelConfigs: BUILTIN_MODELS.map((model) => ({ ...model, apiKey: "" })),
  activeModelId: DEFAULT_MODEL_CONFIG_ID,
  panSouEnabled: true,
  panSouBaseUrl: "https://pansou.app",
  jyingEnabled: false,
  jyingApiKey: "",
  defaultMetadataSource: DEFAULT_METADATA_SOURCE,
  searchMetadataSources: [DEFAULT_METADATA_SOURCE],
  metadataProviderIds: metadataProviderRegistry.list().map(
    (provider) => provider.manifest.id
  ),
  metadataProviderConfigs: {},
  metadataProviderSecrets: {},
  subtitleLanguages: ["zh-CN", "zh-TW"],
  sourcePreferences: [],
  movieNamingParts: DEFAULT_MOVIE_NAMING_PARTS,
  namingParts: DEFAULT_NAMING_PARTS,
  episodePadding: 2,
  episodePaddingFields: [...EPISODE_PADDING_FIELDS],
  retryDelaysSeconds: [60, 300, 900]
};

const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

function isAbsoluteFilePath(value: string): boolean {
  return path.isAbsolute(value);
}

const httpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(isHttpUrl, "请输入有效的 http(s) 地址。")
  .transform(normalizeUrl);

export const panSouBaseUrlSchema = httpUrlSchema;

const namingPartsSchema = z
  .array(
    z.discriminatedUnion("type", [
      z.object({
        type: z.literal("field"),
        value: z.enum(NAMING_FIELDS)
      }),
      z.object({
        type: z.literal("separator"),
        value: z.enum(NAMING_SEPARATORS)
      })
    ])
  )
  .min(1)
  .max(128)
  .superRefine((parts, context) => {
    const fields = parts
      .filter((part) => part.type === "field")
      .map((part) => part.value);
    if (fields.length === 0) {
      context.addIssue({
        code: "custom",
        message: "至少添加一个元数据信息。"
      });
      return;
    }
    if (new Set(fields).size !== fields.length) {
      context.addIssue({
        code: "custom",
        message: "元数据信息不能重复添加。"
      });
    }
  });

const movieNamingPartsSchema = z
  .array(
    z.discriminatedUnion("type", [
      z.object({
        type: z.literal("field"),
        value: z.enum(MOVIE_NAMING_FIELDS)
      }),
      z.object({
        type: z.literal("separator"),
        value: z.enum(NAMING_SEPARATORS)
      })
    ])
  )
  .min(1)
  .max(128)
  .superRefine((parts, context) => {
    const fields = parts
      .filter((part) => part.type === "field")
      .map((part) => part.value);
    if (fields.length === 0) {
      context.addIssue({
        code: "custom",
        message: "至少添加一个电影命名元数据。"
      });
      return;
    }
    if (new Set(fields).size !== fields.length) {
      context.addIssue({
        code: "custom",
        message: "电影命名元数据不能重复添加。"
      });
    }
  });

const episodePaddingFieldsSchema = z
  .array(z.enum(EPISODE_PADDING_FIELDS))
  .max(EPISODE_PADDING_FIELDS.length)
  .refine(
    (fields) => new Set(fields).size === fields.length,
    "补零元数据不能重复。"
  );

const modelConfigBaseSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "模型标识不合法。"),
  name: z.string().trim().min(1, "请输入模型名称。").max(80),
  baseUrl: httpUrlSchema,
  modelId: z.string().trim().min(1, "请输入 Model ID。").max(200)
});

const modelConfigUpdateSchema = modelConfigBaseSchema.extend({
  apiKey: z
    .string()
    .max(2_000)
    .transform((value) => value.trim())
    .optional(),
  clearApiKey: z.boolean().optional()
});

const modelConfigsUpdateSchema = z
  .array(modelConfigUpdateSchema)
  .min(1)
  .max(30)
  .superRefine((models, context) => {
    const ids = new Set<string>();
    const targets = new Set<string>();
    for (const [index, model] of models.entries()) {
      if (ids.has(model.id)) {
        context.addIssue({
          code: "custom",
          message: `模型标识重复：${model.id}`,
          path: [index, "id"]
        });
      }
      ids.add(model.id);
      const target = `${model.baseUrl}\n${model.modelId}`;
      if (targets.has(target)) {
        context.addIssue({
          code: "custom",
          message: "Base URL 和 Model ID 不能重复添加。",
          path: [index, "modelId"]
        });
      }
      targets.add(target);
    }
  });

export const modelsUpdateSchema = z.object({
  modelConfigs: modelConfigsUpdateSchema
});

const modelConfigRuntimeSchema = modelConfigBaseSchema.extend({
  apiKey: z.string().max(2_000),
  builtIn: z.boolean(),
  free: z.boolean()
});

const modelConfigsRuntimeSchema = z
  .array(modelConfigRuntimeSchema)
  .min(1)
  .max(30)
  .superRefine((models, context) => {
    const ids = new Set<string>();
    const targets = new Set<string>();
    for (const [index, model] of models.entries()) {
      if (ids.has(model.id)) {
        context.addIssue({
          code: "custom",
          message: "模型标识重复。",
          path: [index, "id"]
        });
      }
      ids.add(model.id);
      const target = `${model.baseUrl}\n${model.modelId}`;
      if (targets.has(target)) {
        context.addIssue({
          code: "custom",
          message: "Base URL 和 Model ID 重复。",
          path: [index, "modelId"]
        });
      }
      targets.add(target);
    }
  });

export const modelConnectionTestSchema = z.object({
  modelConfigId: z.string().trim().max(100).optional(),
  baseUrl: httpUrlSchema,
  modelId: z.string().trim().min(1, "请输入 Model ID。").max(200),
  apiKey: z
    .string()
    .max(2_000)
    .transform((value) => value.trim())
    .optional(),
  clearApiKey: z.boolean().optional()
});

export type ModelConnectionTestInput = z.infer<
  typeof modelConnectionTestSchema
>;

const metadataDefaultSourceSchema = z.string().trim().min(1).max(64);

const metadataSearchSourcesSchema = z
  .array(metadataDefaultSourceSchema)
  .min(1, "至少选择一个搜索数据源。")
  .max(16);

const metadataProviderConfigsSchema = z.record(
  z.string(),
  z.record(z.string(), z.unknown())
);

const metadataProviderSecretsSchema = z.record(
  z.string(),
  z.record(z.string(), z.string().max(2_000))
);

const settingsBaseSchema = z.object({
  appBaseUrl: httpUrlSchema,
  libraryRoot: z.string().min(1).transform((value, context) => {
    try {
      return normalizeLibraryRoot(value);
    } catch {
      context.addIssue({ code: "custom", message: "媒体库根目录必须以 / 开头且不能包含 .." });
      return z.NEVER;
    }
  }),
  strmEnabled: z.boolean(),
  strmRoot: z.string().trim().max(1_000),
  strmPlaybackMode: z.enum(["original", "transcode"]),
  customDirectoryRules: z
    .string()
    .trim()
    .min(1, "自定义目录规则不能为空。")
    .max(50_000)
    .superRefine((value, context) => {
      try {
        parseCustomDirectoryRules(value);
      } catch (error) {
        context.addIssue({
          code: "custom",
          message: error instanceof AppError ? error.message : "自定义目录规则不合法。"
        });
      }
    }),
  restrictedRatingScope: z.enum(RESTRICTED_RATING_SCOPES),
  inspectionTimes: z.array(z.string().regex(timePattern)).min(1).max(8),
  inspectionConcurrency: z.number().int().min(1).max(10),
  panSouEnabled: z.boolean(),
  panSouBaseUrl: panSouBaseUrlSchema,
  jyingEnabled: z.boolean(),
  searchMetadataSources: metadataSearchSourcesSchema,
  subtitleLanguages: z.array(z.string().min(1)).max(20),
  sourcePreferences: z.array(z.string()).max(20),
  movieNamingParts: movieNamingPartsSchema,
  namingParts: namingPartsSchema,
  episodePadding: z.union([z.literal(2), z.literal(3)]),
  episodePaddingFields: episodePaddingFieldsSchema
});

function validateStrmSettings(
  value: { strmEnabled: boolean; strmRoot: string },
  context: z.RefinementCtx
): void {
  if (!value.strmEnabled && !value.strmRoot) {
    return;
  }
  if (!value.strmRoot) {
    context.addIssue({
      code: "custom",
      message: "开启 STRM 时必须填写 STRM 文件根目录。",
      path: ["strmRoot"]
    });
    return;
  }
  if (!isAbsoluteFilePath(value.strmRoot) || value.strmRoot.includes("\u0000")) {
    context.addIssue({
      code: "custom",
      message: "STRM 文件根目录必须是本机绝对路径。",
      path: ["strmRoot"]
    });
  }
}

export const settingsUpdateSchema = settingsBaseSchema.partial().extend({
  modelConfigs: modelConfigsUpdateSchema.optional(),
  activeModelId: z
    .string()
    .trim()
    .min(1, "请选择一个模型。")
    .max(100)
    .optional(),
  jyingApiKey: z
    .string()
    .max(2_000)
    .transform((value) => value.trim())
    .optional(),
  defaultMetadataSource: metadataDefaultSourceSchema.optional()
});

export const settingsSchema = settingsBaseSchema.extend({
  modelConfigs: modelConfigsRuntimeSchema,
  activeModelId: z.string().trim().min(1).max(100),
  jyingApiKey: z.string().max(2_000),
  defaultMetadataSource: metadataDefaultSourceSchema,
  metadataProviderConfigs: metadataProviderConfigsSchema,
  metadataProviderSecrets: metadataProviderSecretsSchema,
  retryDelaysSeconds: z.array(z.number().int().min(10).max(86_400)).min(1).max(8)
}).superRefine(validateStrmSettings);

const storedModelConfigSchema = modelConfigBaseSchema.extend({
  apiKeyEncrypted: z.string().max(20_000).optional()
});

export async function getSettings(): Promise<AppSettings> {
  const result = await query<{ key: string; value_json: unknown }>(
    "select key, value_json from app_setting"
  );
  const values = new Map(result.rows.map((row) => [row.key, row.value_json]));
  const modelSettings = resolveModelConfigs(values);
  const storedJyingApiKey = values.get("jyingApiKeyEncrypted");
  let jyingApiKey = "";
  if (typeof storedJyingApiKey === "string") {
    jyingApiKey = storedJyingApiKey
      ? decryptStoredSecret(storedJyingApiKey, "聚影 API Key")
      : "";
  }
  const metadata = await resolveMetadataSettings(values);
  const namingParts = namingPartsValue(values.get("namingParts"));
  return {
    appBaseUrl: resolveAppBaseUrl(values),
    libraryRoot: stringValue(values.get("libraryRoot"), DEFAULT_SETTINGS.libraryRoot),
    strmEnabled: booleanValue(
      values.get("strmEnabled"),
      DEFAULT_SETTINGS.strmEnabled
    ),
    strmRoot: stringValue(values.get("strmRoot"), DEFAULT_SETTINGS.strmRoot),
    strmPlaybackMode: strmPlaybackModeValue(
      values.get("strmPlaybackMode"),
      DEFAULT_SETTINGS.strmPlaybackMode
    ),
    customDirectoryRules: stringValue(
      values.get("customDirectoryRules"),
      DEFAULT_SETTINGS.customDirectoryRules
    ),
    restrictedRatingScope: restrictedRatingScopeValue(
      values.get("restrictedRatingScope")
    ),
    inspectionTimes: stringArray(values.get("inspectionTimes"), DEFAULT_SETTINGS.inspectionTimes),
    inspectionConcurrency: numberValue(
      values.get("inspectionConcurrency"),
      DEFAULT_SETTINGS.inspectionConcurrency
    ),
    modelConfigs: modelSettings.modelConfigs,
    activeModelId: modelSettings.activeModelId,
    panSouEnabled: booleanValue(
      values.get("panSouEnabled"),
      DEFAULT_SETTINGS.panSouEnabled
    ),
    panSouBaseUrl: stringValue(
      values.get("panSouBaseUrl"),
      DEFAULT_SETTINGS.panSouBaseUrl
    ),
    jyingEnabled: booleanValue(
      values.get("jyingEnabled"),
      Boolean(jyingApiKey)
    ),
    jyingApiKey,
    defaultMetadataSource: metadata.defaultMetadataSource,
    searchMetadataSources: metadata.searchMetadataSources,
    metadataProviderIds: metadata.providerIds,
    metadataProviderConfigs: metadata.configs,
    metadataProviderSecrets: metadata.secrets,
    subtitleLanguages: stringArray(
      values.get("subtitleLanguages"),
      DEFAULT_SETTINGS.subtitleLanguages
    ),
    sourcePreferences: stringArray(
      values.get("sourcePreferences"),
      DEFAULT_SETTINGS.sourcePreferences
    ),
    movieNamingParts: movieNamingPartsValue(
      values.get("movieNamingParts"),
      namingParts
    ),
    namingParts,
    episodePadding: episodePaddingValue(values.get("episodePadding")),
    episodePaddingFields: episodePaddingFieldsValue(values.get("episodePaddingFields")),
    retryDelaysSeconds: numberArray(
      values.get("retryDelaysSeconds"),
      DEFAULT_SETTINGS.retryDelaysSeconds
    )
  };
}

export function toSettingsView(settings: AppSettings): SettingsView {
  const models = toModelsView(settings);
  return {
    appBaseUrl: settings.appBaseUrl,
    libraryRoot: settings.libraryRoot,
    strmEnabled: settings.strmEnabled,
    strmRoot: settings.strmRoot,
    strmPlaybackMode: settings.strmPlaybackMode,
    customDirectoryRules: settings.customDirectoryRules,
    restrictedRatingScope: settings.restrictedRatingScope,
    inspectionTimes: settings.inspectionTimes,
    inspectionConcurrency: settings.inspectionConcurrency,
    modelConfigs: models.modelConfigs,
    activeModelId: models.activeModelId,
    panSouEnabled: settings.panSouEnabled,
    panSouBaseUrl: settings.panSouBaseUrl,
    jyingEnabled: settings.jyingEnabled,
    jyingApiKeyConfigured: Boolean(settings.jyingApiKey),
    defaultMetadataSource: settings.defaultMetadataSource,
    searchMetadataSources: settings.searchMetadataSources,
    metadataProviders: toMetadataProviderSettingsViews(settings),
    subtitleLanguages: settings.subtitleLanguages,
    sourcePreferences: settings.sourcePreferences,
    movieNamingParts: settings.movieNamingParts,
    namingParts: settings.namingParts,
    episodePadding: settings.episodePadding,
    episodePaddingFields: settings.episodePaddingFields
  };
}

export function toModelsView(settings: AppSettings): ModelsView {
  return {
    modelConfigs: settings.modelConfigs.map(({ apiKey, ...model }) => ({
      ...model,
      apiKeyConfigured: model.builtIn ? false : Boolean(apiKey)
    })),
    activeModelId: settings.activeModelId
  };
}

export function activeModelConfig(settings: AppSettings): ModelConfig | null {
  const model =
    settings.modelConfigs.find((model) => model.id === settings.activeModelId) ??
    null;
  return model ? { ...model, apiKey: model.builtIn ? "" : model.apiKey } : null;
}

export async function resolveModelConnectionTarget(
  input: ModelConnectionTestInput
): Promise<Pick<ModelConfig, "baseUrl" | "modelId" | "apiKey">> {
  const builtin = input.modelConfigId
    ? BUILTIN_MODELS.find((model) => model.id === input.modelConfigId)
    : undefined;
  if (builtin) {
    return {
      baseUrl: builtin.baseUrl,
      modelId: builtin.modelId,
      apiKey: ""
    };
  }

  const settings = await getSettings();
  const saved = input.modelConfigId
    ? settings.modelConfigs.find((model) => model.id === input.modelConfigId)
    : undefined;
  const apiKey = input.clearApiKey
    ? ""
    : input.apiKey
      ? input.apiKey
      : saved?.apiKey ?? "";
  return {
    baseUrl: input.baseUrl,
    modelId: input.modelId,
    apiKey
  };
}

export async function getSettingsView(): Promise<SettingsView> {
  return toSettingsView(await getSettings());
}

export async function saveManagedModels(
  input: ModelConfigUpdateInput[]
): Promise<ModelsView> {
  const parsed = modelsUpdateSchema.safeParse({ modelConfigs: input });
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "模型参数不合法。",
      { details: parsed.error.flatten() }
    );
  }
  const current = await getSettings();
  const modelConfigs = mergeModelConfigs(
    parsed.data.modelConfigs,
    current.modelConfigs
  );
  if (modelConfigs.length > 30) {
    throw new AppError("VALIDATION_ERROR", "模型数量不能超过 30 个。");
  }
  const activeModelId = resolveActiveModelId(
    modelConfigs,
    current.activeModelId
  );
  await persistSettingsEntries(
    modelConfigSettingEntries(modelConfigs, activeModelId)
  );
  return toModelsView({ ...current, modelConfigs, activeModelId });
}

export async function deleteManagedModel(id: string): Promise<ModelsView> {
  const current = await getSettings();
  const target = current.modelConfigs.find((model) => model.id === id);
  if (!target) {
    throw new AppError("VALIDATION_ERROR", "模型不存在。");
  }
  if (target.builtIn || target.free) {
    throw new AppError("VALIDATION_ERROR", "内置免费模型不能删除。");
  }
  const modelConfigs = current.modelConfigs.filter((model) => model.id !== id);
  const activeModelId = resolveActiveModelId(
    modelConfigs,
    current.activeModelId
  );
  await persistSettingsEntries(
    modelConfigSettingEntries(modelConfigs, activeModelId)
  );
  return toModelsView({ ...current, modelConfigs, activeModelId });
}

export async function saveSettings(input: SettingsUpdate): Promise<SettingsView> {
  const parsed = settingsUpdateSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "设置参数不合法。",
      {
        details: parsed.error.flatten()
      }
    );
  }
  const current = await getSettings();
  const modelConfigs = parsed.data.modelConfigs
    ? mergeModelConfigs(parsed.data.modelConfigs, current.modelConfigs)
    : current.modelConfigs;
  const activeModelId = resolveActiveModelId(
    modelConfigs,
    parsed.data.activeModelId ?? current.activeModelId
  );
  const metadata = mergeMetadataSettings(parsed.data, current);
  const merged = {
    ...current,
    ...parsed.data,
    modelConfigs,
    activeModelId,
    jyingApiKey:
      parsed.data.jyingApiKey === undefined
        ? current.jyingApiKey
        : parsed.data.jyingApiKey,
    defaultMetadataSource: metadata.defaultMetadataSource,
    searchMetadataSources: metadata.searchMetadataSources,
    metadataProviderIds: metadata.providerIds,
    metadataProviderConfigs: metadata.configs,
    metadataProviderSecrets: metadata.secrets,
    retryDelaysSeconds: current.retryDelaysSeconds
  };
  const settings = settingsSchema.safeParse(merged);
  if (!settings.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      settings.error.issues[0]?.message ?? "设置参数不合法。",
      {
        details: settings.error.flatten()
      }
    );
  }
  const entries: Array<[string, unknown]> = [
    ["appBaseUrl", settings.data.appBaseUrl],
    ["libraryRoot", settings.data.libraryRoot],
    ["strmEnabled", settings.data.strmEnabled],
    ["strmRoot", settings.data.strmRoot],
    ["strmPlaybackMode", settings.data.strmPlaybackMode],
    ["customDirectoryRules", settings.data.customDirectoryRules],
    ["restrictedRatingScope", settings.data.restrictedRatingScope],
    ["inspectionTimes", settings.data.inspectionTimes],
    ["inspectionConcurrency", settings.data.inspectionConcurrency],
    ["panSouEnabled", settings.data.panSouEnabled],
    ["panSouBaseUrl", settings.data.panSouBaseUrl],
    ["jyingEnabled", settings.data.jyingEnabled],
    [
      "jyingApiKeyEncrypted",
      settings.data.jyingApiKey
        ? encryptSecret(settings.data.jyingApiKey, getEncryptionKey())
        : ""
    ],
    ["defaultMetadataSource", settings.data.defaultMetadataSource],
    ["searchMetadataSources", settings.data.searchMetadataSources],
    ["subtitleLanguages", settings.data.subtitleLanguages],
    ["sourcePreferences", settings.data.sourcePreferences],
    ["movieNamingParts", settings.data.movieNamingParts],
    ["namingParts", settings.data.namingParts],
    ["episodePadding", settings.data.episodePadding],
    ["episodePaddingFields", settings.data.episodePaddingFields],
    ...modelConfigSettingEntries(
      settings.data.modelConfigs,
      settings.data.activeModelId
    )
  ];
  await persistSettingsEntries(entries);
  return toSettingsView({
    ...settings.data,
    metadataProviderIds: metadata.providerIds
  });
}

type MetadataSettingsUpdate = Pick<
  z.infer<typeof settingsUpdateSchema>,
  "defaultMetadataSource" | "searchMetadataSources"
>;

interface StoredMetadataSettings {
  defaultMetadataSource: string;
  searchMetadataSources: string[];
  providerIds: string[];
  configs: Record<string, Record<string, unknown>>;
  secrets: Record<string, Record<string, string>>;
}

function resolveStoredSearchMetadataSources(
  value: unknown,
  fallbackSource: string
): string[] {
  const sources = [
    ...new Set(
      stringArray(value, []).filter((id) => metadataProviderRegistry.get(id))
    )
  ];
  return sources.length > 0 ? sources : [fallbackSource];
}

function resolveStoredMetadataSettings(
  values: Map<string, unknown>
): StoredMetadataSettings {
  const configs = cloneProviderConfigs(
    recordOfRecords(values.get("metadataProviderConfigs"))
  );
  const secrets = parseMetadataSecrets(
    values.get("metadataProviderSecretsEncrypted")
  );
  const defaultMetadataSource = resolveDefaultMetadataSource(
    values.get("defaultMetadataSource")
  );
  return {
    defaultMetadataSource,
    searchMetadataSources: resolveStoredSearchMetadataSources(
      values.get("searchMetadataSources"),
      defaultMetadataSource
    ),
    providerIds: metadataProviderRegistry
      .list()
      .map((provider) => provider.manifest.id),
    configs,
    secrets
  };
}

async function resolveMetadataSettings(
  values: Map<string, unknown>
): Promise<StoredMetadataSettings> {
  const legacy = resolveStoredMetadataSettings(values);
  const providers = metadataProviderRegistry.list();
  if (providers.length === 0) {
    return legacy;
  }
  const pluginIds = providers.map((provider) => provider.manifest.id);
  const installations = await query<{ plugin_id: string; config: unknown }>(
    `select plugin_id, config
     from plugin_installation
     where plugin_id = any($1::text[])
       and status = 'installed'`,
    [pluginIds]
  );
  const capabilities = await query<{ capability_id: string }>(
    `select capability.capability_id
     from plugin_capability capability
     join plugin_installation installation
       on installation.plugin_id = capability.plugin_id
     where capability.type = 'metadata-provider'
       and capability.status = 'active'
       and installation.status = 'installed'
       and installation.enabled = true
     order by capability.capability_id`
  );
  const providerIds = capabilities.rows
    .map((row) => row.capability_id)
    .filter((id) => metadataProviderRegistry.get(id));
  const installed = new Map(
    installations.rows.map((row) => [row.plugin_id, row.config])
  );
  const configs = cloneProviderConfigs(legacy.configs);
  const secrets = cloneProviderSecrets(legacy.secrets);
  for (const provider of providers) {
    const pluginId = provider.manifest.id;
    if (!installed.has(pluginId)) {
      continue;
    }
    configs[pluginId] = recordValue(installed.get(pluginId));
    const nextSecrets: Record<string, string> = {};
    for (const field of provider.manifest.configFields) {
      if (!field.secret) {
        continue;
      }
      const value = await getPluginSecret(pluginId, field.key);
      if (value) {
        nextSecrets[field.key] = value;
      }
    }
    if (Object.keys(nextSecrets).length > 0) {
      secrets[pluginId] = nextSecrets;
    } else {
      delete secrets[pluginId];
    }
  }
  const resolvedProviderIds =
    providerIds.length > 0 ? providerIds : legacy.providerIds;
  const defaultMetadataSource = resolvedProviderIds.includes(
    legacy.defaultMetadataSource
  )
    ? legacy.defaultMetadataSource
    : resolvedProviderIds[0] ?? legacy.defaultMetadataSource;
  const searchMetadataSources = legacy.searchMetadataSources.filter((id) =>
    resolvedProviderIds.includes(id)
  );
  return {
    ...legacy,
    defaultMetadataSource,
    searchMetadataSources:
      searchMetadataSources.length > 0
        ? searchMetadataSources
        : [defaultMetadataSource],
    providerIds: resolvedProviderIds,
    configs,
    secrets
  };
}

function mergeMetadataSettings(
  update: MetadataSettingsUpdate,
  current: AppSettings
): StoredMetadataSettings {
  const defaultMetadataSource =
    update.defaultMetadataSource?.trim() || current.defaultMetadataSource;
  if (!current.metadataProviderIds.includes(defaultMetadataSource)) {
    throw new AppError(
      "VALIDATION_ERROR",
      `默认元数据源不存在：${defaultMetadataSource}。`
    );
  }

  const searchMetadataSources = [
    ...new Set(update.searchMetadataSources ?? current.searchMetadataSources)
  ];
  if (searchMetadataSources.length === 0) {
    throw new AppError("VALIDATION_ERROR", "至少选择一个搜索数据源。");
  }
  for (const id of searchMetadataSources) {
    if (!current.metadataProviderIds.includes(id)) {
      throw new AppError("VALIDATION_ERROR", `搜索数据源不存在：${id}。`);
    }
  }

  return {
    defaultMetadataSource,
    searchMetadataSources,
    providerIds: current.metadataProviderIds,
    configs: cloneProviderConfigs(current.metadataProviderConfigs),
    secrets: cloneProviderSecrets(current.metadataProviderSecrets)
  };
}

function toMetadataProviderSettingsViews(
  settings: AppSettings
): MetadataProviderSettingsView[] {
  return metadataProviderRegistry
    .list()
    .filter((provider) =>
      settings.metadataProviderIds.includes(provider.manifest.id)
    )
    .map((provider) => {
    const id = provider.manifest.id;
    const rawConfig = {
      ...(settings.metadataProviderConfigs[id] ?? {}),
      ...(settings.metadataProviderSecrets[id] ?? {})
    };
    const parsed = provider.manifest.configSchema.safeParse(rawConfig);
    const normalized = parsed.success
      ? (parsed.data as Record<string, unknown>)
      : rawConfig;
    const values: Record<string, string | number> = {};
    const secretConfigured: Record<string, boolean> = {};
    for (const field of provider.manifest.configFields) {
      if (field.secret) {
        secretConfigured[field.key] = Boolean(
          settings.metadataProviderSecrets[id]?.[field.key]
        );
        continue;
      }
      const value = normalized[field.key];
      values[field.key] =
        typeof value === "number" && Number.isFinite(value)
          ? value
          : typeof value === "string"
            ? value
            : "";
    }
      return {
        id,
        name: provider.manifest.name,
        description: provider.manifest.description,
        version: provider.manifest.version,
        required: provider.manifest.required,
        canDisable: provider.manifest.canDisable,
        capabilities: provider.manifest.capabilities,
        fields: provider.manifest.configFields,
        values,
        secretConfigured
      };
    });
}

function resolveDefaultMetadataSource(value: unknown): string {
  const candidate = typeof value === "string" ? value.trim() : "";
  if (candidate && metadataProviderRegistry.get(candidate)) {
    return candidate;
  }
  return DEFAULT_METADATA_SOURCE;
}

function parseMetadataSecrets(
  value: unknown
): Record<string, Record<string, string>> {
  if (typeof value !== "string" || !value.trim()) {
    return {};
  }
  const decrypted = decryptStoredSecret(value, "元数据源密钥");
  if (!decrypted) {
    return {};
  }
  try {
    return cloneProviderSecrets(
      recordOfRecords(JSON.parse(decrypted)) as Record<
        string,
        Record<string, string>
      >
    );
  } catch (error) {
    console.error("Metadata provider secrets are malformed", errorDetails(error));
    return {};
  }
}

function recordOfRecords(
  value: unknown
): Record<string, Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const output: Record<string, Record<string, unknown>> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      output[key] = { ...(entry as Record<string, unknown>) };
    }
  }
  return output;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function cloneProviderConfigs(
  value: Record<string, Record<string, unknown>>
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(value).map(([key, config]) => [key, { ...config }])
  );
}

function cloneProviderSecrets(
  value: Record<string, Record<string, unknown>>
): Record<string, Record<string, string>> {
  const output: Record<string, Record<string, string>> = {};
  for (const [id, secretValues] of Object.entries(value)) {
    const secrets: Record<string, string> = {};
    for (const [key, secret] of Object.entries(secretValues)) {
      if (typeof secret === "string" && secret) {
        secrets[key] = secret;
      }
    }
    if (Object.keys(secrets).length > 0) {
      output[id] = secrets;
    }
  }
  return output;
}

export async function getAppBaseUrl(): Promise<string> {
  const result = await query<{ key: string; value_json: unknown }>(
    `select key, value_json
     from app_setting
     where key = 'appBaseUrl'`
  );
  return resolveAppBaseUrl(
    new Map(result.rows.map((row) => [row.key, row.value_json]))
  );
}

function resolveActiveModelId(
  modelConfigs: ModelConfig[],
  requestedId: string
): string {
  return modelConfigs.some((model) => model.id === requestedId)
    ? requestedId
    : modelConfigs.some((model) => model.id === DEFAULT_MODEL_CONFIG_ID)
      ? DEFAULT_MODEL_CONFIG_ID
      : modelConfigs[0]!.id;
}

function modelConfigSettingEntries(
  modelConfigs: ModelConfig[],
  activeModelId: string
): Array<[string, unknown]> {
  return [
    [
      "modelConfigs",
      modelConfigs.map(({ apiKey, ...model }) => ({
        ...model,
        apiKeyEncrypted: !model.builtIn && apiKey
          ? encryptSecret(apiKey, getEncryptionKey())
          : ""
      }))
    ],
    ["activeModelId", activeModelId]
  ];
}

async function persistSettingsEntries(
  entries: Array<[string, unknown]>
): Promise<void> {
  await withTransaction(async (client) => {
    for (const [key, value] of entries) {
      await client.query(
        `insert into app_setting (key, value_json) values ($1, $2::jsonb)
         on conflict (key) do update set value_json = excluded.value_json`,
        [key, JSON.stringify(value)]
      );
    }
  });
}

function resolveModelConfigs(values: Map<string, unknown>): {
  modelConfigs: ModelConfig[];
  activeModelId: string;
} {
  const storedModels = parseStoredModelConfigs(values.get("modelConfigs"));
  const modelConfigs: ModelConfig[] = BUILTIN_MODELS.map((model) => ({
    ...model,
    apiKey: ""
  }));

  if (storedModels) {
    const ids = new Set(modelConfigs.map((model) => model.id));
    const targets = new Set(
      modelConfigs.map((model) => modelTarget(model))
    );
    for (const model of storedModels) {
      if (isBuiltinModelId(model.id) || ids.has(model.id)) {
        continue;
      }
      const target = modelTarget(model);
      if (targets.has(target)) {
        continue;
      }
      ids.add(model.id);
      targets.add(target);
      modelConfigs.push({
        ...model,
        builtIn: false,
        free: false
      });
    }
  }

  const storedActiveId = stringValue(values.get("activeModelId"), "").trim();
  const fallbackActiveId = DEFAULT_MODEL_CONFIG_ID;
  const activeModelId = modelConfigs.some((model) => model.id === storedActiveId)
    ? storedActiveId
    : modelConfigs.some((model) => model.id === fallbackActiveId)
      ? fallbackActiveId
      : modelConfigs[0]!.id;
  return { modelConfigs, activeModelId };
}

function parseStoredModelConfigs(
  value: unknown
): Array<Omit<ModelConfig, "builtIn" | "free">> | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const models: Array<Omit<ModelConfig, "builtIn" | "free">> = [];
  for (const entry of value) {
    const parsed = storedModelConfigSchema.safeParse(entry);
    if (!parsed.success) {
      continue;
    }
    const { apiKeyEncrypted, ...model } = parsed.data;
    models.push({
      ...model,
      apiKey: !isBuiltinModelId(model.id) && apiKeyEncrypted
        ? decryptStoredSecret(apiKeyEncrypted, `模型 ${model.name} 的 API Key`)
        : ""
    });
  }
  return models;
}

function mergeModelConfigs(
  input: ModelConfigUpdateInput[],
  current: ModelConfig[]
): ModelConfig[] {
  const currentById = new Map(current.map((model) => [model.id, model]));
  const builtinById = new Map<string, (typeof BUILTIN_MODELS)[number]>(
    BUILTIN_MODELS.map((model) => [model.id, model])
  );
  const builtinTargets = new Set(
    BUILTIN_MODELS.map((model) => modelTarget(model))
  );
  const result: ModelConfig[] = [];
  const ids = new Set<string>();
  const targets = new Set<string>();

  for (const entry of input) {
    if (ids.has(entry.id)) {
      throw new AppError("VALIDATION_ERROR", `模型标识重复：${entry.id}`);
    }
    ids.add(entry.id);
    const builtin = builtinById.get(entry.id);
    const existing = currentById.get(entry.id);
    const model: ModelConfig = builtin
      ? { ...builtin, apiKey: "" }
      : {
          id: entry.id,
          name: entry.name,
          baseUrl: entry.baseUrl,
          modelId: entry.modelId,
          apiKey: entry.clearApiKey
            ? ""
            : entry.apiKey !== undefined
              ? entry.apiKey
              : existing?.apiKey ?? "",
          builtIn: false,
          free: false
        };
    const target = modelTarget(model);
    if (targets.has(target)) {
      throw new AppError(
        "VALIDATION_ERROR",
        "Base URL 和 Model ID 不能重复添加。"
      );
    }
    if (!builtin && builtinTargets.has(target)) {
      throw new AppError(
        "VALIDATION_ERROR",
        "该模型已在内置 Kilo 免费模型列表中。"
      );
    }
    targets.add(target);
    result.push(model);
  }

  for (const builtin of BUILTIN_MODELS) {
    if (ids.has(builtin.id)) {
      continue;
    }
    result.push({
      ...builtin,
      apiKey: ""
    });
  }
  return result;
}

function modelTarget(model: Pick<ModelConfig, "baseUrl" | "modelId">): string {
  return `${model.baseUrl}\n${model.modelId}`;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function strmPlaybackModeValue(
  value: unknown,
  fallback: StrmPlaybackMode
): StrmPlaybackMode {
  return value === "original" || value === "transcode" ? value : fallback;
}

function restrictedRatingScopeValue(value: unknown): RestrictedRatingScope {
  return value === "source" || value === "all"
    ? value
    : DEFAULT_SETTINGS.restrictedRatingScope;
}

function resolveAppBaseUrl(values: Map<string, unknown>): string {
  const value = values.get("appBaseUrl");
  return typeof value === "string" && isHttpUrl(value)
    ? normalizeUrl(value)
    : DEFAULT_SETTINGS.appBaseUrl;
}

function stringArray(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : fallback;
}

function namingPartsValue(value: unknown): NamingPart[] {
  const parsed = namingPartsSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_NAMING_PARTS;
}

function movieNamingPartsValue(
  value: unknown,
  seriesParts: readonly NamingPart[]
): NamingPart[] {
  if (value === undefined || value === null) {
    return deriveMovieNamingParts(seriesParts);
  }
  const parsed = movieNamingPartsSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_MOVIE_NAMING_PARTS;
}

function deriveMovieNamingParts(parts: readonly NamingPart[]): NamingPart[] {
  const movieFields = new Set<string>(MOVIE_NAMING_FIELDS);
  const result: NamingPart[] = [];
  for (const part of parts) {
    if (part.type === "field" && !movieFields.has(part.value)) {
      continue;
    }
    if (part.type === "separator" && result.at(-1)?.type === "separator") {
      continue;
    }
    result.push(part);
  }
  while (result[0]?.type === "separator") {
    result.shift();
  }
  while (result[result.length - 1]?.type === "separator") {
    result.pop();
  }
  return result.some((part) => part.type === "field")
    ? result
    : DEFAULT_MOVIE_NAMING_PARTS;
}

function episodePaddingValue(value: unknown): 2 | 3 {
  return value === 3 ? 3 : 2;
}

function episodePaddingFieldsValue(value: unknown): EpisodePaddingField[] {
  if (!Array.isArray(value)) {
    return [...EPISODE_PADDING_FIELDS];
  }
  const allowed = new Set<string>(EPISODE_PADDING_FIELDS);
  return [
    ...new Set(
      value.filter(
        (item): item is EpisodePaddingField =>
          typeof item === "string" && allowed.has(item)
      )
    )
  ];
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numberArray(value: unknown, fallback: number[]): number[] {
  return Array.isArray(value) && value.every((item) => typeof item === "number") ? value : fallback;
}

function decryptStoredSecret(value: string, label: string): string {
  try {
    return decryptSecret(value, getEncryptionKey());
  } catch (error) {
    console.error(`${label} could not be decrypted`, errorDetails(error));
    return "";
  }
}
