"use client";

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref
} from "react";
import {
  CircleCheck,
  CircleX,
  LoaderCircle,
  Pencil,
  Trash2,
  Wifi,
  X
} from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type {
  ModelConfigUpdateInput,
  ModelConfigView
} from "@/lib/model-settings";

export interface EditableModelConfig extends ModelConfigView {
  apiKey: string;
  clearApiKey: boolean;
}

export interface ModelSettingsHandle {
  openAddModel: () => void;
}

interface ModelDraft {
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  clearApiKey: boolean;
}

interface ModelTestResult {
  ok: boolean;
  message: string;
}

interface ManagedModelsResponse {
  modelConfigs: ModelConfigView[];
  activeModelId: string;
}

const EMPTY_DRAFT: ModelDraft = {
  name: "",
  baseUrl: "",
  modelId: "",
  apiKey: "",
  clearApiKey: false
};

export function toEditableModelConfigs(
  configs: ModelConfigView[]
): EditableModelConfig[] {
  return configs.map((model) => ({
    ...model,
    apiKey: "",
    clearApiKey: false
  }));
}

export function toModelConfigUpdateInputs(
  configs: EditableModelConfig[]
): ModelConfigUpdateInput[] {
  return configs.map((model) => {
    const apiKey = model.apiKey.trim();
    return {
      id: model.id,
      name: model.name,
      baseUrl: model.baseUrl,
      modelId: model.modelId,
      ...(apiKey ? { apiKey } : {}),
      ...(model.clearApiKey ? { clearApiKey: true } : {})
    };
  });
}

