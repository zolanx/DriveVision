import { useEffect, useState } from "react";
import { Bell, ChevronRight, EllipsisVertical, GripVertical, LoaderCircle, Plus, Save, Send, X } from "lucide-react";
import {
  createNotificationInstance,
  deleteChannel,
  getNotificationSettings,
  reorderChannels,
  testChannel,
  updateChannel,
  type NotificationChannel,
  type NotificationChannelDefinition,
  type NotificationSettings
} from "../api";
import { Card } from "@/components/ui/card";
import { PluginIcon } from "@/components/plugin-icon";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";

const channelCardClass = "relative min-w-0 max-w-[310px] overflow-hidden rounded-[16px] bg-linear-to-br from-success/10 via-surface to-surface focus-within:border-line-strong";
const channelIconClass = "grid size-10 shrink-0 place-items-center rounded-xl border border-line bg-surface";
const channelFooterClass = "flex h-[38px] items-center gap-2 border-t border-line bg-surface-inset px-4 text-xs";

interface ChannelDraft {
  id: number;
  configured: boolean;
  capabilityId?: string;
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
  const [drag, setDrag] = useState<{ id: number; slot: number } | null>(null);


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
  const selectedDefinition = draft ? definitionFor(draft) : undefined;
  const configFields = selectedDefinition?.configFields ?? [];
  const availableDefinitions = definitions.filter((item) => item.available);
  const groupLabel = (id: string) => groups.find((group) => group.id === id)?.label ?? "";
  const orderDirty = channels.map((channel) => channel.id).join(",") !== savedOrder.join(",");

  function definitionFor(channel: { kind: string; capabilityId?: string }) {
    return definitions.find((item) => item.kind === channel.kind && (!channel.capabilityId || item.capabilityId === channel.capabilityId));
  }

  async function addInstance(definition: NotificationChannelDefinition) {
    if (pending) return;
    setPending(true);
    setPageError("");
    try {
      const saved = await createNotificationInstance(definition);
      setChannels((current) => [...current, saved]);
      setSavedOrder((current) => [...current, saved.id]);
      toast.success("通知实例已添加");
    } catch (caught) {
      setPageError(caught instanceof Error ? caught.message : "添加通知实例失败。");
      void load();
    } finally {
      setPending(false);
    }
  }

