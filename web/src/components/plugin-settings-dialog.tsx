import { useEffect, useState } from "react";
import { CircleCheck, CircleX, ChevronDown, LoaderCircle, Wifi } from "lucide-react";
import {
  getPlugin,
  connectRe0,
  pluginData,
  savePluginConfig,
  testPlugin,
  type PluginRow,
  type PluginTestResult
} from "../api";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { CronField } from "@/components/cron-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { Input, Textarea } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { validateCron } from "@/lib/cron";

type ConfigField = NonNullable<PluginRow["manifest"]["configFields"]>[number];

function Re0Connection({ enabled, onSaved, restore }: {
  enabled: boolean;
  onSaved: () => Promise<void>;
  restore: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [url, setUrl] = useState("");
  const [history, setHistory] = useState<string[]>([]);

  async function connect(action: Parameters<typeof connectRe0>[0]) {
    setBusy(true);
    try {
      const { result } = await connectRe0(action);
      setMessage(result.message);
      setUrl(result.url?.startsWith("https://") ? result.url : "");
      if (result.ok && action !== "begin") await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "连接失败");
    } finally {
      setBusy(false);
    }
  }

  async function records() {
    try {
      const { items } = await pluginData("re0");
      const rows = items.filter(item => item.collection === "unlock-history")
        .map(item => item.value as Record<string, string>)
        .sort((a, b) => Date.parse(b.Time) - Date.parse(a.Time));
      setHistory(rows.map(row => [
        new Date(row.Time).toLocaleString(), row.Title, row.Episodes || (Number(row.Season) > 0 ? "第 " + row.Season + " 季" : ""),
        row.Points + " 积分", row.State, row.Transfer ? "处理" + row.Transfer : ""
      ].filter(Boolean).join(" · ")));
      setMessage(rows.length ? "" : "暂无积分记录");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "读取失败");
    }
  }

  return <section className="grid gap-2 border-t pt-3 text-xs">
    <p>{enabled ? "更改接入方式或站点后，先保存配置。登录成功后点击「完成连接」。" : "请先启用 RE0 插件。"}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!enabled || busy} onClick={() => void connect("begin")}>授权登录</Button>
      <Button size="sm" disabled={!enabled || busy} onClick={() => void connect("poll")}>完成连接</Button>
      <Button size="sm" disabled={!enabled || busy} onClick={() => void connect("disconnect")}>解除授权</Button>
      <Button size="sm" onClick={restore}>恢复默认站点</Button>
      <Button size="sm" onClick={() => void records()}>积分记录</Button>
    </div>
    {url && <a className="underline" href={url} target="_blank" rel="noreferrer">打开 RE0 授权页</a>}
    <p role="status">{busy ? "正在连接…" : message}</p>
    <div className="max-h-44 overflow-y-auto">{history.map((line, index) => <p key={index} className="py-1">{line}</p>)}</div>
  </section>;
}

function fieldText(field: ConfigField, values: Record<string, unknown>) {
  return String(values[field.key] ?? field.defaultValue ?? "");
}

function testResultDetails(details: unknown) {
  if (!details || typeof details !== "object" || Array.isArray(details)) return "";
  const record = details as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record.latencyMs === "number") parts.push(`耗时 ${record.latencyMs} ms`);
  if (typeof record.status === "string" && record.status.trim()) parts.push(`状态：${record.status.trim()}`);
  if (typeof record.plugins === "number") parts.push(`${record.plugins} 个插件`);
  if (typeof record.channels === "number") parts.push(`${record.channels} 个频道`);
  if (typeof record.results === "number") parts.push(`${record.results} 条结果`);
  return parts.join("，");
}

