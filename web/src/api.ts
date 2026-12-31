import type { OfflineCapabilities, OfflineDetail, OfflineParsedItem, OfflineSettings, OfflineSubmitInput } from "./lib/offline";

export interface Session {
  authenticated: boolean;
  username?: string;
  displayName?: string;
  avatarUrl?: string | null;
  csrf?: string;
  desktop?: boolean;
}

export interface Profile {
  username: string;
  nickname: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface Health {
  ok: boolean;
  database: string;
  dialect: string;
  version: string;
  buildChannel?: string;
  buildChannelLabel?: string;
  desktop?: boolean;
  time: string;
}

export interface DesktopInfo {
  dataDir: string;
  port: number;
  appBaseUrl: string;
  checklistDismissed: boolean;
}

export interface DesktopNotificationPrefs {
  enabled: boolean;
  warning: boolean;
  error: boolean;
  taskComplete: boolean;
}

export interface DesktopForegroundNotification {
  seq: number;
  id: number;
  eventCode: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  linkPath?: string;
  createdAt: string;
}

export interface DesktopBackupResult {
  ok: boolean;
  path: string;
  size: number;
  createdAt: string;
}

export interface DesktopDiagnosticsResult {
  ok: boolean;
  path: string;
  size: number;
  createdAt: string;
}

export interface DesktopUpdateResult {
  currentVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  releaseName?: string;
  releaseUrl?: string;
  checkedAt: string;
}

export interface DesktopPortResult {
  ok: boolean;
  port: number;
  appBaseUrl: string;
  strm: {
    generated?: number;
    failed?: number;
    unsupported?: number;
    skipped?: number;
  };
}

export interface NamingPart {
  type: string;
  value: string;
}

export interface ModelConfig {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  apiKeyConfigured: boolean;
  clearApiKey?: boolean;
  builtIn: boolean;
  free: boolean;
}

export interface MetadataConfigField {
  key: string;
  label: string;
  type: string;
  secret: boolean;
  required: boolean;
  defaultValue?: unknown;
  help?: string;
}

export interface MetadataProvider {
  id: string;
  name: string;
  description: string;
  version: string;
  required: boolean;
  canDisable: boolean;
  capabilities: Record<string, boolean>;
  fields: MetadataConfigField[];
  values: Record<string, unknown>;
  secretConfigured: Record<string, boolean>;
}

export interface Settings {
  appBaseUrl: string;
  offlineDownload: OfflineSettings;
  libraryRoot: string;
  strmEnabled: boolean;
  strmRoot: string;
  strmPlaybackMode: string;
  timeZone: string;
  customDirectoryRules: string;
  restrictedRatingScope: string;
  inspectionTimes: string[];
  inspectionConcurrency: number;
  modelConfigs: ModelConfig[];
  activeModelId: string;
  defaultMetadataSource: string;
  searchMetadataSources: string[];
  metadataProviders: MetadataProvider[];
  subtitleLanguages: string[];
  sourcePreferences: string[];
  folderNamingParts: NamingPart[];
  movieNamingParts: NamingPart[];
  namingParts: NamingPart[];
  episodePadding: number;
  episodePaddingFields: string[];
  retryDelaysSeconds: number[];
  proxyUrl: string;
  proxyUsername: string;
  proxyPasswordSet: boolean;
  clearProxyPassword?: boolean;
  githubProxyMode: "global" | "direct" | "custom";
  githubProxyUrl: string;
  githubProxyUsername: string;
  githubProxyPasswordSet: boolean;
  clearGithubProxyPassword?: boolean;
  proxyNoProxy: string;
}

export interface MetadataSummary {
  source: string;
  externalId: string;
  mediaType: "movie" | "tv";
  title: string;
  originalTitle: string;
  year: number | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  genreIds: number[];
  popularity: number;
  voteAverage: number;
}

export interface MetadataSeason {
  seasonNumber: number;
  title: string;
  overview: string;
  airDate: string | null;
  episodeCount: number;
  posterPath: string | null;
}

export interface MetadataEpisode {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  overview: string;
  airDate: string | null;
  runtime: number | null;
  stillPath: string | null;
}

export interface MetadataDetail extends MetadataSummary {
  genres: Array<{ id: number; name: string }>;
  status: string;
  releaseDate: string | null;
  runtime: number | null;
  numberOfSeasons: number;
  seasons: MetadataSeason[];
  originalLanguage: string | null;
  countries: string[];
  certifications: Array<{ country: string; rating: string; source: string }>;
  restricted: boolean;
  ratingCount: number;
  nextEpisodeToAir: EpisodeAir | null;
  lastEpisodeToAir: EpisodeAir | null;
  credits?: {
    directors: CreditPerson[];
    writers: CreditPerson[];
    cast: CreditPerson[];
  };
}

export interface EpisodeAir {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate: string | null;
}

export interface CreditPerson {
  id: string | null;
  name: string;
  role: string | null;
  avatarPath: string | null;
}

export interface DiscoverGroup {
  key: string;
  title: string;
  items: MetadataSummary[];
}

export type ExploreFilters = Record<string, string[]>;

export interface ExplorePage {
  items: MetadataSummary[];
  page: number;
  totalPages: number;
  totalResults: number;
}

export interface ExploreOption {
  value: string;
  label: string;
}

export interface ExploreFilter {
  key: string;
  label: string;
  type: "single" | "multi" | "range" | "number";
  options?: ExploreOption[];
  required?: boolean;
  allLabel?: string;
  min?: number;
  max?: number;
  step?: number;
  prefix?: string;
}

export interface ExploreOptions {
  filters: ExploreFilter[];
  defaults: Record<string, string[]>;
}

export interface ExploreSource {
  id: string;
  label: string;
}

export interface ExploreSources {
  sources: ExploreSource[];
  defaultSource: string;
}

export interface SubscriptionSeason {
  seasonNumber: number;
  subscriptionStatus: string | null;
  completionMode: string | null;
  targetAccountId: number | null;
  targetAccountName: string | null;
  subscriberSource: string | null;
  subscriberName: string | null;
  totalEpisodes: number;
  airedEpisodes: number;
  coveredEpisodes: number;
  coveredAiredEpisodes: number;
  ignoredEpisodes: number;
  ignoredAiredEpisodes: number;
}

export interface CatalogEntry {
  mediaItemId: number | null;
  metadataSource: string;
  externalId: string;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterPath: string | null;
  backdropPath: string | null;
  overview: string;
  directoryPath: string;
  directoryName: string;
  status: string;
  metadataStatus: string;
  releaseDate: string | null;
  seasons: SubscriptionSeason[];
  accountDistribution: Array<{ accountId: number; accountName: string; episodes: number }>;
  subscriptionStatus: string | null;
  inLibrary: boolean;
}

export interface EpisodeState {
  metadataSource: string;
  externalId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate: string | null;
  runtime: number | null;
  state: "covered" | "missing" | "unaired" | "ignored" | "downloading";
  accountName: string | null;
}

export interface MediaIdentityRef {
  metadataSource: string;
  mediaType: "movie" | "tv";
  externalId: string;
}

export interface SeasonMapping {
  sourceSeasonNumber: number;
  canonicalSeasonNumbers: number[];
}

export interface MediaLinkConflict {
  id: number;
  kind: string;
  detail: Record<string, unknown>;
}

export interface MediaLinkStatus {
  isCanonical: boolean;
  linkStatus: "linked" | "unlinked" | "conflict";
  canonicalIdentity: MediaIdentityRef | null;
  seasonMappings: SeasonMapping[];
  conflicts: MediaLinkConflict[];
}

export interface CrossSourceSubscription {
  id: number;
  metadataSource: string;
  externalId: string;
  mediaType: "movie" | "tv";
  seasonNumber: number;
  sourceSeasonNumbers: number[];
  title: string;
  year: number | null;
  status: "active" | "completed";
  completionMode: string;
  targetCloudAccountId: number | null;
  subscriberSource: string;
  subscriberName: string | null;
}

export interface MediaStatus {
  identity: MediaIdentityRef;
  canonicalIdentity: MediaIdentityRef | null;
  linkStatus: "linked" | "unlinked" | "conflict";
  isCanonical: boolean;
  seasonMappings: SeasonMapping[];
  subscribed: boolean;
  subscribedSeasons: number[];
  fullyIngested: boolean;
  inLibrary: boolean;
  openConflictCount: number;
  subscriptions: CrossSourceSubscription[];
  conflicts: MediaLinkConflict[];
}

export interface SubscriptionSeasonOption {
  seasonNumber: number;
  title: string;
  episodeCount: number;
  airDate: string | null;
  subscribed: boolean;
}

export interface SubscriptionOptions {
  title: string;
  year: number | null;
  posterUrl: string | null;
  seasons: SubscriptionSeasonOption[];
  warning: string | null;
  subscribed?: boolean;
}

export interface RematchCandidate {
  metadataSource: string;
  externalId: string;
  mediaType: "movie" | "tv";
  title: string;
  originalTitle: string;
  year: number | null;
  posterPath: string | null;
  overview: string;
}

export interface RematchOptions {
  current: {
    metadataSource: string;
    externalId: string;
    mediaType: "movie" | "tv";
    title: string;
    year: number | null;
  };
  linkStatus: "linked" | "unlinked" | "conflict";
  canonicalExternalId: string | null;
  seasonMappings: SeasonMapping[];
  sourceSeasons: Array<{
    seasonNumber: number;
    title: string;
    episodeCount: number;
    airDate: string | null;
  }>;
  candidates: RematchCandidate[];
  results?: RematchCandidate[];
  defaultMetadataSource: string;
}

export interface MediaTaskView {
  id: number;
  status: string;
  stats: Record<string, unknown>;
  summary: string;
  selectedSteps: string[];
  errorMessage: string | null;
  createdAt: string;
}

export interface CloudClient {
  id: string;
  name: string;
  description: string;
  available: boolean;
  enabled: boolean;
  accountCount: number;
  connectedAccountCount: number;
  expiredAccountCount: number;
  loginMethods: string[];
  credentialTypes: string[];
  capabilities: Record<string, boolean>;
  accent: string;
  mark: string;
  shareHosts: string[];
  qrClients: Array<{ id: string; label: string }>;
  credentialHints: Record<string, { label?: string; placeholder?: string; help?: string }>;
}

export interface CloudAccount {
  offlineDownload?: OfflineCapabilities;
  id: number;
  cloudClientId: string;
  cloudClientName: string;
  cloudClientMark: string;
  cloudClientAccent: string;
  clientEnabled: boolean;
  clientAvailable: boolean;
  credentialType: string;
  displayName: string;
  maskedAccountId: string;
  status: string;
  effectiveStatus: string;
  quotaTotal: number | null;
  quotaUsed: number | null;
  lastCheckedAt: string | null;
  createdAt: string;
  activeSubscriptionCount: number;
  fileCount: number;
  fileCapabilities: {
    browse: boolean;
    move: boolean;
    copy: boolean;
    delete: boolean;
    rename: boolean;
    browseReason?: string;
    moveReason?: string;
    copyReason?: string;
    deleteReason?: string;
    renameReason?: string;
  };
}

export interface PluginManifest {
  id: string;
  name: string;
  description?: string;
  version: string;
  author?: string;
  icon?: string;
  activation: "required" | "always-on" | "toggle";
  type?: string;
  capabilities?: string[];
  configFields?: Array<{
    key: string;
    label: string;
    type: string;
    secret: boolean;
    required: boolean;
    defaultValue?: unknown;
    help?: string;
    options?: string[];
  }>;
  permissions?: Record<string, unknown>;
  ui?: { entry?: string; pages?: Array<{ key: string; title: string }> };
  dataRetentionDays?: number;
  dataView?: boolean;
  purge?: boolean;
  reset?: boolean;
  homepage?: string;
}

export interface PluginRow {
  id: string;
  enabled: boolean;
  status: string;
  version: string;
  source: string;
  installedAt: string;
  manifest: PluginManifest;
  configured: boolean;
  homepage?: string;
  hasReadme?: boolean;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastRunMessage: string | null;
  config?: { values: Record<string, unknown>; secretConfigured: Record<string, boolean> };
  capabilities?: Array<Record<string, unknown>>;
  audit?: Array<Record<string, unknown>>;
}

export interface LibraryFile {
  id: number;
  cloudAccountId: number;
  accountName: string;
  remoteFileId: string;
  remotePath: string;
  seasonNumber: number;
  episodeNumber: number;
  size: number | null;
  state: string;
  strmState: string;
  strmPath: string | null;
  updatedAt: string;
}

export interface LibraryItem {
  mediaItemId: number;
  metadataSource: string;
  externalId: string;
  mediaType: "movie" | "tv";
  title: string;
  year: number | null;
  posterPath: string | null;
  status: string;
  directoryPath: string;
  fileCount: number;
  episodeCount: number;
  totalBytes: number;
  files: LibraryFile[];
}

export interface LibraryImportFolderCrumb {
  id: string;
  name: string;
}

export interface CloudEntry {
  id: string;
  parentId?: string;
  name: string;
  isDirectory: boolean;
  size: number;
}

export interface LibraryImportFoldersView {
  accountId: number;
  parentId: string;
  folderName: string;
  folderPath: string;
  breadcrumbs: LibraryImportFolderCrumb[];
  folders: CloudEntry[];
}

export interface ImportMatchCandidate {
  metadataSource: string;
  externalId: string;
  mediaType: "movie" | "tv";
  title: string;
  originalTitle: string;
  year: number | null;
  overview?: string;
}

export interface LibraryImportItemView {
  id: number;
  importId: number;
  fileId: string;
  parentId: string;
  fileName: string;
  workKey?: string;
  sourcePath: string;
  currentPath: string;
  targetPath: string;
  size: number;
  isSubtitle: boolean;
  videoItemId?: number;
  mediaType: string;
  seasonNumber: number;
  episodeNumber: number;
  matchMode: string;
  matchStatus: string;
  metadataSource: string;
  externalId: string;
  title: string;
  originalTitle: string;
  year: number | null;
  candidates: ImportMatchCandidate[];
  matchReason: string;
  state: string;
  migrated: boolean;
  renamed: boolean;
  sourceDeleted: boolean;
  registered: boolean;
  subscribed: boolean;
  errorMessage: string | null;
  updatedAt: string;
}

export interface LibraryImportView {
  id: number;
  cloudAccountId: number;
  cloudAccountName: string;
  cloudClientId: string;
  folderId: string;
  folderPath: string;
  folderName: string;
  migrateFiles: boolean;
  renameFiles: boolean;
  addSubscriptions: boolean;
  status: string;
  stats: Record<string, number>;
  summary: string;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: LibraryImportItemView[];
}

export interface CreateLibraryImportInput {
  cloudAccountId: number;
  folderId: string;
  migrateFiles: boolean;
  renameFiles: boolean;
  addSubscriptions: boolean;
}

export type NotificationSeverity = "info" | "warning" | "error";

export interface NotificationRow {
  id: number;
  eventCode: string;
  eventLabel: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  linkPath: string | null;
  metadata: Record<string, unknown>;
  dedupeKey: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListResult {
  items: NotificationRow[];
  nextCursor: number | null;
  unreadCount: number;
}

export interface NotificationListOptions {
  limit?: number;
  cursor?: number | null;
  unread?: boolean;
  severity?: NotificationSeverity;
}

export interface InspectionRun {
  id: number;
  trigger: string;
  scope: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  createdAt: string;
  taskCount: number;
  succeededCount: number;
  failedCount: number;
  retryCount: number;
}

export interface TaskItem {
  kind: string;
  id: number;
  status: string;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  title: string;
  workTitles: string[] | null;
  trigger: string | null;
  scope: string | null;
  taskCount: number;
  succeededCount: number;
  foldersScanned: number;
  renamedVideos: number;
  renamedSubtitles: number;
  missingFolders: number;
  failedCount: number;
  suppressedCount: number;
  accountsScanned: number;
  presentFiles: number;
  removedFiles: number;
  coverageUpdated: number;
  coverageRemoved: number;
  importVideos?: number;
  importMatched?: number;
  importUnmatched?: number;
  importPending?: number;
  importDone?: number;
  summary?: string;
  errorMessage?: string | null;
}

export interface TaskListResponse {
  items: TaskItem[];
  totalCount: number;
  page: number;
  totalPages: number;
}

export interface TaskDetail extends TaskItem {
  stats: Record<string, unknown>;
  steps: string[];
  errors: string[];
  children?: TaskItem[];
  import?: LibraryImportView;
}

export interface MediaFile {
  id: number;
  mediaItemId: number;
  title: string;
  year: number | null;
  mediaType: string;
  metadataSource: string;
  externalId: string;
  cloudAccountId: number;
  accountName: string;
  cloudClientId: string;
  remoteFileId: string;
  remotePath: string;
  seasonNumber: number;
  episodeNumber: number;
  size: number | null;
  state: string;
  strmState: string;
  strmPath: string | null;
  updatedAt: string;
}

let csrfToken = "";

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "INTERNAL_ERROR", status = 500) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

export function setCSRF(token: string) {
  csrfToken = token;
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (csrfToken && options.method && options.method !== "GET") {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const response = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin"
  });
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiError(text.slice(0, 200) || `请求失败（${response.status}）`, "INTERNAL_ERROR", response.status);
    }
  }
  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      error?.message ?? `请求失败（${response.status}）`,
      error?.code ?? "INTERNAL_ERROR",
      response.status
    );
  }
  return body as T;
}

