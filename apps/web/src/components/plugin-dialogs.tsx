"use client";

import { useEffect, useRef, useState } from "react";
import {
  ExternalLink,
  FileText,
  LoaderCircle,
  Play,
  RefreshCw,
  Save,
  X
} from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PluginIcon } from "@/components/plugin-icon";
import { useToast } from "@/components/toast";
import type {
  PluginCardView,
  PluginConfigFieldView,
  PluginDataActionView,
  PluginDataSnapshot,
  PluginDialogKind,
  PluginSandboxSnapshot,
  PluginSettingsSnapshot
} from "@/lib/plugins";

type PluginDataView = PluginDataSnapshot | PluginSandboxSnapshot;
type LoadedData =
  | { loading: true; error: null; data: null }
  | { loading: false; error: string; data: null }
  | { loading: false; error: null; data: PluginDataView };
type FrameStatus = "loading" | "ready" | "timeout";

const DATA_FRAME_TIMEOUT_MS = 8_000;

export function PluginDialog({
  open,
  kind,
  card,
  onOpenChange,
  onChanged
}: {
  open: boolean;
  kind: PluginDialogKind | null;
  card: PluginCardView | null;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [dialogElement, setDialogElement] = useState<HTMLDialogElement | null>(
    null
  );

  useEffect(() => {
    setDialogElement(dialogRef.current);
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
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
  }, [open]);

  const title =
    kind === "data"
      ? `${card?.name ?? "插件"}数据`
      : kind === "settings"
        ? `${card?.name ?? "插件"}设置`
        : card?.name ?? "插件";
  const description =
    kind === "data"
      ? "只读展示插件产生的数据；写操作通过确认后的数据动作执行。"
      : kind === "settings"
        ? "设置只影响当前插件，不跳到系统设置。"
        : "查看插件状态、版本、作者、来源和使用说明。";

  return (
    <dialog
      ref={dialogRef}
      className="plugin-settings-dialog"
      aria-labelledby="plugin-dialog-title"
      aria-modal="true"
      onClose={() => onOpenChange(false)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onOpenChange(false);
        }
      }}
    >
      <div className="plugin-settings-dialog-shell">
        <header className="plugin-settings-dialog-head">
          <div>
            <h2 id="plugin-dialog-title">{title}</h2>
            <p>{description}</p>
          </div>
          <button
            className="icon-button"
            type="button"
            title="关闭"
            aria-label="关闭插件弹窗"
            onClick={() => onOpenChange(false)}
          >
            <X size={16} />
          </button>
        </header>
        <div className="plugin-settings-dialog-body">
          {card && kind === "data" ? (
            <PluginDataPanel
              card={card}
              container={dialogElement}
              onChanged={onChanged}
            />
          ) : null}
          {card && kind === "settings" ? (
            <PluginSettingsPanel card={card} onChanged={onChanged} />
          ) : null}
          {card && kind === "about" ? <PluginAboutPanel card={card} /> : null}
        </div>
      </div>
    </dialog>
  );
}

