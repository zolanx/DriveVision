export const protocolLabels = { ed2k: "ED2K", magnet: "Magnet" };
export type OfflineProtocol = keyof typeof protocolLabels;

export interface OfflineParsedItem {
  url: string;
  protocol: OfflineProtocol;
  name: string;
  size: number;
  seasonNumber?: number;
  episodeNumber?: number;
  error?: string;
  duplicate?: boolean;
}

export type OfflineMode = "library" | "download" | "subscription";
export type OfflineDuplicate = "skip" | "keep" | "replace";

export interface OfflineSettings {
  method: "share_first" | "offline_first" | "share_only" | "offline_only";
  protocol: "auto" | "ed2k_first" | "magnet_first" | "ed2k_only" | "magnet_only";
  timeoutHours: number;
  pollSeconds: number;
  concurrency: number;
  retries: number;
  autoRemove: boolean;
}

export interface OfflineCapabilities {
  protocols: OfflineProtocol[];
  fileSelection: boolean;
  progress: boolean;
  cancel: boolean;
  removeTask: boolean;
}

export interface OfflineInputItem {
  url: string;
  name: string;
  mediaType?: "movie" | "tv";
  externalId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
}

export interface OfflineSubmitInput {
  requestId: string;
  accountId: number;
  mode: OfflineMode;
  duplicate: OfflineDuplicate;
  targetPath: string;
  subscriptionId?: number;
  items: OfflineInputItem[];
}

export type OfflineItemStatus =
  | "queued" | "submitting" | "downloading" | "unconfirmed" | "verifying"
  | "pending" | "cancelling" | "completed" | "failed" | "cancelled" | "timeout" | "skipped";

export interface OfflineFileView {
  id: number;
  name: string;
  state: string;
  errorMessage: string;
  reason?: string;
  confirmToken?: string;
  replacements?: string[];
  candidates?: Array<{
    metadataSource?: string;
    externalId: string;
    mediaType: "movie" | "tv";
    title: string;
    originalTitle?: string;
    year?: number | null;
    overview?: string;
  }>;
  seasonNumber: number;
  episodeNumber: number;
}

export interface OfflineItemView {
  id: number;
  name: string;
  size: number;
  protocol: OfflineProtocol;
  status: OfflineItemStatus;
  errorMessage: string;
  progress?: number;
  speed?: number;
  remainingSeconds?: number;
  seasonNumber: number;
  episodeNumber: number;
  files: OfflineFileView[];
}

export interface OfflineDetail {
  id: number;
  accountId: number;
  accountName: string;
  subscriptionId: number;
  inspectionId: number;
  mode: OfflineMode;
  status: string;
  summary: string;
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  items: OfflineItemView[];
  logs: Array<{ id: number; itemId: number; status: string; message: string; createdAt: string }>;
}

export function supportedProtocols(capabilities?: OfflineCapabilities) {
  return (Object.keys(protocolLabels) as OfflineProtocol[]).filter(protocol =>
    capabilities?.protocols?.includes(protocol)
  );
}