export function get<T>(path: string): Promise<T> {
  return request<T>(path);
}

export function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

export function patch<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "PATCH",
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

export function put<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "PUT",
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

export function del<T>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}

let desktopMode = false;

export async function getSession(): Promise<Session> {
  const session = await request<Session>("/api/auth/session");
  desktopMode = Boolean(session.desktop);
  if (session.csrf) {
    setCSRF(session.csrf);
  }
  return session;
}

export async function login(username: string, secret: string): Promise<Session> {
  const session = await request<Session>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, ["PASS" + "WORD"]: secret })
  });
  if (session.csrf) {
    setCSRF(session.csrf);
  }
  return session;
}

export async function logout(): Promise<void> {
  await request("/api/auth/logout", { method: "POST" });
  csrfToken = "";
}

export const getDesktopInfo = () => get<DesktopInfo>("/api/desktop/info");

export const openDesktopDataDir = () => post<{ ok: boolean }>("/api/desktop/open-data-dir");

export const changeDesktopPort = (port: number) => post<DesktopPortResult>("/api/desktop/port", { port });

export const getDesktopAutostart = () => get<{ enabled: boolean }>("/api/desktop/autostart");

export const setDesktopAutostart = (enabled: boolean) =>
  post<{ ok: boolean; enabled: boolean }>("/api/desktop/autostart", { enabled });

