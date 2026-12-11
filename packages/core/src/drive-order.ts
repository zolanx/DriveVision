import { CLOUD_CLIENT_IDS } from "./cloud-clients";
import type { CloudClientId } from "./types";

export interface DriveOrderAccount {
  id: number;
  cloudClientId: CloudClientId;
  displayName: string;
}

export interface DriveOrder {
  cloudClientOrder: CloudClientId[];
  accountOrder: number[];
}

export interface DriveOrderGroup {
  cloudClientId: CloudClientId;
  accounts: DriveOrderAccount[];
}

export function normalizeDriveOrder(
  value: unknown,
  accounts: DriveOrderAccount[]
): DriveOrder {
  const input = isRecord(value) ? value : {};
  const requestedCloudClients = stringArray(input.cloudClientOrder).filter(
    isCloudClientId
  );
  const requestedAccountIds = numberArray(input.accountOrder).filter(
    (id) => Number.isInteger(id) && id > 0
  );
  const naturalAccounts = uniqueAccounts(accounts);
  const naturalCloudClients = unique(
    naturalAccounts.map((account) => account.cloudClientId)
  );
  const cloudClientOrder = unique([
    ...requestedCloudClients,
    ...naturalCloudClients,
    ...CLOUD_CLIENT_IDS
  ]);
  const accountRank = new Map(
    unique(requestedAccountIds).map((id, index) => [id, index])
  );
  const naturalRank = new Map(
    naturalAccounts.map((account, index) => [account.id, index])
  );
  const accountOrder = cloudClientOrder.flatMap((cloudClientId) =>
    naturalAccounts
      .filter((account) => account.cloudClientId === cloudClientId)
      .sort(
        (left, right) =>
          (accountRank.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
            (accountRank.get(right.id) ?? Number.MAX_SAFE_INTEGER) ||
          (naturalRank.get(left.id) ?? 0) - (naturalRank.get(right.id) ?? 0)
      )
      .map((account) => account.id)
  );
  return { cloudClientOrder, accountOrder };
}

export function groupAccountsByDriveOrder(
  accounts: DriveOrderAccount[],
  order: DriveOrder
): DriveOrderGroup[] {
  const normalized = normalizeDriveOrder(order, accounts);
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const groups: DriveOrderGroup[] = [];
  for (const cloudClientId of normalized.cloudClientOrder) {
    const clientAccounts = normalized.accountOrder
      .map((id) => byId.get(id))
      .filter(
        (account): account is DriveOrderAccount =>
          account !== undefined && account.cloudClientId === cloudClientId
      );
    if (clientAccounts.length > 0) {
      groups.push({ cloudClientId, accounts: clientAccounts });
    }
  }
  return groups;
}

export function orderAccountsByDriveOrder<T extends DriveOrderAccount>(
  accounts: T[],
  order: DriveOrder
): T[] {
  const normalized = normalizeDriveOrder(order, accounts);
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return normalized.accountOrder
    .map((id) => byId.get(id))
    .filter((account): account is T => account !== undefined);
}

export function orderSearchCloudClients(
  cloudClientIds: Iterable<CloudClientId>,
  order: DriveOrder
): CloudClientId[] {
  const available = new Set(cloudClientIds);
  return unique([
    ...order.cloudClientOrder.filter((cloudClientId) =>
      available.has(cloudClientId)
    ),
    ...CLOUD_CLIENT_IDS.filter((cloudClientId) =>
      available.has(cloudClientId)
    ),
    ...available
  ]);
}

function uniqueAccounts(accounts: DriveOrderAccount[]): DriveOrderAccount[] {
  const seen = new Set<number>();
  return accounts.filter((account) => {
    if (seen.has(account.id)) {
      return false;
    }
    seen.add(account.id);
    return true;
  });
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function numberArray(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number")
    : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCloudClientId(value: string): value is CloudClientId {
  return (CLOUD_CLIENT_IDS as readonly string[]).includes(value);
}