export function ModelSettings({
  models,
  activeModelId,
  onModelsChange,
  onActiveModelIdChange,
  ref
}: {
  models: EditableModelConfig[];
  activeModelId: string;
  onModelsChange: (models: EditableModelConfig[]) => void;
  onActiveModelIdChange: (id: string) => void;
  ref?: Ref<ModelSettingsHandle>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [editor, setEditor] = useState<
    { mode: "add" } | { mode: "edit"; modelId: string } | null
  >(null);
  const [draft, setDraft] = useState<ModelDraft>(EMPTY_DRAFT);
  const [editorError, setEditorError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<EditableModelConfig | null>(
    null
  );
  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, ModelTestResult>
  >({});
  const [savingModel, setSavingModel] = useState(false);
  const [deletingModel, setDeletingModel] = useState(false);
  const [listError, setListError] = useState("");
  const editingModel =
    editor?.mode === "edit"
      ? models.find((model) => model.id === editor.modelId) ?? null
      : null;
  const dialogOpen = editor !== null;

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

  useImperativeHandle(ref, () => ({ openAddModel }));

  function closeEditor() {
    setEditor(null);
    setEditorError("");
  }

  function openAddModel() {
    if (models.length >= 30 || savingModel || deletingModel) {
      return;
    }
    setEditor({ mode: "add" });
    setDraft(EMPTY_DRAFT);
    setEditorError("");
  }

  function openEditModel(model: EditableModelConfig) {
    if (model.builtIn) {
      return;
    }
    setEditor({ mode: "edit", modelId: model.id });
    setDraft({
      name: model.name,
      baseUrl: model.baseUrl,
      modelId: model.modelId,
      apiKey: "",
      clearApiKey: false
    });
    setEditorError("");
  }

  async function applyEditor() {
    if (savingModel) {
      return;
    }
    if (editor?.mode === "edit" && !editingModel) {
      setEditorError("模型不存在，请重新打开编辑弹窗。");
      return;
    }
    const name = draft.name.trim();
    const baseUrl = normalizeUrl(draft.baseUrl);
    const modelId = draft.modelId.trim();
    if (!name) {
      setEditorError("请输入模型名称。");
      return;
    }
    if (!isHttpUrl(baseUrl)) {
      setEditorError("请输入有效的 http(s) Base URL。");
      return;
    }
    if (!modelId) {
      setEditorError("请输入 Model ID。");
      return;
    }
    const duplicate = models.some(
      (model) =>
        model.id !== editingModel?.id &&
        model.baseUrl === baseUrl &&
        model.modelId === modelId
    );
    if (duplicate) {
      setEditorError("Base URL 和 Model ID 已存在。");
      return;
    }

    let apiKey = editingModel?.apiKey ?? "";
    let apiKeyConfigured = editingModel?.apiKeyConfigured ?? false;
    if (draft.clearApiKey) {
      apiKey = "";
      apiKeyConfigured = false;
    } else if (draft.apiKey.trim()) {
      apiKey = draft.apiKey.trim();
      apiKeyConfigured = true;
    }

    let nextModels: EditableModelConfig[];
    if (editingModel) {
      nextModels = models.map((model) =>
        model.id === editingModel.id
          ? {
              ...model,
              name,
              baseUrl,
              modelId,
              apiKey,
              apiKeyConfigured,
              clearApiKey: draft.clearApiKey
            }
          : model
      );
    } else {
      nextModels = [
        ...models,
        {
          id: newModelConfigId(),
          name,
          baseUrl,
          modelId,
          apiKey,
          apiKeyConfigured,
          clearApiKey: false,
          builtIn: false,
          free: false
        }
      ];
    }

    setSavingModel(true);
    setEditorError("");
    try {
      const response = await fetch("/api/settings/models", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          modelConfigs: toModelConfigUpdateInputs(nextModels)
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: ManagedModelsResponse;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setEditorError(payload.error?.message ?? "模型保存失败。");
        return;
      }
      onModelsChange(toEditableModelConfigs(payload.data.modelConfigs));
      if (editingModel) {
        setTestResults((current) => {
          if (!(editingModel.id in current)) {
            return current;
          }
          const next = { ...current };
          delete next[editingModel.id];
          return next;
        });
      }
      closeEditor();
    } catch {
      setEditorError("网络请求失败，模型尚未保存。");
    } finally {
      setSavingModel(false);
    }
  }

  async function deleteModel() {
    if (
      !deleteTarget ||
      deleteTarget.builtIn ||
      deleteTarget.free ||
      deletingModel
    ) {
      setDeleteTarget(null);
      return;
    }
    const target = deleteTarget;
    setDeletingModel(true);
    setListError("");
    try {
      const response = await fetch(
        `/api/settings/models/${encodeURIComponent(target.id)}`,
        { method: "DELETE" }
      );
      const payload = (await response.json()) as {
        ok: boolean;
        data?: ManagedModelsResponse;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setListError(payload.error?.message ?? "模型删除失败。");
        return;
      }
      onModelsChange(toEditableModelConfigs(payload.data.modelConfigs));
      if (activeModelId === target.id) {
        onActiveModelIdChange(payload.data.activeModelId);
      }
      if (editor?.mode === "edit" && editor.modelId === target.id) {
        closeEditor();
      }
      setTestResults((current) => {
        if (!(target.id in current)) {
          return current;
        }
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setDeleteTarget(null);
    } catch {
      setListError("网络请求失败，模型尚未删除。");
    } finally {
      setDeletingModel(false);
    }
  }

  async function testModel(model: EditableModelConfig) {
    if (testingModelId !== null) {
      return;
    }
    setTestingModelId(model.id);
    setTestResults((current) => {
      if (!(model.id in current)) {
        return current;
      }
      const next = { ...current };
      delete next[model.id];
      return next;
    });
    try {
      const response = await fetch("/api/settings/models/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          modelConfigId: model.id,
          baseUrl: model.baseUrl,
          modelId: model.modelId,
          ...(model.apiKey.trim() ? { apiKey: model.apiKey.trim() } : {}),
          ...(model.clearApiKey ? { clearApiKey: true } : {})
        })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { latencyMs: number; response: string };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setTestResults((current) => ({
          ...current,
          [model.id]: {
            ok: false,
            message: payload.error?.message ?? "连接测试失败。"
          }
        }));
        return;
      }
      setTestResults((current) => ({
        ...current,
        [model.id]: {
          ok: true,
          message: `连接成功 · ${payload.data!.latencyMs} ms`
        }
      }));
    } catch {
      setTestResults((current) => ({
        ...current,
        [model.id]: {
          ok: false,
          message: "网络请求失败，请稍后重试。"
        }
      }));
    } finally {
      setTestingModelId(null);
    }
  }

  return (
    <>
      <div className="settings-section-head">
        <div>
          <h2>模型</h2>
          <p>
            点击模型切换当前使用项，保存后生效。内置 Kilo
            免费模型无需额外配置。
          </p>
        </div>
      </div>

      {listError ? (
        <div className="error-box model-list-error" role="alert">
          {listError}
        </div>
      ) : null}

      <div className="model-choice-list" role="group" aria-label="选择模型">
        {models.map((model) => {
          const active = model.id === activeModelId;
          const canDelete = !model.builtIn && !model.free;
          const testing = testingModelId === model.id;
          const testResult = testResults[model.id];
          return (
            <div
              key={model.id}
              className={`model-choice${active ? " is-active" : ""}`}
            >
              <button
                className="model-choice-select"
                type="button"
                aria-pressed={active}
                onClick={() => onActiveModelIdChange(model.id)}
              >
                <span className="model-choice-main">
                  <span className="model-row-title">
                    <strong>{model.name}</strong>
                    {active ? (
                      <span className="model-choice-state">
                        <CircleCheck size={15} aria-hidden="true" />
                        当前选择
                      </span>
                    ) : null}
                  </span>
                  {testResult ? (
                    <span
                      className={`model-test-state ${
                        testResult.ok ? "is-success" : "is-error"
                      }`}
                      role={testResult.ok ? "status" : "alert"}
                    >
                      {testResult.ok ? (
                        <CircleCheck size={13} aria-hidden="true" />
                      ) : (
                        <CircleX size={13} aria-hidden="true" />
                      )}
                      <span>{testResult.message}</span>
                    </span>
                  ) : null}
                </span>
              </button>
              <div className="model-choice-actions">
                {model.builtIn ? (
                  <span className="badge badge-info">内置</span>
                ) : null}
                {model.free ? (
                  <span className="badge badge-success">免费</span>
                ) : null}
                {canDelete ? (
                  <button
                    className="icon-button model-choice-action model-delete-button"
                    type="button"
                    title={`删除 ${model.name}`}
                    aria-label={`删除 ${model.name}`}
                    disabled={deletingModel}
                    onClick={() => {
                      setListError("");
                      setDeleteTarget(model);
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                ) : null}
                {!model.builtIn ? (
                  <button
                    className="icon-button model-choice-action"
                    type="button"
                    title={`编辑 ${model.name}`}
                    aria-label={`编辑 ${model.name}`}
                    onClick={() => openEditModel(model)}
                  >
                    <Pencil size={15} />
                  </button>
                ) : null}
                <button
                  className="icon-button model-choice-action"
                  type="button"
                  title={`测试 ${model.name} 的连接`}
                  aria-label={`测试 ${model.name} 的连接`}
                  disabled={testingModelId !== null || deletingModel}
                  onClick={() => testModel(model)}
                >
                  {testing ? (
                    <LoaderCircle className="spinner" size={15} />
                  ) : (
                    <Wifi size={15} />
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <dialog
        ref={dialogRef}
        className="model-dialog"
        aria-labelledby="model-editor-title"
        aria-modal="true"
        onClose={closeEditor}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            closeEditor();
          }
        }}
      >
        <div
          className="model-dialog-shell"
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              event.target instanceof HTMLInputElement
            ) {
              event.preventDefault();
              applyEditor();
            }
          }}
        >
          <header className="model-dialog-head">
            <div>
              <h2 id="model-editor-title">
                {editor?.mode === "edit" ? "编辑模型" : "添加模型"}
              </h2>
              <p>
                {editor?.mode === "edit"
                  ? "修改模型连接信息，保存后立即生效。"
                  : "配置一个 OpenAI 兼容模型，保存后加入模型列表。"}
              </p>
            </div>
            <button
              className="icon-button"
              type="button"
              title="关闭"
              aria-label="关闭模型弹窗"
              onClick={closeEditor}
            >
              <X size={16} />
            </button>
          </header>

          <div className="model-dialog-body">
            <div className="settings-grid">
                  <div className="field">
                    <label htmlFor="model-name">名称</label>
                    <input
                      id="model-name"
                      value={draft.name}
                      onChange={(event) => {
                        setDraft((current) => ({
                          ...current,
                          name: event.target.value
                        }));
                        setEditorError("");
                      }}
                      placeholder="例如：本地 Qwen"
                      maxLength={80}
                      autoFocus
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="model-base-url">Base URL</label>
                    <input
                      id="model-base-url"
                      value={draft.baseUrl}
                      onChange={(event) => {
                        setDraft((current) => ({
                          ...current,
                          baseUrl: event.target.value
                        }));
                        setEditorError("");
                      }}
                      placeholder="https://api.openai.com/v1"
                      autoComplete="off"
                    />
                  </div>
                  <div className="field full">
                    <label htmlFor="model-id">Model ID</label>
                    <input
                      id="model-id"
                      value={draft.modelId}
                      onChange={(event) => {
                        setDraft((current) => ({
                          ...current,
                          modelId: event.target.value
                        }));
                        setEditorError("");
                      }}
                      placeholder="gpt-4.1-mini"
                      autoComplete="off"
                      maxLength={200}
                    />
                  </div>
                </div>

                <div className="field model-editor-key">
                  <label htmlFor="model-api-key">API Key</label>
                  <input
                    id="model-api-key"
                    type="password"
                    value={draft.apiKey}
                    onChange={(event) => {
                      setDraft((current) => ({
                        ...current,
                        apiKey: event.target.value
                      }));
                      setEditorError("");
                    }}
                    placeholder={
                      editingModel?.apiKeyConfigured
                        ? "已保存，留空保持不变"
                        : "如服务需要鉴权，请填写"
                    }
                    autoComplete="new-password"
                    disabled={draft.clearApiKey}
                    maxLength={2_000}
                  />
                  {editingModel?.apiKeyConfigured ? (
                    <label
                      className="settings-checkbox"
                      htmlFor="clear-model-api-key"
                    >
                      <input
                        id="clear-model-api-key"
                        type="checkbox"
                        checked={draft.clearApiKey}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            clearApiKey: event.target.checked,
                            apiKey: event.target.checked ? "" : current.apiKey
                          }))
                        }
                      />
                      <span>清除已保存的 API Key</span>
                    </label>
                  ) : null}
                  <span className="field-hint">
                    API Key 只在服务端加密保存，不会回传到浏览器。
                  </span>
                </div>

                {editorError ? (
                  <span className="field-error" role="alert">
                    {editorError}
                  </span>
                ) : null}
          </div>

          <div className="model-dialog-actions">
            <button
              className="button-secondary"
              type="button"
              disabled={savingModel}
              onClick={closeEditor}
            >
              取消
            </button>
            <button
              className="button"
              type="button"
              disabled={savingModel}
              onClick={applyEditor}
            >
              {savingModel ? (
                <LoaderCircle className="spinner" size={14} />
              ) : null}
              {savingModel ? "保存中" : "保存"}
            </button>
          </div>
        </div>
      </dialog>
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        title={`删除「${deleteTarget?.name ?? ""}」？`}
        description="删除后立即生效，且无法恢复。内置免费模型不可删除。"
        confirmLabel="删除模型"
        destructive
        onConfirm={deleteModel}
      />
    </>
  );
}

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function newModelConfigId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `model-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
