import { AppError } from "./errors";
import {
  getCloudClientDefinition,
  isCloudClientShareUrl
} from "./cloud-clients";
import type { CloudClientId } from "./types";

export function parseShareLink(
  cloudClientId: CloudClientId,
  shareUrl: string
): { pwdId: string; passcode: string | null } {
  let url: URL;
  try {
    url = new URL(shareUrl);
  } catch {
    throw new AppError("SHARE_INVALID", "分享链接格式不正确。");
  }
  if (!isCloudClientShareUrl(cloudClientId, shareUrl)) {
    throw new AppError(
      "SHARE_INVALID",
      `不是${getCloudClientDefinition(cloudClientId).name}分享链接。`
    );
  }
  const match = url.pathname.match(/\/s\/([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    throw new AppError(
      "SHARE_INVALID",
      `${getCloudClientDefinition(cloudClientId).name}分享链接无效。`
    );
  }
  return {
    pwdId: match[1],
    passcode:
      url.searchParams.get("pwd") ??
      url.searchParams.get("password") ??
      url.searchParams.get("passcode")
  };
}
