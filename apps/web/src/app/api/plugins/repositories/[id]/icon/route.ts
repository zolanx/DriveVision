import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail } from "@/lib/api.server";
import { fetchRepositoryIcon } from "@/lib/plugin-repositories.server";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const { id } = await context.params;
    const repositoryId = Number(id);
    if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0) {
      throw new AppError("VALIDATION_ERROR", "仓库 ID 不合法。");
    }
    const iconPath = new URL(request.url).searchParams.get("path");
    if (!iconPath) {
      throw new AppError("VALIDATION_ERROR", "缺少图标路径。");
    }
    const icon = await fetchRepositoryIcon(repositoryId, iconPath);
    return new Response(new Uint8Array(icon.body), {
      headers: {
        "content-type": icon.contentType,
        "cache-control": "private, max-age=600",
        "content-security-policy":
          "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        "x-content-type-options": "nosniff"
      }
    });
  } catch (error) {
    return fail(error);
  }
}
