import { z } from "zod";
import {
  isCloudClientId,
  type CloudClientId,
  type CredentialType
} from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  listCloudAccounts,
  saveCloudAccount
} from "@/lib/cloud-accounts.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const createSchema = z.object({
  cloudClientId: z
    .string()
    .refine(isCloudClientId, "不支持的网盘客户端。")
    .transform((value) => value as CloudClientId),
  credential: z.string().trim().min(1),
  credentialType: z.enum(["cookie", "token", "sson"]).optional(),
  displayName: z.string().trim().max(100).optional(),
  reconnectAccountId: z.number().int().positive().optional()
});

export async function GET() {
  await requireApiSession();
  try {
    return ok(await listCloudAccounts());
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  await requireApiSession();
  const logger = createLogger("cloud-accounts");
  try {
    const input = await parseJson(request, (value) => createSchema.parse(value));
    const account = await saveCloudAccount({
      cloudClientId: input.cloudClientId,
      credential: input.credential,
      credentialType: input.credentialType as CredentialType | undefined,
      displayName: input.displayName,
      reconnectAccountId: input.reconnectAccountId
    });
    await logger.info(`已绑定网盘账号「${account.displayName}」。`, {
      accountId: account.id,
      cloudClientId: account.cloudClientId
    });
    return ok(account);
  } catch (error) {
    await logFailure({
      scope: "cloud-accounts",
      message: "绑定网盘账号失败。",
      error
    });
    return fail(error);
  }
}