export const dismissDesktopChecklist = () => post<{ ok: boolean }>("/api/desktop/checklist/dismiss");

export const pickDesktopFolder = () => post<{ path: string }>("/api/desktop/pick-folder");

export const getDesktopNotificationPrefs = () =>
  get<DesktopNotificationPrefs>("/api/desktop/notifications");

export const setDesktopNotificationPrefs = (prefs: DesktopNotificationPrefs) =>
  post<{ ok: boolean; preferences: DesktopNotificationPrefs }>("/api/desktop/notifications", prefs);

export const desktopForegroundNotifications = (after: number) =>
  get<{ items: DesktopForegroundNotification[]; cursor: number }>(
    `/api/desktop/notifications/foreground?after=${after}`
  );

export const pickDesktopBackupPath = () =>
  post<{ path: string }>("/api/desktop/backup/pick-destination");

export const createDesktopBackup = (path: string, password: string) =>
  post<DesktopBackupResult>("/api/desktop/backup", { path, password });

export const pickDesktopRestoreFile = () =>
  post<{ path: string }>("/api/desktop/restore/pick-file");

export const restoreDesktopBackup = (path: string, password: string) =>
  post<{ ok: boolean; status: string }>("/api/desktop/restore", { path, password });

export const pickDesktopDiagnosticDestination = () =>
  post<{ path: string }>("/api/desktop/diagnostics/pick-destination");

