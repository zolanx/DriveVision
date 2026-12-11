"use client";

import {
  ArrowUpRight,
  Cookie,
  KeyRound,
  Power,
  QrCode
} from "lucide-react";
import {
  getCloudClientDefinition,
  type CloudClientId
} from "@drivevision/core";
import type { CloudClientSummary } from "@/lib/cloud-accounts.server";

export function CloudClientCard({
  client,
  busy,
  openLabel = "登录",
  openAllowed,
  onOpen,
  onToggle
}: {
  client: CloudClientSummary;
  busy: boolean;
  openLabel?: string;
  openAllowed?: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  const methods = loginMethods(client.id);
  const canOpen = openAllowed ?? (client.enabled && client.available);
  return (
    <article
      className={`account-client-card${client.enabled ? "" : " is-disabled"}`}
    >
      <span className="account-client-top">
        <span
          className="account-drive-mark"
          style={{ background: client.accent }}
        >
          {client.mark}
        </span>
        <span className="account-client-copy">
          <strong>{client.name}</strong>
          <span>
            {!client.available
              ? "客户端待接入"
              : client.enabled
                ? `${client.accountCount} 个账号`
                : "已禁用"}
          </span>
        </span>
      </span>
      <span className="account-client-methods">
        {methods.map((method) => (
          <span className="account-method" key={method}>
            {method === "扫码" ? (
              <QrCode size={10} />
            ) : method === "Token" ? (
              <KeyRound size={10} />
            ) : (
              <Cookie size={10} />
            )}
            {method}
          </span>
        ))}
      </span>
      <span className="account-client-actions">
        <button
          className="account-client-toggle"
          type="button"
          role="switch"
          aria-checked={client.enabled}
          aria-label={`${client.enabled ? "禁用" : "启用"}${client.name}客户端`}
          disabled={busy || (!client.available && !client.enabled)}
          onClick={onToggle}
        >
          <Power size={12} />
          {client.enabled ? "禁用" : "启用"}
        </button>
        <button
          className="account-client-cta"
          type="button"
          disabled={!canOpen}
          onClick={onOpen}
        >
          {canOpen ? (
            <>
              {openLabel}
              <ArrowUpRight size={12} />
            </>
          ) : client.available ? (
            "未启用"
          ) : (
            "待接入"
          )}
        </button>
      </span>
    </article>
  );
}

function loginMethods(
  cloudClientId: CloudClientId
): Array<"扫码" | "Cookie" | "Token"> {
  return getCloudClientDefinition(cloudClientId).loginMethods.flatMap(
    (method) => {
      if (method === "qr") {
        return ["扫码"];
      }
      if (method === "cookie") {
        return ["Cookie"];
      }
      if (method === "token" || method === "sson") {
        return ["Token"];
      }
      return [];
    }
  );
}
