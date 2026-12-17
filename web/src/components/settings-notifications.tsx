import { useEffect, useRef, useState } from "react";
import { GripVertical, LoaderCircle, Plus, Save, Send, X } from "lucide-react";
import {
  createChannel,
  deleteChannel,
  getNotificationSettings,
  reorderChannels,
  testChannel,
  updateChannel,
  type NotificationChannel,
  type NotificationChannelDefinition,
  type NotificationSettings
} from "../api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";

interface ChannelDraft {
  id: number | null;
  kind: string;
  name: string;
  enabled: boolean;
  eventCodes: string[];
  config: Record<string, string>;
}

export function NotificationSettingsPanel() {
  const toast = useToast();
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [savedOrder, setSavedOrder] = useState<number[]>([]);
  const [draft, setDraft] = useState<ChannelDraft | null>(null);
  const [formError, setFormError] = useState("");
  const [pageError, setPageError] = useState("");
  const [pending, setPending] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NotificationChannel | null>(null);
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  async function load() {
    try {
      const result = await getNotificationSettings();
      setSettings(result);
      setChannels(result.channels ?? []);
      setSavedOrder((result.channels ?? []).map((channel) => channel.id));
    } catch (caught) {
      setPageError(caught instanceof Error ? caught.message : "通知设置加载失败。");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const definitions = settings?.definitions ?? [];
  const events = settings?.events ?? [];
  const groups = settings?.groups ?? [];
  const selectedDefinition = draft ? definitions.find((item) => item.kind === draft.kind) ?? null : null;
  const groupLabel = (id: string) => groups.find((group) => group.id === id)?.label ?? "";
  const orderDirty = channels.map((channel) => channel.id).join(",") !== savedOrder.join(",");

  function startCreate() {
    const definition = definitions[0];
    if (!definition) return;
    setFormError("");
    setDraft({
      id: null, kind: definition.kind, name: definition.label, enabled: true,
      eventCodes: [...definition.defaultEventCodes], config: {}
    });
  }

  function startEdit(channel: NotificationChannel) {
    setFormError("");
    setDraft({
      id: channel.id, kind: channel.kind, name: channel.name, enabled: channel.enabled,
      eventCodes: [...channel.eventCodes], config: {}
    });
  }

  function toggleEvent(code: string) {
    if (!draft) return;
    setDraft({
      ...draft,
      eventCodes: draft.eventCodes.includes(code)
        ? draft.eventCodes.filter((item) => item !== code)
        : [...draft.eventCodes, code]
    });
  }

  async function saveChannel() {
    if (!draft || !selectedDefinition) return;
    if (!draft.name.trim()) {
      setFormError("请填写渠道名称。");
      return;
    }
    const config: Record<string, string> = {};
    for (const field of selectedDefinition.configFields) {
      const value = draft.config[field.key]?.trim() ?? "";
      if (value) config[field.key] = value;
    }
    const missing = selectedDefinition.configFields.find((field) => field.required && !config[field.key]);
    if (draft.id === null && missing) {
      setFormError(`请填写${missing.label}。`);
      return;
    }
    setPending(true);
    setFormError("");
    try {
      const input = {
        name: draft.name.trim(),
        enabled: draft.enabled,
        eventCodes: draft.eventCodes,
        ...(draft.id === null ? { kind: draft.kind, config } : Object.keys(config).length ? { config } : {})
      };
      const saved = draft.id === null
        ? await createChannel(input as Parameters<typeof createChannel>[0])
        : await updateChannel(draft.id, input);
      if (draft.id === null) {
        setChannels((current) => [...current, saved]);
        setSavedOrder((current) => [...current, saved.id]);
        toast.success("通知渠道已添加");
      } else {
        setChannels((current) => current.map((item) => item.id === saved.id ? saved : item));
        toast.success("通知渠道已更新");
      }
      setDraft(null);
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : "通知渠道保存失败。");
    } finally {
      setPending(false);
    }
  }

  async function runTest() {
    if (!draft?.id) return;
    setTestingId(draft.id);
    setFormError("");
    try {
      await testChannel(draft.id);
      toast.success("测试消息已发送");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "测试失败。");
    } finally {
      setTestingId(null);
    }
  }

  async function removeChannel() {
    if (!deleteTarget) return;
    setPageError("");
    try {
      await deleteChannel(deleteTarget.id);
      setChannels((current) => current.filter((channel) => channel.id !== deleteTarget.id));
      setSavedOrder((current) => current.filter((id) => id !== deleteTarget.id));
      setDeleteTarget(null);
      toast.success("通知渠道已删除");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "删除通知渠道失败。");
    }
  }

  async function saveOrder() {
    if (!orderDirty || savingOrder) return;
    setSavingOrder(true);
    setPageError("");
    try {
      const ids = channels.map((channel) => channel.id);
      await reorderChannels(ids);
      setSavedOrder(ids);
      toast.success("通知渠道顺序已保存");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存通知渠道顺序失败。");
    } finally {
      setSavingOrder(false);
    }
  }

  function moveChannel(index: number) {
    if (draggedId === null) return;
    setChannels((current) => {
      const from = current.findIndex((channel) => channel.id === draggedId);
      if (from < 0 || from === index) return current;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      if (!moved) return current;
      next.splice(index, 0, moved);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="m-0 text-[15px] font-semibold">通知渠道</h2>
        <p className="mb-0 mt-1 text-xs text-ink-muted">设置消息发送渠道参数；系统消息默认保留，其他渠道按卡片管理。</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <article className="rounded-panel border border-line bg-surface-inset p-4">
          <div className="flex items-center gap-2">
            <span className="size-2 rounded-full bg-success" />
            <strong className="text-sm">系统消息</strong>
          </div>
          <p className="mb-0 mt-1 text-xs text-ink-muted">站内通知的默认渠道，始终可用且不能删除。</p>
        </article>
        {channels.map((channel, index) => (
          <article
            key={channel.id}
            className="rounded-panel border border-line bg-surface-inset p-4"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              moveChannel(index);
              setDraggedId(null);
            }}
          >
            <div className="flex items-start gap-2">
              <button
                type="button"
                className="mt-0.5 cursor-grab text-ink-muted"
                draggable={!savingOrder}
                title={`拖动排序 ${channel.name}`}
                onDragStart={(event) => {
                  setDraggedId(channel.id);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", String(channel.id));
                }}
                onDragEnd={() => setDraggedId(null)}
              >
                <GripVertical className="size-4" />
              </button>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => startEdit(channel)}>
                <span className="flex items-center gap-2">
                  <span className={`size-2 rounded-full ${channel.enabled ? "bg-success" : "border border-ink-muted"}`} />
                  <strong className="truncate text-sm">{channel.name}</strong>
                </span>
                <span className="mt-1 block truncate text-[11px] text-ink-muted">{channel.kind}</span>
                <Badge variant={channel.configured ? "info" : "warning"} className="mt-2">
                  {channel.configured ? "已配置" : "待配置"}
                </Badge>
              </button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`删除 ${channel.name}`}
                onClick={() => setDeleteTarget(channel)}
              >
                <X className="size-4" />
              </Button>
            </div>
          </article>
        ))}
      </div>
      {pageError ? <p className="m-0 text-xs text-danger">{pageError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={saveOrder} disabled={!orderDirty || savingOrder}>
          {savingOrder ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
          保存顺序
        </Button>
        <Button size="sm" onClick={startCreate} disabled={definitions.length === 0}>
          <Plus className="size-4" />
          添加渠道
        </Button>
      </div>

      <Dialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <div ref={dialogRef}>
            <DialogHeader>
              <DialogTitle>{draft?.id === null ? "添加通知渠道" : "编辑通知渠道"}</DialogTitle>
              <DialogDescription>每个渠道实例可以独立选择事件和启停状态。</DialogDescription>
            </DialogHeader>
            {draft && selectedDefinition ? (
              <div className="grid gap-3">
                <label className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                  <span>
                    <strong className="block text-[13px]">启用渠道</strong>
                    <span className="text-[11px] text-ink-muted">关闭后不再创建新的外部投递。</span>
                  </span>
                  <Switch checked={draft.enabled} onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })} />
                </label>
                <div className="flex flex-col gap-1.5">
                  <Label>渠道类型</Label>
                  <Select
                    value={draft.kind}
                    disabled={draft.id !== null}
                    onValueChange={(kind) => {
                      const definition = definitions.find((item) => item.kind === kind);
                      if (!definition) return;
                      setDraft({
                        ...draft, kind, name: definition.label,
                        eventCodes: [...definition.defaultEventCodes], config: {}
                      });
                    }}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {definitions.map((definition) => (
                        <SelectItem key={definition.kind} value={definition.kind}>{definition.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="text-[11px] text-ink-muted">{selectedDefinition.description}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>通知类型</Label>
                  <div className="grid max-h-48 gap-1 overflow-y-auto rounded-control border border-line bg-surface-inset p-2 sm:grid-cols-2">
                    {events.map((event) => (
                      <label key={event.code} className="flex items-start gap-2 rounded-control px-1.5 py-1 text-xs hover:bg-surface-hover">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={draft.eventCodes.includes(event.code)}
                          onChange={() => toggleEvent(event.code)}
                        />
                        <span className="min-w-0">
                          <strong className="block text-ink">{event.label}</strong>
                          <span className="block text-[10px] text-ink-muted">
                            {groupLabel(event.group)} · {event.description}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                  <span className="text-[11px] text-ink-muted">可多选；未选择任何类型时保留渠道但不发送外部消息。</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="notification-name">渠道名称</Label>
                  <Input
                    id="notification-name"
                    value={draft.name}
                    maxLength={80}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  />
                </div>
                {selectedDefinition.configFields.map((field) => (
                  <div className="flex flex-col gap-1.5" key={field.key}>
                    <Label htmlFor={`notification-${field.key}`}>{field.label}</Label>
                    <Input
                      id={`notification-${field.key}`}
                      type={field.type === "password" ? "password" : "text"}
                      value={draft.config[field.key] ?? ""}
                      placeholder={draft.id !== null ? "已保存，留空保持不变" : field.placeholder}
                      onChange={(event) => setDraft({ ...draft, config: { ...draft.config, [field.key]: event.target.value } })}
                    />
                    {field.help ? <span className="text-[11px] text-ink-muted">{field.help}</span> : null}
                  </div>
                ))}
                {formError ? <p className="m-0 text-xs text-danger">{formError}</p> : null}
              </div>
            ) : null}
            <DialogFooter>
              {draft?.id ? (
                <Button variant="ghost" onClick={runTest} disabled={pending || testingId !== null}>
                  {testingId !== null ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
                  发送测试
                </Button>
              ) : null}
              <Button variant="ghost" onClick={() => setDraft(null)} disabled={pending}>取消</Button>
              <Button variant="primary" onClick={saveChannel} disabled={pending || testingId !== null}>
                {pending ? <LoaderCircle className="size-4 animate-spin" /> : null}
                保存
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除通知渠道？</DialogTitle>
            <DialogDescription>
              {deleteTarget ? `将删除「${deleteTarget.name}」及其投递记录，已发送的消息不受影响。` : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button variant="danger" onClick={removeChannel}>删除渠道</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function notificationChannelDefinitions(settings: NotificationSettings | null): NotificationChannelDefinition[] {
  return settings?.definitions ?? [];
}