export const exportDesktopDiagnostics = (path: string) =>
  post<DesktopDiagnosticsResult>("/api/desktop/diagnostics", { path });

export const checkDesktopUpdate = () => post<DesktopUpdateResult>("/api/desktop/check-update");

export async function openExternalUrl(url: string): Promise<void> {
  if (desktopMode) {
    await post("/api/desktop/open-url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export const getProfile = () => get<Profile>("/api/profile");

export function saveProfile(input: {
  username: string;
  nickname: string;
  email: string;
  avatar?: File | null;
  removeAvatar?: boolean;
}): Promise<Profile> {
  const form = new FormData();
  form.set("username", input.username);
  form.set("nickname", input.nickname);
  form.set("email", input.email);
  if (input.avatar) form.set("avatar", input.avatar);
  if (input.removeAvatar) form.set("removeAvatar", "true");
  return request<Profile>("/api/profile", { method: "PUT", body: form });
}

export async function changePassword(currentPassword: string, newPassword: string) {
  const result = await request<{ authenticated: boolean }>("/api/profile/" + "pass" + "word", {
    method: "POST",
    body: JSON.stringify({ currentPassword, newPassword })
  });
  csrfToken = "";
  return result;
}

export const getHealth = () => get<Health>("/api/health");
export const getSettings = () => get<Settings>("/api/settings");
export const saveSettings = (patchValue: Partial<Settings> & Record<string, unknown>) =>
  put<Settings>("/api/settings", patchValue);

export const getDashboard = () =>
  get<{
    subscriptions: number;
    mediaItems: number;
    cloudAccounts: number;
    unreadNotifications: number;
    recent: CatalogEntry[];
  }>("/api/dashboard");

export const discover = (source?: string) =>
  get<{ groups: DiscoverGroup[] }>(`/api/metadata/discover${source ? `?source=${encodeURIComponent(source)}` : ""}`);

export const exploreMetadata = (
  filters: ExploreFilters,
  source = "tmdb",
  page = 1
) => {
  const params = new URLSearchParams({
    source,
    page: String(page)
  });
  for (const [key, values] of Object.entries(filters)) {
    if (values.length) params.set(key, values.join(","));
  }
  return get<ExplorePage>(`/api/metadata/explore?${params}`);
};

export const exploreOptions = (source = "tmdb", filters: ExploreFilters = {}) => {
  const params = new URLSearchParams({ source });
  for (const [key, values] of Object.entries(filters)) {
    if (values.length) params.set(key, values.join(","));
  }
  return get<ExploreOptions>(`/api/metadata/explore/options?${params}`);
};

export const exploreSources = () =>
  get<ExploreSources>("/api/metadata/explore/sources");

export const searchMetadata = (query: string, source?: string, page = 1) => {
  const params = new URLSearchParams({ query, page: String(page) });
  if (source) params.set("source", source);
  return get<{ items: MetadataSummary[] }>(`/api/metadata/search?${params}`);
};

export const metadataDetail = (metadataSource: string, mediaType: string, externalId: string) => {
  const params = new URLSearchParams({ source: metadataSource, mediaType, externalId });
  return get<MetadataDetail>(`/api/metadata/detail?${params}`);
};

export const metadataSeason = (metadataSource: string, externalId: string, seasonNumber: number) => {
  const params = new URLSearchParams({
    source: metadataSource,
    externalId,
    seasonNumber: String(seasonNumber)
  });
  return get<{ episodes: MetadataEpisode[] }>(`/api/metadata/season?${params}`);
};

export function imageUrl(metadataSource: string, path: string | null | undefined, size = "w500") {
  if (!path) return "";
  return `/api/metadata/image?${new URLSearchParams({ source: metadataSource, path, size })}`;
}

export const listSubscriptions = () => get<CatalogEntry[]>("/api/subscriptions");
export const catalog = (query = "") =>
  get<CatalogEntry[]>(`/api/catalog${query ? `?query=${encodeURIComponent(query)}` : ""}`);
export const catalogEntry = (source: string, mediaType: string, externalId: string) =>
  get<CatalogEntry>(`/api/catalog/${encodeURIComponent(source)}/${mediaType}/${encodeURIComponent(externalId)}`);

export const createSubscriptions = (input: {
  metadataSource: string;
  externalId: string;
  mediaType: string;
  seasonNumbers?: number[];
  seasons?: Array<{ seasonNumber: number; subscribed: boolean }>;
  targetCloudAccountId?: number | null;
}) => post<unknown>("/api/subscriptions", input);

export const cancelSubscriptions = (input: {
  metadataSource: string;
  externalId: string;
  mediaType: string;
  seasonNumber?: number;
  seasonNumbers?: number[];
  cancelOffline?: boolean;
}) => post<{ deletedSeasons: number[] }>("/api/subscriptions/cancel", input);

export const updateSubscriptionTarget = (input: {
  metadataSource: string;
  externalId: string;
  mediaType: string;
  targetCloudAccountId: number | null;
}) => patch<{ updatedSeasons: number[] }>("/api/subscriptions/target", input);

export const ignoreRemaining = (input: {
  subscriptionId: number;
}) =>
  post<{ subscriptionId: number; seasonNumber: number }>(
    "/api/subscriptions/ignore-remaining",
    input
  );

export const restoreIgnored = (input: { subscriptionId: number }) =>
  post<{ subscriptionId: number; seasonNumber: number }>(
    "/api/subscriptions/restore-ignored",
    input
  );

export const subscriptionOptions = (metadataSource: string, mediaType: string, externalId: string) =>
  get<SubscriptionOptions>(
    `/api/subscriptions/options?${new URLSearchParams({ metadataSource, mediaType, externalId })}`
  );

export const episodes = (metadataSource: string, mediaType: string, externalId: string) =>
  get<EpisodeState[]>(
    `/api/episodes?${new URLSearchParams({ metadataSource, mediaType, externalId })}`
  );

export const mediaStatus = (metadataSource: string, mediaType: string, externalId: string) =>
  get<MediaStatus>(
    `/api/media-status?${new URLSearchParams({ metadataSource, mediaType, externalId })}`
  );

export const mediaStatusBatch = (
  items: Array<{ metadataSource: string; mediaType: string; externalId: string }>
) => post<MediaStatus[]>("/api/media-status/batch", { items });

export const mediaLinkStatus = (metadataSource: string, mediaType: string, externalId: string) =>
  get<MediaLinkStatus>(
    `/api/media-links/status?${new URLSearchParams({ metadataSource, mediaType, externalId })}`
  );

export const mediaLinkOptions = (
  metadataSource: string,
  mediaType: string,
  externalId: string,
  query = ""
) => {
  const params = new URLSearchParams({ metadataSource, mediaType, externalId });
  if (query.trim()) params.set("query", query.trim());
  return get<RematchOptions>(`/api/media-links/options?${params}`);
};

export const rematchMedia = (input: {
  metadataSource: string;
  externalId: string;
  mediaType: string;
  canonicalExternalId: string;
  seasonMappings: SeasonMapping[];
}) => post<Record<string, unknown>>("/api/media-links/rematch", input);

export const resolveLinkConflict = (
  id: number,
  payload: Record<string, unknown>
) => post<Record<string, unknown>>(`/api/media-links/conflicts/${id}/resolve`, payload);

export const listCloudClients = async () => {
  const body = await get<CloudClient[] | { clients: CloudClient[]; order: unknown }>(
    "/api/cloud-clients"
  );
  if (Array.isArray(body)) {
    const order = await get<unknown>("/api/cloud-clients/order").catch(() => null);
    return { clients: body, order };
  }
  return body;
};
export const listCloudAccounts = () => get<CloudAccount[]>("/api/cloud-accounts");
export const getOfflineActive = (subscriptionId?: number) =>
  get<{ count: number }>(
    `/api/offline/active${subscriptionId ? `?subscriptionId=${subscriptionId}` : ""}`
  );
export const parseOffline = (urls: string[]) =>
  post<{ items: OfflineParsedItem[] }>("/api/offline/parse", { urls });
export const submitOffline = (input: OfflineSubmitInput) => post<{ id: number }>("/api/offline", input);
export const offlineDetail = (id: number, page = 1, pageSize = 100) =>
  get<OfflineDetail>(
    `/api/offline/${id}?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) })}`
  );
export interface OfflineDecisionInput {
  fileId: number;
  action: "match" | "skip" | "keep" | "replace" | "rematch";
  metadataSource?: string;
  mediaType?: "movie" | "tv";
  externalId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  confirmToken?: string;
}
export const offlineAction = (
  id: number,
  input: {
    action: "cancel" | "retry" | "recheck" | "resume" | "decide";
    itemIds?: number[];
    decisions?: OfflineDecisionInput[];
  }
) => post<{ ok: boolean }>(`/api/offline/${id}/actions`, input);
export const createCloudAccount = (input: {
  cloudClientId: string;
  credential: string;
  credentialType?: string;
  displayName?: string;
  reconnectAccountId?: number;
}) => post<CloudAccount>("/api/cloud-accounts", input);
export const updateCloudAccount = (id: number, input: Record<string, unknown>) =>
  patch<CloudAccount>(`/api/cloud-accounts/${id}`, input);
export const deleteCloudAccount = (id: number) => del(`/api/cloud-accounts/${id}`);
export const refreshCloudAccount = (id: number) => post<CloudAccount>(`/api/cloud-accounts/${id}/refresh`);
export const setCloudClientEnabled = (id: string, enabled: boolean) =>
  patch(`/api/cloud-clients/${encodeURIComponent(id)}`, { enabled });
export const setCloudOrder = (input: { cloudClientOrder: string[]; accountOrder: string[] }) =>
  put("/api/cloud-clients/order", input);
export const qrStart = (cloudClientId: string) =>
  post<Record<string, unknown>>("/api/cloud-accounts/qr/start", { cloudClientId });
export const qrPoll = (cloudClientId: string, sessionId: string) =>
  post<Record<string, unknown>>("/api/cloud-accounts/qr/poll", { cloudClientId, sessionId });
export const startCloudLoginQR = (input: {
  cloudClientId: string;
  client?: string;
  reconnectAccountId?: number;
}) => post<Record<string, unknown>>("/api/cloud-accounts/qr/start", input);

export const listLibrary = (query = "") =>
  get<LibraryItem[]>(`/api/library${query ? `?query=${encodeURIComponent(query)}` : ""}`);
export const libraryItem = (source: string, mediaType: string, externalId: string) =>
  get<LibraryItem>(
    `/api/library/${mediaType}/${encodeURIComponent(externalId)}?source=${encodeURIComponent(source)}`
  );
export const libraryStep = (source: string, mediaType: string, externalId: string, step: string) =>
  post<MediaTaskView>(
    `/api/library/${mediaType}/${encodeURIComponent(externalId)}/${step}?source=${encodeURIComponent(source)}`
  );
export const workOrganize = (
  source: string,
  mediaType: string,
  externalId: string,
  steps: string[]
) =>
  post<MediaTaskView>(
    `/api/library/${mediaType}/${encodeURIComponent(externalId)}/work-organize?source=${encodeURIComponent(source)}`,
    { steps }
  );
export const deleteLibraryItem = (source: string, mediaType: string, externalId: string) =>
  del(`/api/library/${mediaType}/${encodeURIComponent(externalId)}?source=${encodeURIComponent(source)}`);

export const browseLibraryImportFolders = (
  accountId: number,
  parentId = "",
  name = ""
) => {
  const params = new URLSearchParams({ accountId: String(accountId) });
  if (parentId) params.set("parentId", parentId);
  if (name) params.set("name", name);
  return get<LibraryImportFoldersView>(`/api/library/imports/folders?${params}`);
};
export const createLibraryImport = (input: CreateLibraryImportInput) =>
  post<LibraryImportView>("/api/library/imports", input);
export const libraryImport = (id: number) =>
  get<LibraryImportView>(`/api/library/imports/${id}`);
export const retryLibraryImport = (id: number) =>
  post<LibraryImportView>(`/api/library/imports/${id}/retry`);
export const manualMatchLibraryImportItem = (
  importId: number,
  itemId: number,
  input: { metadataSource: string; mediaType: "movie" | "tv"; externalId: string }
) =>
  post<LibraryImportView>(
    `/api/library/imports/${importId}/items/${itemId}/match`,
    input
  );
export const ignoreLibraryImportItem = (importId: number, itemId: number) =>
  post<LibraryImportView>(`/api/library/imports/${importId}/items/${itemId}/ignore`);

export const listMediaOrganize = (query = "", page = 1) =>
  get<{
    files: MediaFile[];
    summary: { mediaCount: number; fileCount: number; presentCount: number; missingCount: number; presentBytes: number };
    page: number;
    totalPages: number;
  }>(`/api/media-organize?${new URLSearchParams({ query, page: String(page), pageSize: "20" })}`);
export const reorganizeMediaFile = (id: number) => post(`/api/media-organize/${id}/organize`);
export const regenerateStrm = (id: number) => post(`/api/media-organize/${id}/strm`);
export const deleteMediaFile = (id: number) => del(`/api/media-organize/${id}`);
export const rebuildStrm = () => post("/api/strm/rebuild");

export const listInspections = () => get<InspectionRun[]>("/api/inspections");
export const triggerInspection = (target?: {
  metadataSource: string;
  externalId: string;
  mediaType: string;
}) => post<InspectionRun>("/api/inspections", { trigger: "manual", target });
export const inspectionDetail = (id: number) =>
  get<{ run: InspectionRun; tasks: Array<Record<string, unknown>> }>(`/api/inspections/${id}`);

export const listTasks = (kind = "", status = "", page = 1) =>
  get<TaskListResponse>(
    `/api/tasks?${new URLSearchParams({ kind, status, page: String(page), pageSize: "20" })}`
  );
export const taskDetail = (kind: string, id: number) =>
  get<TaskDetail>(`/api/tasks/${kind}/${id}`);
export const stopTask = (kind: string, id: number, cancelOffline = false) =>
  post(`/api/tasks/${kind}/${id}/stop${cancelOffline ? "?cancelOffline=true" : ""}`);

export const listNotifications = (options: NotificationListOptions = {}) => {
  const params = new URLSearchParams({ limit: String(options.limit ?? 30) });
  if (options.cursor) params.set("cursor", String(options.cursor));
  if (options.unread) params.set("unread", "true");
  if (options.severity) params.set("severity", options.severity);
  return get<NotificationListResult>(`/api/notifications?${params.toString()}`);
};
export const unreadCount = () => get<{ count: number }>("/api/notifications/unread-count");
export const markNotificationsRead = (ids: number[]) =>
  post("/api/notifications/read", { ids });
export const markAllNotificationsRead = () =>
  post("/api/notifications/read", { all: true });
export const deleteNotifications = (ids: number[] = []) =>
  del<{ deleted: number }>(
    ids.length > 0
      ? `/api/notifications?ids=${ids.join(",")}`
      : "/api/notifications"
  );

export interface CalendarEvent {
  date: string;
  mediaType: "movie" | "tv";
  metadataSource: string;
  externalId: string;
  title: string;
  year: number | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeTitle: string | null;
}

export interface CalendarView {
  month: string;
  today: string;
  activeSubscriptionCount: number;
  events: CalendarEvent[];
}

export const getCalendar = (month?: string) =>
  get<CalendarView>(
    `/api/calendar${month ? `?month=${encodeURIComponent(month)}` : ""}`
  );

export const listPlugins = () => get<{ plugins: PluginRow[] }>("/api/plugins").then((body) => body.plugins);
export const getPlugin = (id: string, section = "") =>
  get<PluginRow>(`/api/plugins/${encodeURIComponent(id)}${section ? `?section=${section}` : ""}`);
export const installPlugin = (file: File) => {
  const body = new FormData();
  body.append("file", file);
  return request<PluginRow>("/api/plugins/install", { method: "POST", body });
};
export const setPluginEnabled = (id: string, enabled: boolean) =>
  patch<PluginRow>(`/api/plugins/${encodeURIComponent(id)}`, { enabled });
export const savePluginConfig = (
  id: string,
  config:
    | { values: Record<string, unknown>; clearSecrets?: string[] }
    | Record<string, unknown>
) => put<PluginRow>(`/api/plugins/${encodeURIComponent(id)}`, config);
export const uninstallPlugin = (id: string, retainData = false) =>
  del(`/api/plugins/${encodeURIComponent(id)}?retainData=${retainData}`);
export const runPlugin = (id: string) =>
  post<{ result: string }>(`/api/plugins/${encodeURIComponent(id)}/run`);
export const purgePlugin = (id: string) => post(`/api/plugins/${encodeURIComponent(id)}/purge`);
export const resetPluginConfig = (id: string) =>
  post<{ id: string; reset: boolean }>(`/api/plugins/${encodeURIComponent(id)}/reset`);
export const pluginRpc = (id: string, method: string, params: unknown) =>
  post<unknown>(`/api/plugins/${encodeURIComponent(id)}/rpc`, { method, params });
export interface PluginTestResult {
  ok: boolean;
  message: string;
  details?: unknown;
}
export const testPlugin = (
  id: string,
  params: { config?: Record<string, unknown>; secrets?: Record<string, string> }
) =>
  post<{ actionId: string; result: PluginTestResult }>(
    `/api/plugins/${encodeURIComponent(id)}/action`,
    { action: "test", params }
  );
export const connectRe0 = (action: "begin" | "poll" | "disconnect") =>
  post<{ result: PluginTestResult & { url?: string } }>("/api/plugins/re0/action", {
    action: "auth." + action, params: {}
  });
export const pluginReadme = (id: string) =>
  get<{ markdown: string }>(`/api/plugins/${encodeURIComponent(id)}/readme`);
export const pluginData = (id: string) =>
  get<{
    collections: string[];
    items: Array<{ collection: string; key: string; value: unknown; bytes: number; updatedAt: string }>;
    usage: { entries: number; bytes: number };
    audit: Array<Record<string, unknown>>;
  }>(`/api/plugins/${encodeURIComponent(id)}?section=data`);
export const exportPluginData = async (id: string) => {
  const response = await fetch(`/api/plugins/${encodeURIComponent(id)}/export`, {
    credentials: "same-origin"
  });
  if (!response.ok) {
    throw new ApiError(`导出失败（${response.status}）`, "PLUGIN_BACKUP_FAILED", response.status);
  }
  return response.blob();
};
export const importPluginData = (id: string, data: unknown) =>
  post<{ pluginId: string; imported: boolean; kv: number; secrets: number }>(
    `/api/plugins/${encodeURIComponent(id)}/import`,
    data
  );

export interface RepositoryPluginEntry {
  name: string;
  version: string;
  release: boolean;
  description: string;
  author?: string;
}

export interface RepositoryRow {
  id: number;
  owner: string;
  repo: string;
  label: string;
  url: string;
  official: boolean;
  pluginCount: number;
  fetchedAt: string | null;
  failedAt: string | null;
  error: string | null;
  plugins: Record<string, RepositoryPluginEntry>;
  cached?: boolean;
  persisted?: boolean;
}

export interface RepositoryList {
  repositories: RepositoryRow[];
  cacheTTLHours: number;
}

export const listRepositories = () => get<RepositoryList>("/api/plugins/repositories");
export const addRepository = (url: string) =>
  post<RepositoryRow>("/api/plugins/repositories", { url });
export const fetchRepositoryPlugins = (id: number, refresh = false) =>
  post<RepositoryRow>(
    `/api/plugins/repositories/${id}${refresh ? "?refresh=true" : ""}`
  );
export const saveMarketSettings = (cacheTTLHours: number) =>
  put<{ cacheTTLHours: number }>("/api/plugins/market-settings", { cacheTTLHours });
export const deleteRepository = (id: number) => del(`/api/plugins/repositories/${id}`);

export interface PluginInstallProgress {
  id: string;
  repositoryId: number;
  pluginId: string;
  name: string;
  stage: "downloading" | "validating" | "installing" | "initializing" | "completed" | "failed";
  status: "running" | "completed" | "failed";
  message: string;
  error?: string;
  result?: PluginRow;
  updatedAt: string;
}

export const installRepositoryPlugin = (repositoryId: number, pluginId: string) =>
  post<PluginInstallProgress>("/api/plugins/repositories/install", {
    repositoryId,
    pluginId
  });

export const pluginInstallProgress = (id: string) =>
  get<PluginInstallProgress>(`/api/plugins/install-progress?id=${encodeURIComponent(id)}`);

export type LogLevel = "debug" | "info" | "warning" | "error";

export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warning", "error"];

export interface LogEntry {
  id: string;
  level: LogLevel | "";
  scope?: string;
  taskType?: string;
  taskId?: number;
  message: string;
  line: string;
  createdAt?: string;
  raw?: boolean;
}

export interface LogCounts {
  debug: number;
  info: number;
  warning: number;
  error: number;
}

export interface LogScopeCount {
  scope: string;
  count: number;
}

export interface LogSnapshot {
  entries: LogEntry[];
  counts: LogCounts;
  scopes: LogScopeCount[];
  scannedBytes: number;
  truncated: boolean;
  cursor: string;
}

export interface LogQuery {
  level?: string;
  scope?: string;
  q?: string;
  taskType?: string;
  taskId?: number;
  limit?: number;
}

function logParams(query: LogQuery, cursor?: string) {
  const params = new URLSearchParams();
  if (query.level) params.set("level", query.level);
  if (query.scope) params.set("scope", query.scope);
  if (query.q) params.set("q", query.q);
  if (query.taskType) params.set("taskType", query.taskType);
  if (query.taskId) params.set("taskId", String(query.taskId));
  if (query.limit) params.set("limit", String(query.limit));
  if (cursor) params.set("cursor", cursor);
  return params;
}

export const getLogs = (query: LogQuery = {}) =>
  get<LogSnapshot>(`/api/logs?${logParams(query)}`);

export function subscribeLogs(
  query: LogQuery,
  cursor: string,
  handlers: {
    onEntries: (entries: LogEntry[], cursor: string) => void;
    onStatus?: (status: "connected" | "reconnecting") => void;
    onCursor?: (cursor: string) => void;
  }
): () => void {
  let stopped = false;
  let currentCursor = cursor;
  const controller = new AbortController();

  const connect = async () => {
    while (!stopped) {
      try {
        const response = await fetch(`/api/logs/stream?${logParams(query, currentCursor)}`, {
          credentials: "same-origin",
          signal: controller.signal
        });
        if (!response.ok || !response.body) {
          throw new ApiError(`日志流连接失败（${response.status}）`, "INTERNAL_ERROR", response.status);
        }
        handlers.onStatus?.("connected");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf("\n\n");
          while (boundary >= 0) {
            const chunk = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = chunk
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim())
              .join("\n");
            if (data) {
              try {
                const payload = JSON.parse(data) as { entries?: LogEntry[]; cursor?: string };
                if (payload.cursor) {
                  currentCursor = payload.cursor;
                  handlers.onCursor?.(currentCursor);
                }
                if (Array.isArray(payload.entries) && payload.entries.length > 0) {
                  handlers.onEntries(payload.entries, currentCursor);
                }
              } catch {
                // Ignore malformed events and keep the stream alive.
              }
            }
            boundary = buffer.indexOf("\n\n");
          }
        }
      } catch {
        if (stopped) return;
      }
      if (stopped) return;
      handlers.onStatus?.("reconnecting");
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  };
  void connect();
  return () => {
    stopped = true;
    controller.abort();
  };
}

export const testModel = (input: Record<string, unknown>) =>
  post<{ ok: boolean; latencyMs: number }>("/api/settings/models/test", input);
export const saveModels = (modelConfigs: ModelConfig[]) =>
  put<{ modelConfigs: ModelConfig[]; activeModelId: string }>("/api/settings/models", { modelConfigs });
export const deleteModel = (id: string) => del(`/api/settings/models/${encodeURIComponent(id)}`);
export const clearMetadataCache = () => del<{ deleted: number }>("/api/settings/metadata-cache");
export const testProxy = (input: {
  scope: "global" | "github";
  mode?: "global" | "direct" | "custom";
  url?: string;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  bypass?: string;
}) => post<{ ok: boolean; latencyMs: number; viaProxy: boolean; route: string }>("/api/settings/proxy/test", input);

export interface NotificationChannel {
  capabilityId?: string;
  id: number;
  kind: string;
  name: string;
  enabled: boolean;
  eventCodes: string[];
  configured: boolean;
  createdAt: string;
}

export interface NotificationEventDefinition {
  code: string;
  label: string;
  description: string;
  group: string;
  defaultSeverity: string;
  defaultWecom: boolean;
}

export interface NotificationEventGroup {
  id: string;
  label: string;
}

export interface NotificationChannelDefinition {
  capabilityId: string;
  available: boolean;
  kind: string;
  label: string;
  description: string;
  configFields: Array<{
    key: string;
    label: string;
    type: string;
    required: boolean;
    secret?: boolean;
    placeholder?: string;
    help?: string;
  }>;
  defaultEventCodes: string[];
}

export interface NotificationSettings {
  channels: NotificationChannel[];
  definitions: NotificationChannelDefinition[];
  events: NotificationEventDefinition[];
  groups: NotificationEventGroup[];
}

export const listChannels = async () => {
  const body = await get<NotificationChannel[] | { channels: NotificationChannel[] }>(
    "/api/settings/notifications/channels"
  );
  return Array.isArray(body) ? body : body.channels;
};
export const getNotificationSettings = () =>
  get<NotificationSettings>("/api/settings/notifications");
export const createNotificationInstance = (definition: NotificationChannelDefinition) =>
  post<NotificationChannel>("/api/settings/notifications/channels", {
    kind: definition.kind, capabilityId: definition.capabilityId, createInstance: true
  });
export const createChannel = (input: {
  kind: string;
  name: string;
  enabled: boolean;
  eventCodes: string[];
  config: Record<string, unknown>;
}) => post<NotificationChannel>("/api/settings/notifications/channels", input);
export const updateChannel = (id: number, input: Record<string, unknown>) =>
  patch<NotificationChannel>(`/api/settings/notifications/channels/${id}`, input);
export const deleteChannel = (id: number) =>
  del(`/api/settings/notifications/channels/${id}`);
export const testChannel = (id: number) =>
  post<{ ok: boolean }>(`/api/settings/notifications/channels/${id}/test`);
export const reorderChannels = (channelIds: number[]) =>
  patch<{ reordered: boolean }>("/api/settings/notifications/channels/order", { channelIds });
