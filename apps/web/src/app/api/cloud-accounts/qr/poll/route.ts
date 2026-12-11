import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { pollCloudAccountQrLogin } from "@/lib/account-qr.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const schema = z.object({
  sessionId: z.string().uuid()
});

export async function POST(request: Request) {
  await requireApiSession();
  const logger = createLogger("cloud-accounts");
  try {
    const { sessionId } = await parseJson(request, (value) => schema.parse(value));
    const result = await pollCloudAccountQrLogin(sessionId);
    if (result.status === "success") {
      await logger.info(`网盘账号「${result.account.displayName}」扫码登录成功。`, {
        accountId: result.account.id,
        cloudClientId: result.account.cloudClientId
      });
    }
    return ok(result);
  } catch (error) {
    await logFailure({
      scope: "cloud-accounts",
      message: "网盘扫码登录轮询失败。",
      error
    });
    return fail(error);
  }
}
