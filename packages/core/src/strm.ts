import { AppError } from "./errors";
import { replaceFileExtension } from "./files";
import { mediaFolderName, seasonFolderName, validateDirectoryPath } from "./paths";
import type { MediaType } from "./types";

export interface StrmRelativePathInput {
  customDirectoryPath: string;
  title: string;
  year: number | null;
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
  seasonNumber: number;
  remotePath: string;
}

export function buildStrmRelativeSegments(
  input: StrmRelativePathInput
): string[] {
  const directory = input.customDirectoryPath.trim() || "未分类";
  const remoteName = input.remotePath.split(/[\\/]/).filter(Boolean).pop();
  if (!remoteName) {
    throw new AppError("VALIDATION_ERROR", "网盘文件路径不合法，无法生成 STRM 文件。");
  }

  return [
    ...validateDirectoryPath(directory),
    mediaFolderName(input.title, input.year, input),
    ...(input.mediaType === "tv"
      ? [seasonFolderName(input.seasonNumber > 0 ? input.seasonNumber : 1)]
      : []),
    replaceFileExtension(remoteName, ".strm")
  ];
}

export function buildStrmPublicUrl(
  baseUrl: string,
  cloudFileId: number,
  token: string
): string {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
  if (!normalizedBaseUrl) {
    throw new AppError("VALIDATION_ERROR", "STRM 播放地址不能为空。");
  }
  const url = new URL(`${normalizedBaseUrl}/api/strm/${cloudFileId}`);
  url.searchParams.set("token", token);
  return url.toString();
}
