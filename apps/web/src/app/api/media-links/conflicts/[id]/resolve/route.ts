import { z } from "zod";
import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { driveOrderSchema } from "@/lib/drive-order.server";
import { resolveLinkConflict } from "@/lib/media-links.server";

const schema = z.union([
  z.object({
    action: z.enum(["retry", "dismiss"])
  }),
  z.object({
    targetCloudAccountId: z.number().int().positive().nullable(),
    driveOrder: driveOrderSchema.nullable()
  })
]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireApiSession();
  const actor = session.sub.trim() || "管理员";
  try {
    const { id: rawId } = await params;
    const conflictId = Number(rawId);
    if (!Number.isSafeInteger(conflictId) || conflictId <= 0) {
      throw new AppError("VALIDATION_ERROR", "冲突 ID 不合法。");
    }
    const input = await parseJson(request, (value) => schema.parse(value));
    return ok(
      await resolveLinkConflict({
        conflictId,
        resolution: input,
        actor
      })
    );
  } catch (error) {
    return fail(error);
  }
}
