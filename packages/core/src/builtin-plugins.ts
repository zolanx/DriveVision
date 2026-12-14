import { DOUBAN_WISH_PLUGIN_ID } from "./douban-wish";

export const BUILT_IN_PLUGIN_IDS = [
  "pan115",
  "quark",
  "uc",
  "guangya",
  "tianyi",
  "pan123",
  DOUBAN_WISH_PLUGIN_ID,
  "tmdb",
  "douban",
  "wecom_robot"
] as const;

export type BuiltInPluginId = (typeof BUILT_IN_PLUGIN_IDS)[number];

export function isBuiltInPluginId(value: string): value is BuiltInPluginId {
  return (BUILT_IN_PLUGIN_IDS as readonly string[]).includes(value);
}
