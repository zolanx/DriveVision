import { z } from "zod";
import type { CloudClientId } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { setCloudClientEnabled } from "@/lib/cloud-accounts.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const schema = z.object({
  enabled: z.boolean()
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  const logger = createLogger("cloud-clients");
  try {
    const { id } = await params;
    const input = await parseJson(request, (value) => schema.parse(value));
    const client = await setCloudClientEnabled(
      id as CloudClientId,
      input.enabled
    );
    await logger.info(
      input.enabled
        ? `已启用${client.name}网盘客户端。`
        : `已禁用${client.name}网盘客户端，下一次任务起不再使用。`,
      { cloudClientId: client.id, enabled: client.enabled }
    );
    return ok(client);
  } catch (error) {
    await logFailure({
      scope: "cloud-clients",
      message: "更新网盘客户端状态失败。",
      error
    });
    return fail(error);
  }
}
