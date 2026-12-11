export type MediaType = "movie" | "tv";
export type CloudClientId =
  | "pan115"
  | "quark"
  | "uc"
  | "guangya"
  | "tianyi"
  | "pan123";
export type CredentialType = "cookie" | "token" | "sson";
export type SubscriptionStatus = "active" | "completed" | "cancelled";
export type SubscriptionCompletionMode = "automatic" | "manual";
export type CategoryKey = "movie" | "tv" | "anime";

export interface ApiErrorShape {
  code: string;
  message: string;
  details?: unknown;
  retryAfterSeconds?: number;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiErrorShape };

export interface CloudAccountSnapshot {
  id: number;
  cloudClientId: CloudClientId;
  displayName: string;
  status: "connected" | "expired" | "disabled";
  quotaTotal: number | null;
  quotaUsed: number | null;
}

export interface TransferUnit {
  key: string;
  sizeBytes: number | null;
}

export interface AccountAssignment {
  accountId: number;
  units: TransferUnit[];
}

export interface NormalizedSearchCandidate {
  cloudClientId: CloudClientId;
  shareUrl: string;
  shareUrlHash: string;
  title: string;
  password: string | null;
  sizeBytes: number | null;
  episodeRange: string | null;
  publishedAt: string | null;
  source: string | null;
  raw: unknown;
}

export interface AiredEpisode {
  seasonNumber: number;
  episodeNumber: number;
  airDate: string | null;
}

export interface CoverageEntry {
  seasonNumber: number;
  episodeNumber: number;
  state: "ingested" | "ahead";
}
