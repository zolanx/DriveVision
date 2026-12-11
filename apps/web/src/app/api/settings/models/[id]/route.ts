import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { deleteManagedModel } from "@/lib/settings.server";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireApiSession();
    const { id } = await params;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) {
      throw new AppError("VALIDATION_ERROR", "模型标识不合法。");
    }
    return ok(await deleteManagedModel(id));
  } catch (error) {
    return fail(error);
  }
}
