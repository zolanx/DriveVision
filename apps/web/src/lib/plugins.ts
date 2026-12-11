export type PluginCardOrigin = "builtin" | "upload" | "repository";

export type PluginDialogKind = "data" | "settings" | "about";

export interface PluginCardActions {
  data: boolean;
  settings: boolean;
  about: boolean;
  toggle: boolean;
  uninstall: boolean;
}

export interface PluginReadmeLink {
  kind: "url" | "package" | "none";
  url: string | null;
  label: string;
}

export interface PluginCardView {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  iconUrl: string | null;
  origin: PluginCardOrigin;
  originLabel: string;
  labels: string[];
  categories: string[];
  enabled: boolean | null;
  statusLabel: string;
  actions: PluginCardActions;
  sourceLabel: string;
  sourceUrl: string | null;
  readme: PluginReadmeLink;
  runtime: string | null;
  installedAt: string | null;
}

export type PluginDiscoverInstallState =
  | "available"
  | "installed"
  | "update"
  | "other-source"
  | "builtin"
  | "conflict"
  | "unavailable";

export interface PluginDiscoverView {
  id: string;
  name: string;
  description: string;
  version: string;
  author: string;
  iconUrl: string | null;
  labels: string[];
  repositoryId: number;
  repositoryUrl: string;
  repositoryLabel: string;
  readmeUrl: string | null;
  installState: PluginDiscoverInstallState;
  installLabel: string;
  installable: boolean;
}

export interface PluginRepositoryView {
  id: number;
  owner: string;
  repo: string;
  url: string;
  label: string;
  pluginCount: number;
  fetchedAt: string | null;
  error: string | null;
}

export interface PluginTableColumn {
  key: string;
  label: string;
  className?: string;
}

export interface PluginDataSection {
  title: string;
  description?: string;
  columns: PluginTableColumn[];
  rows: Array<Record<string, string | number | null>>;
  emptyText: string;
}

export interface PluginDataSnapshot {
  kind: "tables";
  title: string;
  description: string;
  sections: PluginDataSection[];
  actions: PluginDataActionView[];
}

export interface PluginDataActionView {
  id: string;
  label: string;
  description?: string;
  danger?: boolean;
  confirmText?: string;
}

export interface PluginSandboxSnapshot {
  kind: "sandbox";
  title: string;
  description: string;
  document: string;
  actions: PluginDataActionView[];
}

export interface PluginConfigFieldView {
  key: string;
  label: string;
  type:
    | "text"
    | "password"
    | "url"
    | "number"
    | "boolean"
    | "select"
    | "textarea";
  required: boolean;
  secret: boolean;
  placeholder: string;
  help: string;
  value: string | number | boolean;
  configured: boolean;
  options: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
}

export interface PluginSettingsSnapshot {
  kind: "form";
  title: string;
  description: string;
  fields: PluginConfigFieldView[];
  runnable?: boolean;
  runLabel?: string | null;
}

export interface PluginCatalogData {
  builtIn: PluginCardView[];
  installed: PluginCardView[];
  discover: PluginDiscoverView[];
  repositories: PluginRepositoryView[];
  developerMode: boolean;
}
