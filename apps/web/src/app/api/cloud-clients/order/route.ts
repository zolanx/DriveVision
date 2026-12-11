import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { listCloudAccounts } from "@/lib/cloud-accounts.server";
import {
  driveOrderSchema,
  saveGlobalDriveOrder
} from "@/lib/drive-order.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const schema = z.object({
  driveOrder: driveOrderSchema
});

export async function PUT(request: Request) {
  await requireApiSession();
  const logger = createLogger("cloud-clients");
  try {
    const input = await parseJson(request, (value) => schema.parse(value));
    const accounts = await listCloudAccounts();
    const saved = await saveGlobalDriveOrder(
      input.driveOrder,
      accounts.map((account) => ({
        id: account.id,
        cloudClientId: account.cloudClientId,
        displayName: account.displayName
      }))
    );
    await logger.info("网盘客户端与账号巡检顺序已更新。", {
      cloudClients: saved.cloudClientOrder,
      accounts: saved.accountOrder
    });
    return ok(saved);
  } catch (error) {
    await logFailure({
      scope: "cloud-clients",
      message: "更新网盘客户端巡检顺序失败。",
      error
    });
    return fail(error);
  }
}
