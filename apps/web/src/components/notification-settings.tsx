"use client";

import {
  Bell,
  GripVertical,
  LoaderCircle,
  Plus,
  Save,
  Send,
  X
} from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MultiSelectMenu } from "@/components/multi-select-menu";
import { useToast } from "@/components/toast";
import type {
  NotificationChannelView,
  NotificationSettingsView
} from "@/lib/notifications.server";

interface ChannelForm {
  id: number | null;
  kind: string;
  name: string;
  enabled: boolean;
  eventCodes: string[];
  config: Record<string, string>;
}

export function NotificationSettings({
  initial
}: {
  initial: NotificationSettingsView;
}) {
  const toast = useToast();
  const [channels, setChannels] = useState(initial.channels);
  const [savedOrder, setSavedOrder] = useState(
    initial.channels.map((channel) => channel.id)
  );
  const [form, setForm] = useState<ChannelForm | null>(null);
  const [systemDetailsOpen, setSystemDetailsOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<NotificationChannelView | null>(null);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [pageError, setPageError] = useState("");
  const [formError, setFormError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);

  const definitions = initial.definitions;
  const selectedDefinition = form
    ? definitions.find((definition) => definition.kind === form.kind) ?? null
    : null;
  const eventGroupLabels = new Map(
    initial.groups.map((group) => [group.id, group.label])
  );
  const eventOptions = initial.events.map((event) => ({
    value: event.code,
    label: event.label,
    description: [
      eventGroupLabels.get(event.group),
      event.description
    ]
      .filter(Boolean)
      .join(" · ")
  }));
  const dialogOpen = form !== null || systemDetailsOpen;
  const orderDirty =
    channels.length !== savedOrder.length ||
    channels.some((channel, index) => channel.id !== savedOrder[index]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (dialogOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = previousOverflow;
      };
    }
    if (dialog.open) {
      dialog.close();
    }
  }, [dialogOpen]);

  function closeDialog() {
    setForm(null);
    setSystemDetailsOpen(false);
    setFormError("");
  }

  function startCreate() {
    const definition = definitions[0];
    if (!definition) {
      setPageError("当前没有可用的通知渠道适配器。");
      return;
    }
    setSystemDetailsOpen(false);
    setPageError("");
    setFormError("");
    setForm({
      id: null,
      kind: definition.kind,
      name: definition.label,
      enabled: true,
      eventCodes: [...definition.defaultEventCodes],
      config: {}
    });
  }

  function startEdit(channel: NotificationChannelView) {
    setSystemDetailsOpen(false);
    setPageError("");
    setFormError("");
    setForm({
      id: channel.id,
      kind: channel.kind,
      name: channel.name,
      enabled: channel.enabled,
      eventCodes: [...channel.eventCodes],
      config: {}
    });
  }

  function openSystemDetails() {
    setForm(null);
    setFormError("");
    setSystemDetailsOpen(true);
  }

  function changeKind(kind: string) {
    const definition = definitions.find((item) => item.kind === kind);
    if (!definition || !form) {
      return;
    }
    setForm({
      ...form,
      kind,
      name: definition.label,
      eventCodes: [...definition.defaultEventCodes],
      config: {}
    });
    setFormError("");
  }

  async function saveChannel() {
    if (!form || !selectedDefinition) {
      return;
    }
    if (!form.name.trim()) {
      setFormError("请填写渠道名称。");
      return;
    }
    const config: Record<string, string> = {};
    for (const field of selectedDefinition.configFields) {
      const value = form.config[field.key]?.trim() ?? "";
      if (value) {
        config[field.key] = value;
      }
    }
    const hasConfigInput = Object.keys(config).length > 0;
    if (form.id === null || hasConfigInput) {
      const missing = selectedDefinition.configFields.find(
        (field) => field.required && !config[field.key]
      );
      if (missing) {
        setFormError(`请填写${missing.label}。`);
        return;
      }
    }
    const body: Record<string, unknown> = {
      name: form.name,
      enabled: form.enabled,
      eventCodes: form.eventCodes
    };
    if (form.id === null) {
      body.kind = form.kind;
      body.config = config;
    } else if (hasConfigInput) {
      body.config = config;
    }

    setPending(true);
    setFormError("");
    setPageError("");
    try {
      const response = await fetch(
        form.id === null
          ? "/api/settings/notifications/channels"
          : `/api/settings/notifications/channels/${form.id}`,
        {
          method: form.id === null ? "POST" : "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: NotificationChannelView;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setFormError(payload.error?.message ?? "保存通知渠道失败。");
        return;
      }
      const savedChannel = payload.data;
      setChannels((current) =>
        form.id === null
          ? [...current, savedChannel]
          : current.map((channel) =>
              channel.id === savedChannel.id ? savedChannel : channel
            )
      );
      if (form.id === null) {
        setSavedOrder((current) => [...current, savedChannel.id]);
      }
      toast.success(form.id === null ? "通知渠道已添加。" : "通知渠道已更新。");
      closeDialog();
    } catch {
      setFormError("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  async function testChannel() {
    if (!form || form.id === null) {
      return;
    }
    setTestingId(form.id);
    setFormError("");
    try {
      const response = await fetch(
        `/api/settings/notifications/channels/${form.id}/test`,
        { method: "POST" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { latencyMs: number };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(`测试失败：${payload.error?.message ?? "发送失败。"}`);
        return;
      }
      toast.success(`测试消息已发送，耗时 ${payload.data.latencyMs} ms。`);
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setTestingId(null);
    }
  }

  async function deleteChannel() {
    if (!deleteTarget) {
      return;
    }
    setPageError("");
    try {
      const response = await fetch(
        `/api/settings/notifications/channels/${deleteTarget.id}`,
        { method: "DELETE" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "删除通知渠道失败。");
        return;
      }
      setChannels((current) =>
        current.filter((channel) => channel.id !== deleteTarget.id)
      );
      setSavedOrder((current) =>
        current.filter((id) => id !== deleteTarget.id)
      );
      toast.success("通知渠道已删除。");
      setDeleteTarget(null);
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    }
  }

  async function saveOrder() {
    if (!orderDirty || savingOrder) {
      return;
    }
    setSavingOrder(true);
    setPageError("");
    try {
      const channelIds = channels.map((channel) => channel.id);
      const response = await fetch(
        "/api/settings/notifications/channels/order",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channelIds })
        }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "保存通知渠道顺序失败。");
        return;
      }
      setSavedOrder(channelIds);
      toast.success("通知渠道顺序已保存。");
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setSavingOrder(false);
    }
  }

  function startDragging(
    event: DragEvent<HTMLElement>,
    channel: NotificationChannelView
  ) {
    setDraggedId(channel.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(channel.id));
    const card = event.currentTarget.closest<HTMLElement>(
      ".notification-channel-card"
    );
    if (card) {
      const rect = card.getBoundingClientRect();
      event.dataTransfer.setDragImage(
        card,
        event.clientX - rect.left,
        event.clientY - rect.top
      );
    }
  }

  function dragOver(event: DragEvent<HTMLElement>, index: number) {
    if (draggedId === null) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setChannels((current) => {
      const fromIndex = current.findIndex(
        (channel) => channel.id === draggedId
      );
      if (fromIndex < 0 || fromIndex === index) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) {
        return current;
      }
      next.splice(index, 0, moved);
      return next;
    });
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDraggedId(null);
  }

  function stopDragging() {
    setDraggedId(null);
  }

  return (
    <div
      className="notification-settings"
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          event.target instanceof HTMLInputElement &&
          form &&
          !pending
        ) {
          event.preventDefault();
          void saveChannel();
        }
      }}
    >
      <div className="settings-section-head">
        <div>
          <h2>通知渠道</h2>
          <p>设置消息发送渠道参数；系统消息默认保留，其他渠道按卡片管理。</p>
        </div>
      </div>

      <div
        className="notification-channel-grid"
        role="list"
        aria-label="通知渠道卡片"
      >
        <article
          className="notification-channel-card is-system"
          role="listitem"
        >
          <button
            type="button"
            className="notification-channel-card-main"
            onClick={openSystemDetails}
            aria-haspopup="dialog"
          >
            <span className="notification-channel-card-head">
              <span
                className="notification-channel-status is-on"
                aria-hidden="true"
              />
              <strong className="notification-channel-name">系统消息</strong>
            </span>
            <span className="notification-channel-description">
              系统内部通知渠道。
            </span>
          </button>
        </article>

        {channels.map((channel, index) => (
          <article
            className={`notification-channel-card${
              draggedId === channel.id ? " is-dragging" : ""
            }`}
            role="listitem"
            key={channel.id}
            onDragOver={(event) => dragOver(event, index)}
            onDrop={drop}
            onDragEnd={stopDragging}
          >
            <button
              type="button"
              className="notification-channel-card-main"
              onClick={() => startEdit(channel)}
              aria-haspopup="dialog"
              aria-label={`编辑 ${channel.name}`}
            >
              <span className="notification-channel-card-head">
                <span
                  className={`notification-channel-status${
                    channel.enabled ? " is-on" : ""
                  }`}
                  aria-hidden="true"
                />
                <strong className="notification-channel-name">
                  {channel.name}
                </strong>
              </span>
              <span className="notification-channel-badges">
                <span
                  className={`badge ${
                    channel.configured ? "badge-info" : "badge-warning"
                  }`}
                >
                  {channel.configured ? "已配置" : "待配置"}
                </span>
              </span>
            </button>
            <div className="notification-channel-card-tools">
              <button
                type="button"
                className="notification-channel-drag"
                title={`拖动排序 ${channel.name}`}
                aria-label={`拖动排序 ${channel.name}`}
                draggable={!savingOrder}
                disabled={savingOrder}
                onDragStart={(event) => startDragging(event, channel)}
              >
                <GripVertical size={16} />
              </button>
              <button
                type="button"
                className="notification-card-icon-button is-danger"
                title={`删除 ${channel.name}`}
                aria-label={`删除 ${channel.name}`}
                onClick={() => {
                  setPageError("");
                  setDeleteTarget(channel);
                }}
              >
                <X size={16} />
              </button>
            </div>
          </article>
        ))}
      </div>

      {pageError ? <div className="error-box">{pageError}</div> : null}

      <div className="notification-channel-footer">
        <button
          type="button"
          className="button"
          onClick={() => void saveOrder()}
          disabled={!orderDirty || savingOrder}
        >
          {savingOrder ? (
            <LoaderCircle className="spinner" size={15} />
          ) : (
            <Save size={15} />
          )}
          {savingOrder ? "保存中" : "保存"}
        </button>
        <button
          type="button"
          className="button-secondary notification-channel-add-button icon-only-button"
          onClick={startCreate}
          disabled={definitions.length === 0}
          title="添加渠道"
          aria-label="添加渠道"
        >
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>

      <dialog
        ref={dialogRef}
        className="notification-channel-dialog"
        aria-labelledby="notification-channel-dialog-title"
        onClose={closeDialog}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            closeDialog();
          }
        }}
      >
        {systemDetailsOpen ? (
          <div className="notification-channel-dialog-shell">
            <header className="notification-channel-dialog-head">
              <div>
                <h2 id="notification-channel-dialog-title">系统消息</h2>
                <p>站内通知的默认渠道。</p>
              </div>
              <button
                type="button"
                className="icon-button"
                title="关闭"
                aria-label="关闭系统消息弹窗"
                onClick={closeDialog}
              >
                <X size={16} />
              </button>
            </header>
            <div className="notification-channel-dialog-body">
              <div className="notification-system-summary">
                <span className="notification-system-summary-icon">
                  <Bell size={18} />
                </span>
                <div>
                  <strong>系统消息始终可用</strong>
                  <p>
                    巡检、订阅、账号、任务和调度结果都会写入站内通知中心。
                    系统消息卡片固定展示，不能删除。
                  </p>
                </div>
              </div>
              <div className="settings-note">
                <strong>系统消息无法移除</strong>
                <p>
                  系统消息是固定默认渠道，用于接收全部站内通知；通知记录可在
                  “通知”页查看或清除。
                </p>
              </div>
            </div>
            <div className="notification-channel-dialog-actions">
              <button type="button" className="button" onClick={closeDialog}>
                关闭
              </button>
            </div>
          </div>
        ) : form && selectedDefinition ? (
          <div className="notification-channel-dialog-shell">
            <header className="notification-channel-dialog-head">
              <div>
                <h2 id="notification-channel-dialog-title">
                  {form.id === null ? "添加通知渠道" : "编辑通知渠道"}
                </h2>
                <p>每个渠道实例可以独立选择事件和启停状态。</p>
              </div>
              <button
                type="button"
                className="icon-button"
                title="关闭"
                aria-label="关闭通知渠道弹窗"
                onClick={closeDialog}
              >
                <X size={16} />
              </button>
            </header>

            <div className="notification-channel-dialog-body">
              <div className="settings-grid">
                <div className="field full">
                  <label className="notification-channel-enable">
                    <span className="notification-channel-enable-copy">
                      <strong>启用渠道</strong>
                      <span>
                        {form.enabled
                          ? "已启用，保存后按所选通知类型发送。"
                          : "已停用，保存后不再创建新的外部投递。"}
                      </span>
                    </span>
                    <span className="notification-channel-switch">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={form.enabled}
                        aria-label="启用渠道"
                        onChange={(event) =>
                          setForm({ ...form, enabled: event.target.checked })
                        }
                      />
                      <span
                        className="notification-channel-switch-track"
                        aria-hidden="true"
                      />
                    </span>
                  </label>
                </div>
                <div className="field full">
                  <label htmlFor="notification-channel-kind">渠道类型</label>
                  <select
                    id="notification-channel-kind"
                    value={form.kind}
                    onChange={(event) => changeKind(event.target.value)}
                    disabled={form.id !== null}
                  >
                    {definitions.map((definition) => (
                      <option value={definition.kind} key={definition.kind}>
                        {definition.label}
                      </option>
                    ))}
                  </select>
                  <span className="field-hint">
                    {selectedDefinition.description}
                  </span>
                </div>
                <div className="field full">
                  <label htmlFor="notification-channel-events">通知类型</label>
                  <MultiSelectMenu
                    id="notification-channel-events"
                    values={form.eventCodes}
                    onChange={(eventCodes) => {
                      setForm({ ...form, eventCodes });
                      setFormError("");
                    }}
                    options={eventOptions}
                    unlimitedLabel="不接收通知"
                    unlimitedDescription="不发送外部消息"
                    ariaLabel="选择通知类型"
                    showOrder={false}
                    portalContainerRef={dialogRef}
                    ariaDescribedBy="notification-channel-events-hint"
                  />
                  <span
                    className="field-hint"
                    id="notification-channel-events-hint"
                  >
                    可多选；未选择任何类型时保留渠道但不发送外部消息。
                  </span>
                </div>
                <div className="field full">
                  <label htmlFor="notification-channel-name">渠道名称</label>
                  <input
                    id="notification-channel-name"
                    value={form.name}
                    onChange={(event) => {
                      setForm({ ...form, name: event.target.value });
                      setFormError("");
                    }}
                    maxLength={80}
                    required
                  />
                </div>
                {selectedDefinition.configFields.map((field) => (
                  <div className="field full" key={field.key}>
                    <label htmlFor={`notification-config-${field.key}`}>
                      {field.label}
                    </label>
                    <input
                      id={`notification-config-${field.key}`}
                      type={field.type === "password" ? "password" : "text"}
                      value={form.config[field.key] ?? ""}
                      onChange={(event) => {
                        setForm({
                          ...form,
                          config: {
                            ...form.config,
                            [field.key]: event.target.value
                          }
                        });
                        setFormError("");
                      }}
                      placeholder={
                        form.id !== null
                          ? "已保存，留空保持不变"
                          : field.placeholder
                      }
                      autoComplete="new-password"
                      required={form.id === null && field.required}
                    />
                    {field.help ? (
                      <span className="field-hint">{field.help}</span>
                    ) : null}
                  </div>
                ))}
              </div>

              {formError ? (
                <div className="error-box" role="alert">
                  {formError}
                </div>
              ) : null}
            </div>

            <div className="notification-channel-dialog-actions">
              <button
                className="button"
                type="button"
                onClick={() => void saveChannel()}
                disabled={pending || testingId !== null}
              >
                {pending ? (
                  <LoaderCircle className="spinner" size={15} />
                ) : (
                  <Save size={15} />
                )}
                {pending ? "保存中" : "保存"}
              </button>
              <div className="notification-channel-dialog-actions-right">
                {form.id !== null ? (
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => void testChannel()}
                    disabled={pending || testingId !== null}
                  >
                    {testingId !== null ? (
                      <LoaderCircle className="spinner" size={14} />
                    ) : (
                      <Send size={14} />
                    )}
                    {testingId !== null ? "发送中" : "发送测试"}
                  </button>
                ) : null}
                <button
                  className="button-secondary"
                  type="button"
                  onClick={closeDialog}
                  disabled={pending}
                >
                  取消
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        title="删除通知渠道？"
        description={
          deleteTarget
            ? `将删除「${deleteTarget.name}」及其投递记录，已发送的消息不受影响。`
            : ""
        }
        confirmLabel="删除渠道"
        cancelLabel="取消"
        destructive
        onConfirm={deleteChannel}
      />
    </div>
  );
}
