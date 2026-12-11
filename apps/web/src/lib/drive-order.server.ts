import "server-only";
import { z } from "zod";
import {
  AppError,
  isCloudClientId,
  normalizeDriveOrder,
  type CloudClientId,
  type DriveOrder,
  type DriveOrderAccount
} from "@drivevision/core";
import { query, queryOne } from "./db.server";

const cloudClientSchema = z
  .string()
  .refine(isCloudClientId, "包含不支持的网盘客户端。")
  .transform((value) => value as CloudClientId);

export const driveOrderSchema = z
  .object({
    cloudClientOrder: z.array(cloudClientSchema).max(100),
    accountOrder: z.array(z.number().int().positive()).max(1_000)
  })
  .superRefine((value, context) => {
    if (
      new Set(value.cloudClientOrder).size !== value.cloudClientOrder.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["cloudClientOrder"],
        message: "网盘客户端顺序不能重复。"
      });
    }
    if (new Set(value.accountOrder).size !== value.accountOrder.length) {
      context.addIssue({
        code: "custom",
        path: ["accountOrder"],
        message: "账号顺序不能重复。"
      });
    }
  });

export async function readGlobalDriveOrder(
  accounts: DriveOrderAccount[]
): Promise<DriveOrder> {
  const row = await queryOne<{ value_json: unknown }>(
    "select value_json from app_setting where key = 'driveOrder'"
  );
  return normalizeDriveOrder(row?.value_json ?? null, accounts);
}

export async function saveGlobalDriveOrder(
  input: unknown,
  accounts: DriveOrderAccount[]
): Promise<DriveOrder> {
  const parsed = driveOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "网盘客户端顺序不合法。",
      { details: parsed.error.flatten() }
    );
  }
  const normalized = normalizeDriveOrder(parsed.data, accounts);
  await query(
    `insert into app_setting (key, value_json) values ('driveOrder', $1::jsonb)
     on conflict (key) do update set value_json = excluded.value_json`,
    [JSON.stringify(normalized)]
  );
  return normalized;
}

export function normalizeStoredDriveOrder(
  value: unknown,
  accounts: DriveOrderAccount[]
): DriveOrder {
  return normalizeDriveOrder(value, accounts);
}

export function parseSubscriptionDriveOrder(
  value: unknown,
  accounts: DriveOrderAccount[]
): DriveOrder | null {
  if (value === null || value === undefined) {
    return null;
  }
  return normalizeDriveOrder(value, accounts);
}