  function startEdit(channel: NotificationChannel) {
    setFormError("");
    setDraft({
      id: channel.id, configured: channel.configured, capabilityId: channel.capabilityId, kind: channel.kind, name: channel.name, enabled: channel.enabled,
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
    if (!draft) return;
    if (!draft.name.trim()) {
      setFormError("请填写渠道名称。");
      return;
    }
    const config: Record<string, string> = {};
    for (const field of configFields) {
      const value = draft.config[field.key]?.trim() ?? "";
      if (value) config[field.key] = value;
    }
    const missing = configFields.find((field) => field.required && !config[field.key]);
    if (!draft.configured && missing) {
      setFormError(`请填写${missing.label}。`);
      return;
    }
    setPending(true);
    setFormError("");
    try {
      const saved = await updateChannel(draft.id, { name: draft.name.trim(), enabled: draft.enabled, eventCodes: draft.eventCodes, config });
      setChannels((current) => current.map((item) => item.id === saved.id ? saved : item));
      toast.success("通知渠道已更新");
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

  const previewOrder = channels.map((channel) => channel.id);
  if (drag && previewOrder.includes(drag.id)) {
    previewOrder.splice(previewOrder.indexOf(drag.id), 1);
    previewOrder.splice(drag.slot, 0, drag.id);
  }

  function moveChannel(id: number, index: number) {
    setChannels((current) => {
      const from = current.findIndex((channel) => channel.id === id);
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
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,310px),1fr))] gap-3">
        <Card className={channelCardClass}>
          <div className="flex h-[68px] items-center gap-3 px-4">
            <span className={channelIconClass}><Bell className="size-5 text-success" /></span>
            <div>
              <strong className="block text-sm">系统消息</strong>
              <span className="text-xs text-ink-muted">站内通知</span>
            </div>
          </div>
          <div className={channelFooterClass}>
            <span className="size-2 rounded-full bg-success ring-2 ring-success/20" />
            始终启用
          </div>
        </Card>
        {channels.map((channel, index) => {
          const slot = drag ? previewOrder.indexOf(channel.id) : index;
          const placeholder = drag?.id === channel.id;
          const pluginName = definitionFor(channel)?.label ?? channel.kind;
          return (
            <Card
              key={channel.id}
              data-channel-card
              className={placeholder ? `${channelCardClass} border-dashed border-line-strong` : channelCardClass}
              style={{ order: slot + 1 }}
              onDragOver={(event) => {
                if (!drag) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                if (slot !== drag.slot) setDrag({ ...drag, slot });
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (!drag) return;
                moveChannel(drag.id, slot);
                setDrag(null);
              }}
            >
              <button
                type="button"
                className="flex h-[68px] w-full items-center gap-3 pl-4 pr-24 text-left after:absolute after:inset-0"
                onClick={() => startEdit(channel)}
                aria-label={`编辑 ${channel.name}`}
              >
                <span className={channelIconClass}>
                  <PluginIcon pluginId={channel.kind} fallback={pluginName} className="size-6 rounded-full object-contain" />
                </span>
                <span className="min-w-0">
                  <strong className="block truncate text-sm">{channel.name}</strong>
                  <span className="block truncate text-xs text-ink-muted">{pluginName}</span>
                </span>
              </button>
              <div className="absolute right-2 top-2.5 flex items-center gap-0.5 text-ink-muted">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon-sm" variant="ghost" aria-label={`${channel.name}更多操作`}>
                      <EllipsisVertical className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => startEdit(channel)}>编辑实例</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <button
                  type="button"
                  className="grid size-6 cursor-grab place-items-center hover:text-ink"
                  draggable={!savingOrder}
                  title={`拖动排序 ${channel.name}`}
                  onDragStart={(event) => {
                    const card = event.currentTarget.closest("[data-channel-card]");
                    if (card) {
                      const bounds = card.getBoundingClientRect();
                      event.dataTransfer.setDragImage(card, event.clientX - bounds.left, event.clientY - bounds.top);
                    }
                    setDrag({ id: channel.id, slot: index });
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", String(channel.id));
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <GripVertical className="size-4" />
                </button>
                <Button size="icon-sm" variant="ghost" aria-label={`删除 ${channel.name}`} onClick={() => setDeleteTarget(channel)}>
                  <X className="size-4" />
                </Button>
              </div>
              <div className={channelFooterClass}>
                <span className={`size-2 rounded-full ${channel.enabled ? "bg-success ring-2 ring-success/20" : "bg-ink-muted"}`} />
                {channel.enabled ? "已启用" : "已停用"}
                <ChevronRight className="ml-auto size-3.5 text-ink-muted" />
              </div>
            </Card>
          );
        })}
      </div>
      {pageError ? <p className="m-0 text-xs text-danger">{pageError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" onClick={saveOrder} disabled={!orderDirty || savingOrder}>
          {savingOrder ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
          保存顺序
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" disabled={pending || !settings}>
              {pending ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}
              添加渠道
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {availableDefinitions.map((definition) => (
              <DropdownMenuItem key={definition.capabilityId} onSelect={() => void addInstance(definition)}>
                {definition.label}
              </DropdownMenuItem>
            ))}
            {availableDefinitions.length === 0 && <DropdownMenuItem disabled>暂无已启用的通知插件</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {draft && (
        <Dialog open onOpenChange={(open) => {
          if (!open && !pending && testingId === null) setDraft(null);
        }}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{selectedDefinition?.label ?? draft.kind}实例设置</DialogTitle>
              <DialogDescription>{channels.find((channel) => channel.id === draft.id)?.name}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <label className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                <span>
                  <strong className="block text-[13px]">启用渠道</strong>
                  <span className="text-[11px] text-ink-muted">关闭后不再创建新的外部投递。</span>
                </span>
                <Switch checked={draft.enabled} onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })} />
              </label>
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
              {configFields.map((field) => (
                <div className="flex flex-col gap-1.5" key={field.key}>
                  <Label htmlFor={`notification-${field.key}`}>{field.label}</Label>
                  <Input
                    id={`notification-${field.key}`}
                    type={field.secret ? "password" : field.type}
                    value={draft.config[field.key] ?? ""}
                    placeholder={draft.configured ? "已保存，留空保持不变" : field.placeholder}
                    onChange={(event) => setDraft({ ...draft, config: { ...draft.config, [field.key]: event.target.value } })}
                  />
                  {field.help ? <span className="text-[11px] text-ink-muted">{field.help}</span> : null}
                </div>
              ))}
              {formError ? <p className="m-0 text-xs text-danger">{formError}</p> : null}
            </div>
            <DialogFooter className="flex-wrap">
              <Button variant="ghost" onClick={runTest} disabled={!draft.configured || pending || testingId !== null}>
                {testingId !== null ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
                发送测试
              </Button>
              <Button variant="ghost" onClick={() => setDraft(null)} disabled={pending || testingId !== null}>取消</Button>
              <Button variant="primary" onClick={saveChannel} disabled={pending || testingId !== null}>
                {pending ? <LoaderCircle className="size-4 animate-spin" /> : null}
                保存
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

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
