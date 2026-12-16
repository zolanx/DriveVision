import { z } from "zod";
import { isCloudClientId, type CloudClientId } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { startCloudAccountQrLogin } from "@/lib/account-qr.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const schema = z.object({
  cloudClientId: z
    .string()
    .refine(isCloudClientId, "不支持的网盘客户端。")
    .transform((value) => value as CloudClientId),
  client: z.string().trim().optional(),
  reconnectAccountId: z.number().int().positive().optional()
});

export async function POST(request: Request) {
  await requireApiSession();
  const logger = createLogger("cloud-accounts");
  try {
    const input = await parseJson(request, (value) => schema.parse(value));
    const result = await startCloudAccountQrLogin({
      cloudClientId: input.cloudClientId,
      client: input.client,
      reconnectAccountId: input.reconnectAccountId
    });
    await logger.info(`已生成${result.cloudClientId}扫码登录二维码。`, {
      cloudClientId: result.cloudClientId,
      client: result.client
    });
    return ok(result);
  } catch (error) {
    await logFailure({
      scope: "cloud-accounts",
      message: "生成网盘扫码登录二维码失败。",
      error
    });
    return fail(error);
  }
}
