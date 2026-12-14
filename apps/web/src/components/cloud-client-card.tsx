"use client";

import { Cookie, KeyRound, QrCode } from "lucide-react";
import type { CloudClientSummary } from "@/lib/cloud-accounts.server";

export function CloudClientCard({
  client,
  onOpen
}: {
  client: CloudClientSummary;
  onOpen: () => void;
}) {
  const methods = loginMethods(client.loginMethods);
  const canOpen = client.enabled && client.available;
  const status = !client.available
    ? "客户端待接入"
    : client.enabled
      ? `${client.accountCount} 个账号`
      : "请在插件页启用";
  return (
    <button
      className="account-client-card"
      type="button"
      disabled={!canOpen}
      aria-label={canOpen ? `登录 ${client.name}` : `${client.name}：${status}`}
      onClick={onOpen}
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
          <span>{status}</span>
        </span>
      </span>
      <span className="account-client-methods">
        {methods.map((method) => (
          <span className="account-method" key={method}>
            {method === "扫码" ? (
              <QrCode size={10} />
            ) : method === "Token" || method === "SSON" ? (
              <KeyRound size={10} />
            ) : (
              <Cookie size={10} />
            )}
            {method}
          </span>
        ))}
      </span>
    </button>
  );
}

function loginMethods(
  methods: CloudClientSummary["loginMethods"]
): Array<"扫码" | "Cookie" | "Token" | "SSON"> {
  return methods.flatMap((method) => {
    if (method === "qr") {
      return ["扫码"];
    }
    if (method === "cookie") {
      return ["Cookie"];
    }
    if (method === "sson") {
      return ["SSON"];
    }
    if (method === "token") {
      return ["Token"];
    }
    return [];
  });
}