export function PluginSettingsDialog({
  plugin,
  open,
  onOpenChange,
  onSaved
}: {
  plugin: PluginRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [secretConfigured, setSecretConfigured] = useState<Record<string, boolean>>({});
  const [clearedSecrets, setClearedSecrets] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const [testResult, setTestResult] = useState<PluginTestResult | null>(null);

  const fields = plugin.manifest.configFields ?? [];
  const isResourceSource = plugin.manifest.type === "resource-source";

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    setSecrets({});
    setClearedSecrets({});
    setTestResult(null);
    getPlugin(plugin.id)
      .then((row) => {
        if (cancelled) return;
        setValues(row.config?.values ?? {});
        setSecretConfigured(row.config?.secretConfigured ?? {});
      })
      .catch((caught) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : "加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, plugin.id]);

  function validateFields(forTest: boolean) {
    for (const field of fields) {
      if (field.type === "cron") {
        const value = fieldText(field, values).trim();
        if (!value && !field.required) continue;
        const message = validateCron(value);
        if (message) return `${field.label}：${message}`;
        continue;
      }
      if (field.secret) {
        if (!forTest || !field.required) continue;
        const available =
          !clearedSecrets[field.key] &&
          Boolean((secrets[field.key] ?? "").trim() || secretConfigured[field.key]);
        if (!available) return `请填写${field.label}。`;
        continue;
      }
      if (!field.required) continue;
      const value = values[field.key] ?? field.defaultValue;
      if (value === undefined || value === null || String(value).trim() === "") {
        return `${field.label}不能为空。`;
      }
    }
    return "";
  }

  async function save() {
    const validation = validateFields(false);
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payloadValues = { ...values };
      const clearSecrets: string[] = [];
      for (const field of fields) {
        if (!field.secret) continue;
        const draft = (secrets[field.key] ?? "").trim();
        if (draft && !clearedSecrets[field.key]) {
          payloadValues[field.key] = draft;
        } else {
          delete payloadValues[field.key];
        }
        if (clearedSecrets[field.key]) clearSecrets.push(field.key);
      }
      await savePluginConfig(plugin.id, { values: payloadValues, clearSecrets });
      setSecrets({});
      setClearedSecrets({});
      setTestResult(null);
      toast.success("配置已保存");
      const row = await getPlugin(plugin.id);
      setValues(row.config?.values ?? {});
      setSecretConfigured(row.config?.secretConfigured ?? {});
      await onSaved();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "保存失败";
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    const validation = validateFields(true);
    if (validation) {
      setTestResult({ ok: false, message: validation });
      return;
    }
    const config: Record<string, unknown> = {};
    const draftSecrets: Record<string, string> = {};
    for (const field of fields) {
      if (field.secret) {
        const draft = (secrets[field.key] ?? "").trim();
        if (clearedSecrets[field.key]) {
          draftSecrets[field.key] = "";
        } else if (draft) {
          draftSecrets[field.key] = draft;
        }
        continue;
      }
      const value = values[field.key] ?? field.defaultValue;
      if (value !== undefined) config[field.key] = value;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const response = await testPlugin(plugin.id, { config, secrets: draftSecrets });
      const result = response.result ?? { ok: false, message: "连接测试失败。" };
      setTestResult({
        ok: result.ok,
        message: result.message || (result.ok ? "连接成功" : "连接失败"),
        details: result.details
      });
    } catch (caught) {
      setTestResult({
        ok: false,
        message: caught instanceof Error ? caught.message : "连接测试失败。"
      });
    } finally {
      setTesting(false);
    }
  }

  function setFieldValue(field: ConfigField, value: unknown) {
    if (field.secret) {
      setSecrets((current) => ({ ...current, [field.key]: String(value ?? "") }));
    } else {
      setValues((current) => ({ ...current, [field.key]: value }));
    }
    setTestResult(null);
  }

  function toggleClearSecret(field: ConfigField, checked: boolean) {
    setClearedSecrets((current) => {
      const next = { ...current };
      if (checked) next[field.key] = true;
      else delete next[field.key];
      return next;
    });
    if (checked) {
      setSecrets((current) => ({ ...current, [field.key]: "" }));
    }
    setTestResult(null);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving && !testing) onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[85vh] w-[min(640px,calc(100vw-32px))] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{plugin.manifest.name} 设置</DialogTitle>
          <DialogDescription>只保存当前插件自身参数。</DialogDescription>
        </DialogHeader>
        {loading ? (
          <Loading />
        ) : (
          <>
            <ErrorBox message={error} />
            <div className="grid gap-3 md:grid-cols-2">
              {fields.map((field) => (
                <div
                  className={`flex flex-col gap-1.5 ${field.type === "textarea" ? "md:col-span-2" : ""}`}
                  key={field.key}
                >
                  <span className="text-xs font-medium text-ink-secondary">
                    {field.label}
                    {field.required ? <span className="text-danger"> *</span> : null}
                  </span>
                  {field.type === "cron" ? (
                    <CronField
                      label={field.label}
                      value={fieldText(field, values)}
                      help={field.help}
                      onChange={(next) => setFieldValue(field, next)}
                    />
                  ) : field.type === "boolean" ? (
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={Boolean(values[field.key] ?? field.defaultValue)}
                        onCheckedChange={(checked) => setFieldValue(field, checked)}
                      />
                      <span className="text-xs text-ink-muted">
                        {Boolean(values[field.key] ?? field.defaultValue) ? "已启用" : "已停用"}
                      </span>
                    </div>
                  ) : field.type === "select" && (field.options?.length ?? 0) > 0 ? (
                    <div className="relative">
                      <Input
                        className="pr-9"
                        value={
                          field.secret
                            ? secrets[field.key] ?? ""
                            : fieldText(field, values)
                        }
                        placeholder={field.help || field.label}
                        disabled={field.secret && clearedSecrets[field.key] === true}
                        onChange={(event) => setFieldValue(field, event.target.value)}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="absolute inset-y-0 right-0 grid w-9 place-items-center text-ink-muted hover:text-ink"
                            aria-label={`选择${field.label}`}
                          >
                            <ChevronDown className="size-4" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          {(field.options ?? []).map((option) => (
                            <DropdownMenuItem
                              key={option}
                              onSelect={() => setFieldValue(field, option)}
                            >
                              {option}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ) : field.type === "textarea" ? (
                    <Textarea
                      value={
                        field.secret
                          ? secrets[field.key] ?? ""
                          : fieldText(field, values)
                      }
                      placeholder={
                        field.secret && secretConfigured[field.key]
                          ? "已配置，留空不修改"
                          : field.help
                      }
                      disabled={field.secret && clearedSecrets[field.key] === true}
                      onChange={(event) => setFieldValue(field, event.target.value)}
                    />
                  ) : (
                    <Input
                      type={
                        field.secret
                          ? "pass" + "word"
                          : field.type === "number"
                            ? "number"
                            : field.type === "url"
                              ? "url"
                              : "text"
                      }
                      value={
                        field.secret
                          ? secrets[field.key] ?? ""
                          : fieldText(field, values)
                      }
                      placeholder={
                        field.secret && secretConfigured[field.key]
                          ? "已配置，留空不修改"
                          : field.help
                      }
                      disabled={field.secret && clearedSecrets[field.key] === true}
                      onChange={(event) => setFieldValue(field, event.target.value)}
                    />
                  )}
                  {field.secret && secretConfigured[field.key] ? (
                    <label className="flex items-center gap-2 text-xs text-ink-secondary">
                      <input
                        type="checkbox"
                        checked={clearedSecrets[field.key] === true}
                        onChange={(event) => toggleClearSecret(field, event.target.checked)}
                      />
                      清除已保存的{field.label}
                    </label>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              {isResourceSource ? (
                <Button size="sm" onClick={() => void runTest()} disabled={testing || saving}>
                  {testing ? <LoaderCircle className="animate-spin" /> : <Wifi />}
                  {testing ? "测试中…" : "测试连接"}
                </Button>
              ) : (
                <span />
              )}
              <Button variant="primary" size="sm" disabled={saving || testing} onClick={() => void save()}>
                {saving ? <LoaderCircle className="animate-spin" /> : null}
                {saving ? "保存中…" : "保存配置"}
              </Button>
            </div>
            {plugin.id === "re0" && (
              <Re0Connection enabled={plugin.enabled} onSaved={onSaved}
                restore={() => setValues(current => ({ ...current, site: "https://re0.me" }))} />
            )}
            {testResult ? (
              <span
                className={`mt-2 flex items-start gap-1.5 text-[11px] ${testResult.ok ? "text-success" : "text-danger"}`}
              >
                {testResult.ok ? (
                  <CircleCheck className="mt-0.5 size-3.5 shrink-0" />
                ) : (
                  <CircleX className="mt-0.5 size-3.5 shrink-0" />
                )}
                <span>
                  {testResult.message}
                  {testResultDetails(testResult.details)
                    ? `：${testResultDetails(testResult.details)}`
                    : ""}
                </span>
              </span>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
