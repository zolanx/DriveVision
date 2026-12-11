import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  removeCloudAccount,
  renameCloudAccount
} from "@/lib/cloud-accounts.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const renameSchema = z.object({
  displayName: z.string().trim().min(1).max(100)
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  const logger = createLogger("cloud-accounts");
  try {
    const { id } = await params;
    const input = await parseJson(request, (value) => renameSchema.parse(value));
    const account = await renameCloudAccount(Number(id), input.displayName);
    await logger.info("网盘账号名称已更新。", {
      accountId: account.id,
      displayName: account.displayName
    });
    return ok(account);
  } catch (error) {
    await logFailure({
      scope: "cloud-accounts",
      message: "更新网盘账号名称失败。",
      error
    });
    return fail(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireApiSession();
  const logger = createLogger("cloud-accounts");
  try {
    const { id } = await params;
    const result = await removeCloudAccount(Number(id));
    await logger.info(
      result.action === "deleted" ? "网盘账号已删除。" : "网盘账号已停用。",
      { accountId: Number(id), action: result.action }
    );
    return ok(result);
  } catch (error) {
    await logFailure({
      scope: "cloud-accounts",
      message: "删除网盘账号失败。",
      error
    });
    return fail(error);
  }
}