function PluginAboutPanel({ card }: { card: PluginCardView }) {
  return (
    <div className="plugin-about">
      <div className="plugin-about-hero">
        <PluginIcon src={card.iconUrl} name={card.name} large />
        <div className="plugin-about-copy">
          <div className="plugin-about-title">
            <h3>{card.name}</h3>
            <span className="badge badge-muted">v{card.version}</span>
          </div>
          <p>{card.description}</p>
          <div className="plugin-card-stats">
            <span
              className={`badge ${card.enabled ? "badge-success" : "badge-muted"}`}
            >
              {card.statusLabel}
            </span>
            <span className="badge badge-muted">{card.originLabel}</span>
          </div>
        </div>
      </div>

      <dl className="plugin-about-facts">
        <div>
          <dt>版本</dt>
          <dd>{card.version}</dd>
        </div>
        <div>
          <dt>作者</dt>
          <dd>{card.author || "未提供"}</dd>
        </div>
        <div>
          <dt>来源</dt>
          <dd>
            {card.sourceUrl ? (
              <a
                href={card.sourceUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                {card.sourceLabel}
              </a>
            ) : (
              card.sourceLabel
            )}
          </dd>
        </div>
        <div>
          <dt>类型</dt>
          <dd>{card.origin === "builtin" ? "内置插件" : "第三方插件"}</dd>
        </div>
      </dl>

      <section className="plugin-about-section">
        <h4>使用说明</h4>
        {card.readme.kind === "url" && card.readme.url ? (
          <a
            className="button-secondary"
            href={card.readme.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            <ExternalLink size={15} />
            {card.readme.label}
          </a>
        ) : null}
        {card.readme.kind === "package" && card.readme.url ? (
          <a
            className="button-secondary"
            href={card.readme.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            <FileText size={15} />
            {card.readme.label}
          </a>
        ) : null}
        {card.readme.kind === "none" ? (
          <p className="muted">未提供使用说明</p>
        ) : null}
      </section>
    </div>
  );
}

function PluginDataPanel({
  card,
  container,
  onChanged
}: {
  card: PluginCardView;
  container: HTMLElement | null;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [reloadKey, setReloadKey] = useState(0);
  const [state, setState] = useState<LoadedData>({
    loading: true,
    error: null,
    data: null
  });
  const [frameStatus, setFrameStatus] = useState<FrameStatus>("loading");
  const [confirmAction, setConfirmAction] =
    useState<PluginDataActionView | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, error: null, data: null });
    setConfirmAction(null);
    fetchJson<PluginDataView>(
      `/api/plugins/${encodeURIComponent(card.id)}?section=data`,
      { signal: controller.signal }
    )
      .then((data) => {
        setState({ loading: false, error: null, data });
      })
      .catch((error) => {
        if (isAbortError(error)) {
          return;
        }
        setState({
          loading: false,
          error: errorMessage(error),
          data: null
        });
      });
    return () => controller.abort();
  }, [card.id, reloadKey]);

  useEffect(() => {
    if (state.loading || state.error || state.data?.kind !== "sandbox") {
      return;
    }
    setFrameStatus("loading");
    const timer = window.setTimeout(
      () => setFrameStatus("timeout"),
      DATA_FRAME_TIMEOUT_MS
    );
    return () => window.clearTimeout(timer);
  }, [state]);

  async function executeAction(action: PluginDataActionView) {
    setActionBusy(true);
    setActionError(null);
    try {
      const response = await fetchJson<{
        actionId: string;
        result: unknown;
      }>(`/api/plugins/${encodeURIComponent(card.id)}/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actionId: action.id })
      });
      const deleted =
        response.result &&
        typeof response.result === "object" &&
        "deleted" in response.result
          ? Number((response.result as { deleted?: unknown }).deleted)
          : null;
      toast.success(
        Number.isFinite(deleted)
          ? `${action.label}完成，处理 ${deleted} 条记录。`
          : `${action.label}完成。`
      );
      setConfirmAction(null);
      setReloadKey((value) => value + 1);
      onChanged();
    } catch (error) {
      if (confirmAction) {
        setActionError(errorMessage(error));
      } else {
        toast.error(errorMessage(error));
      }
    } finally {
      setActionBusy(false);
    }
  }

  function requestAction(action: PluginDataActionView) {
    setActionError(null);
    if (action.danger) {
      setConfirmAction(action);
      return;
    }
    void executeAction(action);
  }

  if (state.loading) {
    return (
      <div className="plugin-dialog-loading" role="status">
        <LoaderCircle className="spinner" size={18} />
        正在读取数据
      </div>
    );
  }
  if (state.error) {
    return (
      <div className="error-box" role="alert">
        {state.error}
      </div>
    );
  }
  const data = state.data;
  if (!data) {
    return <div className="error-box">插件没有返回数据。</div>;
  }

  return (
    <div className="plugin-data-panel">
      <div className="plugin-data-heading">
        <div>
          <h3>{data.title}</h3>
          <p>{data.description}</p>
        </div>
        <button
          className="button-secondary"
          type="button"
          onClick={() => setReloadKey((value) => value + 1)}
        >
          <RefreshCw size={15} />
          刷新
        </button>
      </div>

      {data.kind === "sandbox" ? (
        <div className="plugin-data-sandbox">
          {frameStatus === "timeout" ? (
            <div className="error-box" role="alert">
              <p>数据视图 8 秒内没有加载完成。</p>
              <button
                className="button-secondary"
                type="button"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                重新加载
              </button>
            </div>
          ) : (
            <iframe
              className="plugin-data-frame"
              title={`${card.name}数据`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={data.document}
              onLoad={() => setFrameStatus("ready")}
            />
          )}
        </div>
      ) : (
        data.sections.map((section) => (
          <section className="plugin-data-section" key={section.title}>
            <div className="plugin-data-section-head">
              <h4>{section.title}</h4>
              {section.description ? <p>{section.description}</p> : null}
            </div>
            {section.rows.length > 0 ? (
              <div className="plugin-data-table-wrap">
                <table className="plugin-data-table">
                  <thead>
                    <tr>
                      {section.columns.map((column) => (
                        <th className={column.className} key={column.key}>
                          {column.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {section.rows.map((row, rowIndex) => (
                      <tr key={`${section.title}:${rowIndex}`}>
                        {section.columns.map((column) => (
                          <td
                            className={column.className}
                            key={column.key}
                            title={cellText(row[column.key])}
                          >
                            {cellText(row[column.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="plugin-data-empty">{section.emptyText}</p>
            )}
          </section>
        ))
      )}

      <PluginDataActions
        actions={data.actions}
        busy={actionBusy}
        onAction={requestAction}
      />

      <ConfirmDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && !actionBusy) {
            setConfirmAction(null);
            setActionError(null);
          }
        }}
        title={
          confirmAction?.confirmText ??
          `执行${confirmAction?.label ?? "数据动作"}？`
        }
        description={confirmAction?.description ?? ""}
        confirmLabel={
          actionBusy
            ? `${confirmAction?.label ?? "执行"}中...`
            : confirmAction?.label ?? "执行"
        }
        destructive={confirmAction?.danger === true}
        confirmDisabled={actionBusy}
        closeOnConfirm={false}
        error={actionError}
        container={container}
        onConfirm={() => {
          if (confirmAction) {
            void executeAction(confirmAction);
          }
        }}
      />
    </div>
  );
}

function PluginDataActions({
  actions,
  busy,
  onAction
}: {
  actions: PluginDataActionView[];
  busy: boolean;
  onAction: (action: PluginDataActionView) => void;
}) {
  if (actions.length === 0) {
    return null;
  }
  return (
    <div className="plugin-data-actions">
      {actions.map((action) => (
        <div className="plugin-data-action" key={action.id}>
          <div>
            <strong>{action.label}</strong>
            {action.description ? <p>{action.description}</p> : null}
          </div>
          <button
            className={action.danger ? "button-danger" : "button-secondary"}
            type="button"
            disabled={busy}
            onClick={() => onAction(action)}
          >
            {busy ? <LoaderCircle className="spinner" size={15} /> : null}
            {action.label}
          </button>
        </div>
      ))}
    </div>
  );
}

function PluginSettingsPanel({
  card,
  onChanged
}: {
  card: PluginCardView;
  onChanged: () => void;
}) {
  const [state, setState] = useState<
    | { loading: true; error: null; data: null }
    | { loading: false; error: string; data: null }
    | { loading: false; error: null; data: PluginSettingsSnapshot }
  >({ loading: true, error: null, data: null });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, error: null, data: null });
    fetchJson<PluginSettingsSnapshot>(
      `/api/plugins/${encodeURIComponent(card.id)}?section=settings`,
      { signal: controller.signal }
    )
      .then((data) => setState({ loading: false, error: null, data }))
      .catch((error) => {
        if (isAbortError(error)) {
          return;
        }
        setState({
          loading: false,
          error: errorMessage(error),
          data: null
        });
      });
    return () => controller.abort();
  }, [card.id, reloadKey]);

  if (state.loading) {
    return (
      <div className="plugin-dialog-loading" role="status">
        <LoaderCircle className="spinner" size={18} />
        正在读取设置
      </div>
    );
  }
  if (state.error) {
    return (
      <div className="error-box" role="alert">
        {state.error}
      </div>
    );
  }
  const snapshot = state.data;
  if (!snapshot) {
    return <div className="error-box">插件没有返回设置。</div>;
  }
  return (
    <div className="plugin-settings-panel">
      {snapshot.runnable ? (
        <PluginRunPanel
          pluginId={card.id}
          label={snapshot.runLabel ?? "运行任务"}
          onChanged={onChanged}
          onReload={() => setReloadKey((value) => value + 1)}
        />
      ) : null}
      <PluginSettingsForm
        pluginId={card.id}
        snapshot={snapshot}
        onChanged={onChanged}
      />
    </div>
  );
}

function PluginRunPanel({
  pluginId,
  label,
  onChanged,
  onReload
}: {
  pluginId: string;
  label: string;
  onChanged: () => void;
  onReload: () => void;
}) {
  const toast = useToast();
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    try {
      const result = await fetchJson<{ message: string }>(
        `/api/plugins/${encodeURIComponent(pluginId)}/run`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({})
        }
      );
      toast.success(result.message || `${label}完成。`);
      onChanged();
      onReload();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="plugin-run-panel">
      <div>
        <strong>{label}</strong>
        <p>使用已保存的设置手动运行一次，不影响定时计划。</p>
      </div>
      <button
        className="button"
        type="button"
        disabled={running}
        onClick={() => void run()}
      >
        {running ? (
          <LoaderCircle className="spinner" size={15} />
        ) : (
          <Play size={15} />
        )}
        {running ? "运行中" : "立即运行"}
      </button>
    </div>
  );
}

function PluginSettingsForm({
  pluginId,
  snapshot,
  onChanged
}: {
  pluginId: string;
  snapshot: PluginSettingsSnapshot;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string | boolean>>(
    () => initialValues(snapshot.fields)
  );
  const [clearSecrets, setClearSecrets] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setValues(initialValues(snapshot.fields));
    setClearSecrets({});
  }, [snapshot]);

  async function save() {
    setPending(true);
    try {
      const payloadValues: Record<string, unknown> = {};
      const cleared: string[] = [];
      for (const field of snapshot.fields) {
        if (field.secret && clearSecrets[field.key]) {
          payloadValues[field.key] = "";
          cleared.push(field.key);
          continue;
        }
        payloadValues[field.key] = values[field.key] ?? "";
      }
      await fetchJson(`/api/plugins/${encodeURIComponent(pluginId)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          values: payloadValues,
          clearSecrets: cleared
        })
      });
      toast.success("设置已保存。");
      onChanged();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="plugin-settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {snapshot.description ? (
        <p className="plugin-settings-description">{snapshot.description}</p>
      ) : null}
      <div className="settings-grid">
        {snapshot.fields.map((field) => {
          const id = `plugin-field-${field.key}`;
          const wide =
            field.type === "textarea" ||
            field.type === "boolean" ||
            field.secret;
          return (
            <div className={`field${wide ? " full" : ""}`} key={field.key}>
              {field.type === "boolean" ? (
                <label className="settings-checkbox" htmlFor={id}>
                  <input
                    id={id}
                    type="checkbox"
                    checked={values[field.key] === true}
                    onChange={(event) =>
                      setValues((current) => ({
                        ...current,
                        [field.key]: event.target.checked
                      }))
                    }
                  />
                  {field.label}
                </label>
              ) : (
                <label htmlFor={id}>
                  {field.label}
                  {field.required ? " *" : ""}
                </label>
              )}
              {field.type === "textarea" ? (
                <textarea
                  id={id}
                  rows={5}
                  value={String(values[field.key] ?? "")}
                  placeholder={field.placeholder}
                  required={field.required}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [field.key]: event.target.value
                    }))
                  }
                />
              ) : field.type === "select" ? (
                <select
                  id={id}
                  value={String(values[field.key] ?? "")}
                  required={field.required}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [field.key]: event.target.value
                    }))
                  }
                >
                  <option value="">请选择</option>
                  {field.options.map((option) => (
                    <option value={option.value} key={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : field.type !== "boolean" ? (
                <input
                  id={id}
                  type={inputType(field)}
                  value={String(values[field.key] ?? "")}
                  placeholder={
                    field.secret && field.configured
                      ? "已保存，留空保持不变"
                      : field.placeholder
                  }
                  required={field.required && !field.secret}
                  autoComplete={
                    field.secret && field.type.trim() === "password"
                      ? "new-password"
                      : undefined
                  }
                  min={field.min}
                  max={field.max}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [field.key]: event.target.value
                    }))
                  }
                />
              ) : null}
              {field.secret ? (
                <div className="plugin-secret-meta">
                  <span className="field-hint">
                    {field.configured
                      ? "已保存凭据；留空保持不变。"
                      : "尚未保存凭据。"}
                  </span>
                  {field.configured ? (
                    <label className="settings-checkbox" htmlFor={`${id}-clear`}>
                      <input
                        id={`${id}-clear`}
                        type="checkbox"
                        checked={clearSecrets[field.key] === true}
                        onChange={(event) =>
                          setClearSecrets((current) => ({
                            ...current,
                            [field.key]: event.target.checked
                          }))
                        }
                      />
                      清除已保存值
                    </label>
                  ) : null}
                </div>
              ) : null}
              {field.help ? <span className="field-hint">{field.help}</span> : null}
            </div>
          );
        })}
      </div>
      <div className="plugin-settings-actions">
        <button className="button" type="submit" disabled={pending}>
          {pending ? (
            <LoaderCircle className="spinner" size={15} />
          ) : (
            <Save size={15} />
          )}
          {pending ? "保存中" : "保存设置"}
        </button>
      </div>
    </form>
  );
}

function initialValues(
  fields: PluginConfigFieldView[]
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) {
    values[field.key] =
      field.type === "boolean"
        ? field.value === true
        : field.secret
          ? ""
          : String(field.value ?? "");
  }
  return values;
}

function inputType(field: PluginConfigFieldView): string {
  if (field.type === "number") {
    return "number";
  }
  if (field.type === "url") {
    return "url";
  }
  if (field.type.trim() === "password") {
    return "password";
  }
  return "text";
}

function cellText(value: string | number | null | undefined): string {
  return value === null || value === "" ? "—" : String(value);
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(url, init);
  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; data?: T; error?: { message?: string } }
    | null;
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error?.message ?? "请求失败。");
  }
  return payload.data as T;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "请求失败。";
}
