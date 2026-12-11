import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { refreshCloudAccount } from "@/lib/cloud-accounts.server";
import { createLogger, logFailure } from "@/lib/logger.server";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  const logger = createLogger("cloud-accounts");
  try {
    const { id } = await params;
    const account = await refreshCloudAccount(Number(id));
    await logger.info(`网盘账号「${account.displayName}」状态已刷新。`, {
      accountId: account.id,
      cloudClientId: account.cloudClientId,
      status: account.status
    });
    return ok(account);
  } catch (error) {
    await logFailure({
      scope: "cloud-accounts",
      message: "刷新网盘账号状态失败。",
      error,
      details: { accountId: Number((await params).id) }
    });
    return fail(error);
  }
}
