"use client";

import {
  normalizeDriveOrder,
  type DriveOrder,
  type DriveOrderAccount,
  type CloudClientId
} from "@drivevision/core";
import { LoaderCircle, Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DriveOrderEditor } from "@/components/drive-order-editor";
import { useToast } from "@/components/toast";

export function DriveOrderSettings({
  accounts,
  clients = [],
  initialOrder
}: {
  accounts: DriveOrderAccount[];
  clients?: Array<{
    id: CloudClientId;
    name: string;
    mark: string;
    accent: string;
  }>;
  initialOrder: DriveOrder;
}) {
  const router = useRouter();
  const toast = useToast();
  const [order, setOrder] = useState(initialOrder);
  const [pending, setPending] = useState(false);
  const effectiveOrder = normalizeDriveOrder(order, accounts);

  async function save() {
    setPending(true);
    try {
      const response = await fetch("/api/cloud-clients/order", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ driveOrder: effectiveOrder })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: DriveOrder;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "顺序保存失败。");
        return;
      }
      setOrder(payload.data);
      toast.success("巡检顺序已保存，将用于未指定目标账号的订阅。");
      router.refresh();
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="accounts-section">
      <div className="accounts-section-head">
        <div>
          <h2>巡检顺序</h2>
          <p>
            客户端从上到下搜索；同一客户端内按账号顺序选择写入账号。指定目标账号的订阅不受此顺序影响。
          </p>
        </div>
      </div>
      <div className="drive-order-shell">
        <DriveOrderEditor
          accounts={accounts}
          clients={clients}
          value={effectiveOrder}
          onChange={setOrder}
          disabled={pending}
        />
        <div className="drive-order-savebar">
          <button
            className="button-secondary"
            type="button"
            disabled={pending}
            onClick={save}
          >
            {pending ? (
              <LoaderCircle className="spinner" size={15} />
            ) : (
              <Save size={15} />
            )}
            {pending ? "保存中" : "保存巡检顺序"}
          </button>
        </div>
      </div>
    </section>
  );
}
