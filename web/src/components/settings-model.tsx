import { useEffect, useState } from "react";
import { CircleCheck, CircleX, LoaderCircle, Pencil, Plus, Trash2, Wifi } from "lucide-react";
import { deleteModel, saveModels, testModel, type ModelConfig } from "../api";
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
import { useToast } from "@/components/ui/toast";

interface ModelDraft {
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  clearApiKey: boolean;
}

const emptyDraft: ModelDraft = { name: "", baseUrl: "", modelId: "", apiKey: "", clearApiKey: false };

export function ModelSettings({
  models,
  activeModelId,
  onModelsChange,
  onActiveModelChange
}: {
  models: ModelConfig[];
  activeModelId: string;
  onModelsChange: (models: ModelConfig[]) => void;
  onActiveModelChange: (id: string) => void;
}) {
  const toast = useToast();
  const [editor, setEditor] = useState<{ mode: "add" } | { mode: "edit"; id: string } | null>(null);
  const [draft, setDraft] = useState<ModelDraft>(emptyDraft);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState("");
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [deleteTarget, setDeleteTarget] = useState<ModelConfig | null>(null);
  const editing = editor?.mode === "edit" ? models.find((model) => model.id === editor.id) ?? null : null;

  useEffect(() => {
    if (!editor) return;
    setDraft(
      editing
        ? { name: editing.name, baseUrl: editing.baseUrl, modelId: editing.modelId, apiKey: "", clearApiKey: false }
        : emptyDraft
    );
    setError("");
  }, [editor, editing]);

  function openEdit(model: ModelConfig) {
    if (model.builtIn) return;
    setEditor({ mode: "edit", id: model.id });
  }

  async function saveEditor() {
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim().replace(/\/+$/, "");
    const modelId = draft.modelId.trim();
    if (!name) return setError("请输入模型名称。");
    if (!isHttpUrl(baseUrl)) return setError("请输入有效的 http(s) Base URL。");
    if (!modelId) return setError("请输入 Model ID。");
    if (models.some((model) => model.id !== editing?.id && model.baseUrl === baseUrl && model.modelId === modelId)) {
      return setError("Base URL 和 Model ID 已存在。");
    }
    const next = editing
      ? models.map((model) =>
          model.id === editing.id
            ? { ...model, name, baseUrl, modelId, apiKey: draft.clearApiKey ? "" : draft.apiKey.trim() || model.apiKey }
            : model
        )
      : [
          ...models,
          {
            id: `model-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            baseUrl,
            modelId,
            apiKey: draft.apiKey.trim(),
            apiKeyConfigured: Boolean(draft.apiKey.trim()),
            builtIn: false,
            free: false
          }
        ];
    setSaving(true);
    setError("");
    try {
      const result = await saveModels(
        next.map((model) => ({
          ...model,
          apiKey: model.id === editing?.id && draft.clearApiKey ? "" : model.apiKey,
          clearApiKey: model.id === editing?.id && draft.clearApiKey
        }))
      );
      onModelsChange(result.modelConfigs);
      setEditor(null);
      toast.success(editing ? "模型已更新" : "模型已添加");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "模型保存失败。");
    } finally {
      setSaving(false);
    }
  }

  async function removeModel() {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      const result = await deleteModel(deleteTarget.id);
      const payload = result as unknown as { modelConfigs: ModelConfig[]; activeModelId: string };
      onModelsChange(payload.modelConfigs);
      if (activeModelId === deleteTarget.id) onActiveModelChange(payload.activeModelId);
      setDeleteTarget(null);
      toast.success("模型已删除");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "模型删除失败。");
    } finally {
      setSaving(false);
    }
  }

  async function runTest(model: ModelConfig) {
    setTestingId(model.id);
    setTestResults((current) => {
      const next = { ...current };
      delete next[model.id];
      return next;
    });
    try {
      const result = await testModel({
        id: model.id,
        baseUrl: model.baseUrl,
        modelId: model.modelId,
        apiKey: model.apiKey
      });
      setTestResults((current) => ({
        ...current,
        [model.id]: { ok: true, message: `连接成功 · ${result.latencyMs} ms` }
      }));
    } catch (caught) {
      setTestResults((current) => ({
        ...current,
        [model.id]: { ok: false, message: caught instanceof Error ? caught.message : "连接测试失败。" }
      }));
    } finally {
      setTestingId("");
    }
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="m-0 text-[15px] font-semibold">模型</h2>
          <p className="mb-0 mt-1 text-xs text-ink-muted">点击模型切换当前使用项；内置免费模型无需额外配置。</p>
        </div>
        <Button size="sm" onClick={() => setEditor({ mode: "add" })} disabled={models.length >= 30}>
          <Plus className="size-3.5" />
          添加模型
        </Button>
      </div>
      <div className="space-y-2">
        {models.map((model) => {
          const active = model.id === activeModelId;
          const result = testResults[model.id];
          return (
            <div
              key={model.id}
              className={`rounded-panel border p-3 ${active ? "border-accent bg-accent-soft" : "border-line bg-surface-inset"}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => onActiveModelChange(model.id)}
                  aria-pressed={active}
                >
                  <span className="flex items-center gap-2">
                    <strong className="truncate text-[13px]">{model.name}</strong>
                    {active ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-accent">
                        <CircleCheck className="size-3.5" /> 当前选择
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-muted">
                    {model.modelId}
                  </span>
                  {result ? (
                    <span className={`mt-1 flex items-center gap-1 text-[11px] ${result.ok ? "text-success" : "text-danger"}`}>
                      {result.ok ? <CircleCheck className="size-3.5" /> : <CircleX className="size-3.5" />}
                      {result.message}
                    </span>
                  ) : null}
                </button>
                <div className="flex items-center gap-1">
                  {model.builtIn ? <Badge variant="info">内置</Badge> : null}
                  {model.free ? <Badge variant="success">免费</Badge> : null}
                  {!model.builtIn ? (
                    <Button size="icon-sm" variant="ghost" title={`编辑 ${model.name}`} onClick={() => openEdit(model)}>
                      <Pencil className="size-3.5" />
                    </Button>
                  ) : null}
                  {!model.builtIn && !model.free ? (
                    <Button size="icon-sm" variant="ghost" title={`删除 ${model.name}`} onClick={() => setDeleteTarget(model)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    title={`测试 ${model.name}`}
                    disabled={Boolean(testingId)}
                    onClick={() => runTest(model)}
                  >
                    {testingId === model.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Wifi className="size-3.5" />}
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <Dialog open={editor !== null} onOpenChange={(open) => !open && setEditor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "编辑模型" : "添加模型"}</DialogTitle>
            <DialogDescription>配置 OpenAI 兼容模型，保存后加入模型列表。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="model-name">名称</Label>
              <Input id="model-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="model-base-url">Base URL</Label>
              <Input id="model-base-url" value={draft.baseUrl} onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="model-id">Model ID</Label>
              <Input id="model-id" value={draft.modelId} onChange={(event) => setDraft({ ...draft, modelId: event.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5 sm:col-span-2">
              <Label htmlFor="model-api-key">API Key</Label>
              <Input
                id="model-api-key"
                type="password"
                value={draft.apiKey}
                placeholder={editing?.apiKeyConfigured ? "已保存，留空保持不变" : "如服务需要鉴权，请填写"}
                disabled={draft.clearApiKey}
                onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
              />
              {editing?.apiKeyConfigured ? (
                <label className="flex items-center gap-2 text-xs text-ink-secondary">
                  <input
                    type="checkbox"
                    checked={draft.clearApiKey}
                    onChange={(event) => setDraft({ ...draft, clearApiKey: event.target.checked, apiKey: event.target.checked ? "" : draft.apiKey })}
                  />
                  清除已保存的 API Key
                </label>
              ) : null}
            </div>
          </div>
          {error ? <p className="mb-0 mt-3 text-xs text-danger">{error}</p> : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditor(null)} disabled={saving}>取消</Button>
            <Button variant="primary" onClick={saveEditor} disabled={saving}>
              {saving ? <LoaderCircle className="size-4 animate-spin" /> : null}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除「{deleteTarget?.name ?? ""}」？</DialogTitle>
            <DialogDescription>删除后立即生效，且无法恢复。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={saving}>取消</Button>
            <Button variant="danger" onClick={removeModel} disabled={saving}>删除模型</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function isHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
