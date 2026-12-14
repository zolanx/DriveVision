export const KILO_GATEWAY_BASE_URL = "https://api.kilo.ai/api/gateway";

export interface ModelConfigView {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiKeyConfigured: boolean;
  builtIn: boolean;
  free: boolean;
}

export interface ModelConfigUpdateInput {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

type ModelCatalogEntry = Omit<ModelConfigView, "apiKeyConfigured">;

export const BUILTIN_MODELS = [
  {
    id: "kilo-nvidia-nemotron-3-5-lightning-free",
    name: "NVIDIA Nemotron 3.5 Lightning",
    baseUrl: KILO_GATEWAY_BASE_URL,
    modelId: "nvidia/nemotron-3.5-lightning:free",
    builtIn: true,
    free: true
  },
  {
    id: "kilo-auto-free",
    name: "Kilo Auto Free",
    baseUrl: KILO_GATEWAY_BASE_URL,
    modelId: "kilo-auto/free",
    builtIn: true,
    free: true
  },
  {
    id: "kilo-nvidia-nemotron-3-ultra-free",
    name: "NVIDIA Nemotron 3 Ultra",
    baseUrl: KILO_GATEWAY_BASE_URL,
    modelId: "nvidia/nemotron-3-ultra-550b-a55b:free",
    builtIn: true,
    free: true
  },
  {
    id: "kilo-openrouter-free",
    name: "OpenRouter Free",
    baseUrl: KILO_GATEWAY_BASE_URL,
    modelId: "openrouter/free",
    builtIn: true,
    free: true
  }
] as const satisfies readonly ModelCatalogEntry[];

export const DEFAULT_MODEL_CONFIG_ID =
  "kilo-nvidia-nemotron-3-5-lightning-free";

export const BUILTIN_MODEL_IDS = new Set<string>(
  BUILTIN_MODELS.map((model) => model.id)
);

export function isBuiltinModelId(id: string): boolean {
  return BUILTIN_MODEL_IDS.has(id);
}
