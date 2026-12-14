"use client";

import {
  groupAccountsByDriveOrder,
  normalizeDriveOrder,
  orderAccountsByDriveOrder,
  type DriveOrder,
  type DriveOrderAccount,
  type CloudClientId
} from "@drivevision/core";
import {
  ChevronDown,
  ChevronUp,
  GripVertical
} from "lucide-react";

export function DriveOrderEditor({
  accounts,
  clients = [],
  value,
  onChange,
  disabled = false,
  compact = false
}: {
  accounts: DriveOrderAccount[];
  clients?: Array<{
    id: CloudClientId;
    name: string;
    mark: string;
    accent: string;
  }>;
  value: DriveOrder;
  onChange: (value: DriveOrder) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const groups = groupAccountsByDriveOrder(accounts, value);
  const clientsById = new Map(clients.map((client) => [client.id, client]));
  if (groups.length === 0) {
    return (
      <div className="drive-order-empty">
        登录网盘账号后可调整巡检顺序。
      </div>
    );
  }

  function moveCloudClient(
    cloudClientId: DriveOrder["cloudClientOrder"][number],
    offset: -1 | 1
  ) {
    const cloudClientIds = groups.map((group) => group.cloudClientId);
    const index = cloudClientIds.indexOf(cloudClientId);
    const nextIndex = index + offset;
    if (index < 0 || nextIndex < 0 || nextIndex >= cloudClientIds.length) {
      return;
    }
    [cloudClientIds[index], cloudClientIds[nextIndex]] = [
      cloudClientIds[nextIndex]!,
      cloudClientIds[index]!
    ];
    onChange(
      normalizeDriveOrder(
        { ...value, cloudClientOrder: cloudClientIds },
        accounts
      )
    );
  }

  function moveAccount(accountId: number, offset: -1 | 1) {
    const accountIds = orderAccountsByDriveOrder(accounts, value).map(
      (account) => account.id
    );
    const index = accountIds.indexOf(accountId);
    const nextIndex = index + offset;
    if (index < 0 || nextIndex < 0 || nextIndex >= accountIds.length) {
      return;
    }
    [accountIds[index], accountIds[nextIndex]] = [
      accountIds[nextIndex]!,
      accountIds[index]!
    ];
    onChange(normalizeDriveOrder({ ...value, accountOrder: accountIds }, accounts));
  }

  return (
    <div className={`drive-order-editor${compact ? " is-compact" : ""}`}>
      <div className="drive-order-groups">
        {groups.map((group, groupIndex) => {
          const definition =
            clientsById.get(group.cloudClientId) ??
            fallbackClient(group.cloudClientId);
          return (
            <article className="drive-order-group" key={group.cloudClientId}>
              <header className="drive-order-group-head">
                <span
                  className="account-drive-mark"
                  style={{ background: definition.accent }}
                >
                  {definition.mark}
                </span>
                <span className="drive-order-client">
                  <strong>{definition.name}</strong>
                  <small>{group.accounts.length} 个账号</small>
                </span>
                <span className="drive-order-buttons">
                  <button
                    type="button"
                    className="drive-order-move"
                    aria-label={`上移${definition.name}`}
                    title="上移客户端"
                    disabled={disabled || groupIndex === 0}
                    onClick={() => moveCloudClient(group.cloudClientId, -1)}
                  >
                    <ChevronUp size={14} />
                  </button>
                  <button
                    type="button"
                    className="drive-order-move"
                    aria-label={`下移${definition.name}`}
                    title="下移客户端"
                    disabled={disabled || groupIndex === groups.length - 1}
                    onClick={() => moveCloudClient(group.cloudClientId, 1)}
                  >
                    <ChevronDown size={14} />
                  </button>
                </span>
              </header>
              <div className="drive-order-accounts">
                {group.accounts.map((account, accountIndex) => (
                  <div className="drive-order-account" key={account.id}>
                    <GripVertical
                      className="drive-order-grip"
                      size={14}
                      aria-hidden="true"
                    />
                    <span className="drive-order-account-name" title={account.displayName}>
                      {accountIndex + 1}. {account.displayName}
                    </span>
                    <span className="drive-order-buttons">
                      <button
                        type="button"
                        className="drive-order-move"
                        aria-label={`上移账号${account.displayName}`}
                        title="上移账号"
                        disabled={disabled || accountIndex === 0}
                        onClick={() => moveAccount(account.id, -1)}
                      >
                        <ChevronUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="drive-order-move"
                        aria-label={`下移账号${account.displayName}`}
                        title="下移账号"
                        disabled={disabled || accountIndex === group.accounts.length - 1}
                        onClick={() => moveAccount(account.id, 1)}
                      >
                        <ChevronDown size={13} />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function fallbackClient(cloudClientId: CloudClientId) {
  return {
    id: cloudClientId,
    name: cloudClientId,
    mark: cloudClientId.slice(0, 2).toUpperCase(),
    accent: "#64748b"
  };
}
