import { AppError } from "./errors";
import type { MediaType } from "./types";

const INVALID_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

export function sanitizePathName(value: string): string {
  const cleaned = value
    .replace(INVALID_FILENAME_CHARS, " ")
    .replace(/\s+/g, " ")
    .replace(/\.+$/g, "")
    .trim();
  return cleaned || "未命名";
}

export function validatePathSegment(segment: string): string {
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("\u0000")
  ) {
    throw new AppError("VALIDATION_ERROR", "目录名不合法。");
  }
  return segment;
}

export function normalizeLibraryRoot(root: string): string {
  const trimmed = root.trim();
  if (!trimmed.startsWith("/")) {
    throw new AppError("VALIDATION_ERROR", "媒体库根目录必须以 / 开头。");
  }
  const segments = trimmed.split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new AppError("VALIDATION_ERROR", "媒体库根目录不合法。");
  }
  return `/${segments.map(sanitizePathName).join("/")}`;
}

export interface MediaFolderIdentity {
  metadataSource: string;
  externalId: string;
}

export function mediaFolderIdentityTag(identity: MediaFolderIdentity): string {
  return sanitizePathName(
    `${identity.metadataSource}-${identity.externalId}`
  );
}

export function mediaFolderName(
  title: string,
  year: number | null,
  identity: MediaFolderIdentity
): string {
  return `${sanitizePathName(title)} (${year ?? "未知"}) {${mediaFolderIdentityTag(
    identity
  )}}`;
}

export function seasonFolderName(seasonNumber: number): string {
  return `Season ${String(seasonNumber).padStart(2, "0")}`;
}

export function buildMediaPath(input: {
  libraryRoot: string;
  directoryPath: string;
  title: string;
  year: number | null;
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumber?: number | null;
}): string {
  const root = normalizeLibraryRoot(input.libraryRoot);
  const directorySegments = validateDirectoryPath(input.directoryPath);
  const parts = [
    root,
    ...directorySegments,
    mediaFolderName(input.title, input.year, input)
  ];
  if (input.mediaType === "tv") {
    const season = input.seasonNumber ?? 1;
    parts.push(seasonFolderName(season));
  }
  return parts.join("/");
}

export function validateDirectoryPath(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.endsWith("/")) {
    throw new AppError("VALIDATION_ERROR", "自定义目录路径不合法。");
  }
  const segments = trimmed.split("/");
  for (const segment of segments) {
    validatePathSegment(segment);
  }
  return segments;
}

export const STAGING_TRANSFER_FOLDER = "转存文件";

export function buildStagingPath(input: {
  libraryRoot: string;
  inspectionTaskId: number;
  title: string;
  discriminator?: string;
}): string {
  return `${buildStagingTaskPath(input)}/${STAGING_TRANSFER_FOLDER}`;
}

export function buildStagingTaskPath(input: {
  libraryRoot: string;
  inspectionTaskId: number;
  title: string;
  discriminator?: string;
}): string {
  const discriminator = input.discriminator?.trim()
    ? `-${sanitizePathName(input.discriminator)}`
    : "";
  return `${buildDrivevisionRootPath(input.libraryRoot)}/staging-${sanitizePathName(
    input.title
  )}-task${input.inspectionTaskId}${discriminator}`;
}

export function buildDrivevisionRootPath(libraryRoot: string): string {
  return `${normalizeLibraryRoot(libraryRoot)}/.drivevision`;
}
