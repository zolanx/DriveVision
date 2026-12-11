import { AppError } from "./errors";
import type {
  AccountAssignment,
  CloudAccountSnapshot,
  CloudClientId,
  TransferUnit
} from "./types";

export function planAccountAssignments(input: {
  accounts: CloudAccountSnapshot[];
  targetAccountId: number | null;
  units: TransferUnit[];
  cloudClientId?: CloudClientId;
  accountOrder?: number[];
}): AccountAssignment[] {
  const cloudClientId = input.cloudClientId ?? "quark";
  if (input.units.length === 0) {
    return [];
  }

  const cloudAccounts = input.accounts.filter(
    (account) =>
      account.cloudClientId === cloudClientId && account.status === "connected"
  );

  if (input.targetAccountId !== null) {
    const target = cloudAccounts.find(
      (account) => account.id === input.targetAccountId
    );
    if (!target) {
      throw new AppError(
        "NO_COMPATIBLE_CLOUD_ACCOUNT",
        "指定的网盘账号不可用或不存在。"
      );
    }
    const free = freeSpace(target);
    const requested = input.units.reduce((sum, unit) => sum + (unit.sizeBytes ?? 0), 0);
    if (free !== null && requested > free) {
      throw new AppError("QUOTA_EXCEEDED", "指定网盘账号空间不足。");
    }
    return [{ accountId: target.id, units: input.units }];
  }

  if (cloudAccounts.length === 0) {
    throw new AppError(
      "NO_COMPATIBLE_CLOUD_ACCOUNT",
      "没有已连接且兼容的网盘账号。"
    );
  }

  const totalBytes = input.units.reduce((sum, unit) => sum + (unit.sizeBytes ?? 0), 0);
  const ranked =
    input.accountOrder && input.accountOrder.length > 0
      ? sortByAccountOrder(cloudAccounts, input.accountOrder)
      : [...cloudAccounts].sort(
          (left, right) => (freeSpace(right) ?? 0) - (freeSpace(left) ?? 0)
        );
  const single =
    ranked.find((account) => {
      const free = freeSpace(account);
      return free !== null && free >= totalBytes;
    }) ?? ranked.find((account) => freeSpace(account) === null);
  if (single) {
    return [{ accountId: single.id, units: input.units }];
  }

  const remaining = new Map(ranked.map((account) => [account.id, freeSpace(account)]));
  const assignments = new Map<number, TransferUnit[]>();
  const unassigned: TransferUnit[] = [];

  for (const unit of [...input.units].sort((left, right) => (right.sizeBytes ?? 0) - (left.sizeBytes ?? 0))) {
    const size = unit.sizeBytes ?? 0;
    const selected = ranked.find((account) => {
      const free = remaining.get(account.id);
      return free === null || (free !== undefined && free >= size);
    });
    if (!selected) {
      unassigned.push(unit);
      continue;
    }
    const free = remaining.get(selected.id);
    if (free !== undefined && free !== null) {
      remaining.set(selected.id, free - size);
    } else if (free === null) {
      remaining.set(selected.id, null);
    }
    const assigned = assignments.get(selected.id) ?? [];
    assigned.push(unit);
    assignments.set(selected.id, assigned);
  }

  if (unassigned.length > 0) {
    throw new AppError("QUOTA_EXCEEDED", "全部可用网盘账号合计空间仍然不足。", {
      details: { unfinishedUnits: unassigned.length }
    });
  }

  return ranked.flatMap((account) => {
    const units = assignments.get(account.id);
    return units ? [{ accountId: account.id, units }] : [];
  });
}

function sortByAccountOrder<T extends { id: number }>(
  accounts: T[],
  accountOrder: number[]
): T[] {
  const rank = new Map(accountOrder.map((id, index) => [id, index]));
  return [...accounts].sort(
    (left, right) =>
      (rank.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(right.id) ?? Number.MAX_SAFE_INTEGER)
  );
}

function freeSpace(account: CloudAccountSnapshot): number | null {
  if (account.quotaTotal === null || account.quotaUsed === null) {
    return null;
  }
  return Math.max(0, account.quotaTotal - account.quotaUsed);
}
