import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import {
  refreshPluginRepository,
  removePluginRepository
} from "@/lib/plugin-repositories.server";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const { id } = await context.params;
    const repository = await refreshPluginRepository(repositoryId(id));
    return ok({
      id: repository.id,
      label: `${repository.owner}/${repository.repo}`,
      fetchedAt: repository.fetchedAt
    });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  try {
    const { id } = await context.params;
    await removePluginRepository(repositoryId(id));
    return ok({ removed: true });
  } catch (error) {
    return fail(error);
  }
}

function repositoryId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError("VALIDATION_ERROR", "仓库 ID 不合法。");
  }
  return id;
}
