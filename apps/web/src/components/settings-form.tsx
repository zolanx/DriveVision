"use client";

import { useEffect, useRef, useState } from "react";
import {
  CUSTOM_DIRECTORY_PRESETS,
  MOVIE_NAMING_FIELDS,
  type CustomDirectoryPreset,
  type RestrictedRatingScope
} from "@drivevision/core";
import {
  Bell,
  CircleCheck,
  CircleX,
  Clock,
  Database,
  FileVideo,
  FolderTree,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  Tags,
  Trash2,
  Wifi,
  X
} from "lucide-react";
import type { NotificationSettingsView } from "@/lib/notifications.server";
import type {
  MetadataProviderSettingsView,
  SettingsUpdate,
  SettingsView,
  StrmPlaybackMode
} from "@/lib/settings.server";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  ModelSettings,
  toEditableModelConfigs,
  toModelConfigUpdateInputs,
  type EditableModelConfig,
  type ModelSettingsHandle
} from "@/components/model-settings";
import { MultiSelectMenu } from "@/components/multi-select-menu";
import { NamingPartsBuilder } from "@/components/naming-parts-builder";
import { NumberInput } from "@/components/number-input";
import { SelectMenu } from "@/components/select-menu";
import { NotificationSettings } from "@/components/notification-settings";
import { useToast } from "@/components/toast";

const tabs = [
  { id: "system", label: "系统", icon: Settings2 },
  { id: "inspection", label: "巡检", icon: RefreshCw },
  { id: "library", label: "媒体库", icon: FolderTree },
  { id: "strm", label: "STRM", icon: FileVideo },
  { id: "resources", label: "资源", icon: Database },
  { id: "notifications", label: "通知", icon: Bell },
  { id: "metadata", label: "搜索 & 订阅", icon: Tags }
] as const;

type SettingsTab = (typeof tabs)[number]["id"];
type SettingsSaveGroup =
  | Exclude<SettingsTab, "notifications">
  | "model"
  | "inspectionPreferences"
  | "naming";

const saveNotices: Record<SettingsSaveGroup, string> = {
  system:
    "基础设置已保存。新地址会用于后续通知与 STRM；STRM 已启用时会自动重建全部文件。",
  inspection: "巡检设置已保存。",
  inspectionPreferences: "巡检偏好已保存。",
  library: "媒体库设置已保存。目录变更不会自动移动已有文件。",
  strm: "STRM 设置已保存。",
  model: "模型设置已保存，切换的模型从下一次请求生效。",
  resources: "资源设置已保存，PanSou 与聚影配置从下一次请求生效。",
  metadata: "搜索数据源已保存，从下一次请求生效。",
  naming:
    "整理命名已保存。新规则用于后续入库与手动重新整理，不会自动重命名已有文件。"
};

const subtitleLanguageOptions = [
  { value: "zh-CN", label: "简体中文", description: "zh-CN" },
  { value: "zh-TW", label: "繁体中文", description: "zh-TW" },
  { value: "en", label: "英文", description: "en" },
  { value: "fr", label: "法语", description: "fr" },
  { value: "de", label: "德语", description: "de" },
  { value: "ja", label: "日本语", description: "ja" }
];

const restrictedRatingScopeOptions = [
  {
    value: "source",
    label: "A：来源国家（地区）分级规则",
    description: "只依据来源国家（地区）判断是否为限制级"
  },
  {
    value: "all",
    label: "B：所有国家（地区）分级规则",
    description: "汇总所有国家（地区），只要有一个是限制级就判断为限制级"
  }
];

const MAX_INSPECTION_TIMES = 8;

const movieNamingSampleValues = {
  titleZh: "示例电影",
  titleEn: "Sample Movie",
  year: 2026,
  resolution: "1080p",
  source: "WEB-DL",
  videoCodec: "H264",
  audioCodec: "AAC"
};

function nextAvailableInspectionTime(times: string[]): string {
  for (let hour = 0; hour < 24; hour += 1) {
    const candidate = `${String(hour).padStart(2, "0")}:00`;
    if (!times.includes(candidate)) {
      return candidate;
    }
  }
  return "";
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

type ResourceDialogKind = "pansou" | "jying";

interface ResourceDraftSnapshot {
  panSouEnabled: boolean;
  panSouBaseUrl: string;
  jyingEnabled: boolean;
  jyingApiKey: string;
  clearJyingApiKey: boolean;
}

function metadataSecretState(provider: MetadataProviderSettingsView): {
  label: string;
  tone: string;
} {
  const secretFields = provider.fields.filter((field) => field.secret);
  if (secretFields.length === 0) {
    return { label: "无需密钥", tone: "badge-muted" };
  }
  const configured = secretFields.filter(
    (field) => provider.secretConfigured[field.key]
  ).length;
  if (configured === 0) {
    return { label: "未配置", tone: "badge-muted" };
  }
  if (configured === secretFields.length) {
    return { label: "已配置", tone: "badge-success" };
  }
  return {
    label: `${configured}/${secretFields.length} 已配置`,
    tone: "badge-warning"
  };
}

function metadataCapabilitySummary(
  provider: MetadataProviderSettingsView
): string {
  return [
    provider.capabilities.discover ? "发现" : "",
    provider.capabilities.search ? "搜索" : "",
    provider.capabilities.detail ? "详情" : "",
    provider.capabilities.season ? "季集" : "",
    provider.capabilities.imageUrl ? "图片" : ""
  ]
    .filter(Boolean)
    .join(" · ");
}

export function SettingsForm({
  initial,
  notificationSettings
}: {
  initial: SettingsView;
  notificationSettings: NotificationSettingsView;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("inspection");
  const [appBaseUrl, setAppBaseUrl] = useState(initial.appBaseUrl);
  const [libraryRoot, setLibraryRoot] = useState(initial.libraryRoot);
  const [strmEnabled, setStrmEnabled] = useState(initial.strmEnabled);
  const [strmRoot, setStrmRoot] = useState(initial.strmRoot);
  const [strmPlaybackMode, setStrmPlaybackMode] = useState<StrmPlaybackMode>(
    initial.strmPlaybackMode
  );
  const [strmRebuilding, setStrmRebuilding] = useState(false);
  const [customDirectoryRules, setCustomDirectoryRules] = useState(
    initial.customDirectoryRules
  );
  const [restrictedRatingScope, setRestrictedRatingScope] =
    useState<RestrictedRatingScope>(initial.restrictedRatingScope);
  const [inspectionTimes, setInspectionTimes] = useState(initial.inspectionTimes);
  const [inspectionTimeDraft, setInspectionTimeDraft] = useState(() =>
    nextAvailableInspectionTime(initial.inspectionTimes)
  );
  const [inspectionTimeError, setInspectionTimeError] = useState("");
  const [concurrency, setConcurrency] = useState(String(initial.inspectionConcurrency));
  const [modelConfigs, setModelConfigs] = useState<EditableModelConfig[]>(() =>
    toEditableModelConfigs(initial.modelConfigs)
  );
  const [activeModelId, setActiveModelId] = useState(initial.activeModelId);
  const modelSettingsRef = useRef<ModelSettingsHandle>(null);
  const [panSouEnabled, setPanSouEnabled] = useState(initial.panSouEnabled);
  const [panSouBaseUrl, setPanSouBaseUrl] = useState(initial.panSouBaseUrl);
  const [panSouTesting, setPanSouTesting] = useState(false);
  const [panSouTestResult, setPanSouTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [jyingEnabled, setJyingEnabled] = useState(initial.jyingEnabled);
  const [jyingApiKey, setJyingApiKey] = useState("");
  const [jyingApiKeyConfigured, setJyingApiKeyConfigured] = useState(
    initial.jyingApiKeyConfigured
  );
  const [clearJyingApiKey, setClearJyingApiKey] = useState(false);
  const [jyingTesting, setJyingTesting] = useState(false);
  const [jyingTestResult, setJyingTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [searchMetadataSources, setSearchMetadataSources] = useState(
    initial.searchMetadataSources
  );
  const [metadataProviders, setMetadataProviders] = useState(
    initial.metadataProviders
  );
  const [clearingMetadataCache, setClearingMetadataCache] = useState(false);
  const [clearMetadataCacheOpen, setClearMetadataCacheOpen] = useState(false);
  const [resourceDialog, setResourceDialog] =
    useState<ResourceDialogKind | null>(null);
  const resourceDialogRef = useRef<HTMLDialogElement>(null);
  const resourceSnapshotRef = useRef<ResourceDraftSnapshot | null>(null);
  const [subtitleLanguages, setSubtitleLanguages] = useState(initial.subtitleLanguages);
  const [sourcePreferences, setSourcePreferences] = useState(
    initial.sourcePreferences.join(", ")
  );
  const [movieNamingParts, setMovieNamingParts] = useState(
    initial.movieNamingParts
  );
  const [namingParts, setNamingParts] = useState(initial.namingParts);
  const [episodePadding, setEpisodePadding] = useState(initial.episodePadding);
  const [episodePaddingFields, setEpisodePaddingFields] = useState(
    initial.episodePaddingFields
  );
  const [pendingGroup, setPendingGroup] = useState<SettingsSaveGroup | null>(
    null
  );
  const [inspectionTriggering, setInspectionTriggering] = useState(false);
  const [messageGroup, setMessageGroup] = useState<SettingsSaveGroup | null>(
    null
  );
  const [pendingCustomDirectoryPreset, setPendingCustomDirectoryPreset] =
    useState<CustomDirectoryPreset | null>(null);
  const [error, setError] = useState("");
  const toast = useToast();
  const modelReady = modelConfigs.some((model) => model.id === activeModelId);
  const enabledResourceSources = [
    panSouEnabled ? "PanSou" : "",
    jyingEnabled ? "聚影" : ""
  ].filter(Boolean);
  const jyingKeyAvailable =
    !clearJyingApiKey && Boolean(jyingApiKey.trim() || jyingApiKeyConfigured);
  const metadataSearchSourceOptions = metadataProviders
    .filter((provider) => provider.capabilities.search)
    .map((provider) => ({
      value: provider.id,
      label: provider.name,
      description: provider.description
    }));

  useEffect(() => {
    const resourceElement = resourceDialogRef.current;
    if (resourceElement) {
      if (resourceDialog) {
        if (!resourceElement.open) {
          resourceElement.showModal();
        }
      } else if (resourceElement.open) {
        resourceElement.close();
      }
    }

    if (!resourceDialog) {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [resourceDialog]);

  function openResourceDialog(kind: ResourceDialogKind) {
    resourceSnapshotRef.current = {
      panSouEnabled,
      panSouBaseUrl,
      jyingEnabled,
      jyingApiKey,
      clearJyingApiKey
    };
    setError("");
    setMessageGroup(null);
    setPanSouTestResult(null);
    setJyingTestResult(null);
    setResourceDialog(kind);
  }

  function closeResourceDialog() {
    const snapshot = resourceSnapshotRef.current;
    if (snapshot) {
      setPanSouEnabled(snapshot.panSouEnabled);
      setPanSouBaseUrl(snapshot.panSouBaseUrl);
      setJyingEnabled(snapshot.jyingEnabled);
      setJyingApiKey(snapshot.jyingApiKey);
      setClearJyingApiKey(snapshot.clearJyingApiKey);
    }
    resourceSnapshotRef.current = null;
    setResourceDialog(null);
    setPanSouTestResult(null);
    setJyingTestResult(null);
    setError("");
  }

  function finishResourceDialog() {
    resourceSnapshotRef.current = null;
    setResourceDialog(null);
    setPanSouTestResult(null);
    setJyingTestResult(null);
    setError("");
  }

  function addInspectionTime() {
    if (!/^\d{2}:\d{2}$/.test(inspectionTimeDraft)) {
      setInspectionTimeError("请选择有效的巡检时间。");
      return;
    }
    if (inspectionTimes.includes(inspectionTimeDraft)) {
      setInspectionTimeError("该巡检时间已存在。");
      return;
    }
    if (inspectionTimes.length >= MAX_INSPECTION_TIMES) {
      setInspectionTimeError(`最多添加 ${MAX_INSPECTION_TIMES} 个巡检时间。`);
      return;
    }
    const nextTimes = [...inspectionTimes, inspectionTimeDraft].sort((left, right) =>
      left.localeCompare(right)
    );
    setInspectionTimes(nextTimes);
    setInspectionTimeDraft(nextAvailableInspectionTime(nextTimes));
    setInspectionTimeError("");
  }

  function removeInspectionTime(time: string) {
    if (inspectionTimes.length === 1) {
      setInspectionTimeError("至少保留 1 个巡检时间。");
      return;
    }
    setInspectionTimes((current) => current.filter((item) => item !== time));
    setInspectionTimeError("");
  }

  function applyCustomDirectoryPreset() {
    if (!pendingCustomDirectoryPreset) return;
    setCustomDirectoryRules(pendingCustomDirectoryPreset.rules);
    setMessageGroup("library");
    setError("");
    toast.success(
      `已载入「${pendingCustomDirectoryPreset.name}」，保存后对新媒体生效。`
    );
    setPendingCustomDirectoryPreset(null);
  }

  async function testPanSou() {
    const baseUrl = panSouBaseUrl.trim();
    if (!baseUrl) {
      setPanSouTestResult({ ok: false, message: "请先填写 PanSou 地址。" });
      return;
    }
    setPanSouTesting(true);
    setPanSouTestResult(null);
    try {
      const response = await fetch("/api/settings/pansou/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseUrl })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: {
          latencyMs: number;
          health: {
            status: string;
            plugins: string[];
            channels: string[];
          };
        };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setPanSouTestResult({
          ok: false,
          message: `盘搜不可用：${payload.error?.message ?? "连接测试失败。"}`
        });
        return;
      }
      const { latencyMs, health } = payload.data;
      if (health.status.toLowerCase() !== "ok") {
        setPanSouTestResult({
          ok: false,
          message: `盘搜服务可达，但返回状态：${health.status}。`
        });
        return;
      }
      const details = [
        health.plugins.length ? `${health.plugins.length} 个插件` : "",
        health.channels.length ? `${health.channels.length} 个频道` : ""
      ]
        .filter(Boolean)
        .join("、");
      setPanSouTestResult({
        ok: true,
        message: `盘搜可用：耗时 ${latencyMs} ms${details ? `，已加载 ${details}。` : "。"}`
      });
    } catch {
      setPanSouTestResult({ ok: false, message: "网络请求失败，请稍后重试。" });
    } finally {
      setPanSouTesting(false);
    }
  }

  async function testJying() {
    if (clearJyingApiKey) {
      setJyingTestResult({ ok: false, message: "已选择清除聚影 API Key。" });
      return;
    }
    const apiKey = jyingApiKey.trim();
    if (!apiKey && !jyingApiKeyConfigured) {
      setJyingTestResult({ ok: false, message: "请先填写聚影 API Key。" });
      return;
    }
    setJyingTesting(true);
    setJyingTestResult(null);
    try {
      const response = await fetch("/api/settings/jying/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(apiKey ? { apiKey } : {})
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: {
          latencyMs: number;
          results: number;
        };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        setJyingTestResult({
          ok: false,
          message: `聚影不可用：${payload.error?.message ?? "连接测试失败。"}`
        });
        return;
      }
      setJyingTestResult({
        ok: true,
        message: `聚影可用：耗时 ${payload.data.latencyMs} ms，测试查询返回 ${payload.data.results} 条影片。`
      });
    } catch {
      setJyingTestResult({ ok: false, message: "网络请求失败，请稍后重试。" });
    } finally {
      setJyingTesting(false);
    }
  }

  async function rebuildStrm() {
    setStrmRebuilding(true);
    try {
      const response = await fetch("/api/strm/rebuild", { method: "POST" });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: {
          generated: number;
          failed: number;
          unsupported: number;
          skipped: number;
        };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "重新生成失败。");
        return;
      }
      const message = `已生成 ${payload.data.generated} 个，失败 ${payload.data.failed} 个，不支持 ${payload.data.unsupported} 个，跳过 ${payload.data.skipped} 个。`;
      if (payload.data.failed > 0) {
        toast.warning(message);
      } else {
        toast.success(message);
      }
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setStrmRebuilding(false);
    }
  }

  function buildMetadataUpdate(): SettingsUpdate {
    return { searchMetadataSources };
  }

  function buildGroupUpdate(group: SettingsSaveGroup): SettingsUpdate {
    switch (group) {
      case "system":
        return { appBaseUrl };
      case "inspection":
        return {
          inspectionTimes,
          inspectionConcurrency: Number(concurrency)
        };
      case "inspectionPreferences":
        return {
          subtitleLanguages,
          sourcePreferences: splitList(sourcePreferences)
        };
      case "library":
        return {
          libraryRoot,
          customDirectoryRules,
          restrictedRatingScope
        };
      case "strm":
        return { strmEnabled, strmRoot, strmPlaybackMode };
      case "model":
        return {
          modelConfigs: toModelConfigUpdateInputs(modelConfigs),
          activeModelId
        };
      case "resources":
        return {
          panSouEnabled,
          panSouBaseUrl,
          jyingEnabled,
          jyingApiKey: clearJyingApiKey
            ? ""
            : jyingApiKey.trim() || undefined
        };
      case "metadata":
        return buildMetadataUpdate();
      case "naming":
        return {
          movieNamingParts,
          namingParts,
          episodePadding,
          episodePaddingFields
        };
    }
  }

  async function saveGroup(group: SettingsSaveGroup): Promise<boolean> {
    setMessageGroup(group);
    if (group === "model" && !modelReady) {
      setActiveTab("inspection");
      setError("请选择一个模型。");
      return false;
    }
    if (group === "naming") {
      if (!movieNamingParts.some((part) => part.type === "field")) {
        setActiveTab("library");
        setError("请至少添加一个电影命名元数据。");
        return false;
      }
      if (!namingParts.some((part) => part.type === "field")) {
        setActiveTab("library");
        setError("请至少添加一个剧集命名元数据。");
        return false;
      }
    }
    setPendingGroup(group);
    setError("");
    const input = buildGroupUpdate(group);
    try {
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input)
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: SettingsView;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok || !payload.data) {
        toast.error(payload.error?.message ?? "保存失败。");
        return false;
      }
      const saved = payload.data;
      switch (group) {
        case "system":
          setAppBaseUrl(saved.appBaseUrl);
          break;
        case "inspection":
          setInspectionTimes(saved.inspectionTimes);
          setInspectionTimeDraft(nextAvailableInspectionTime(saved.inspectionTimes));
          setInspectionTimeError("");
          setConcurrency(String(saved.inspectionConcurrency));
          break;
        case "inspectionPreferences":
          setSubtitleLanguages(saved.subtitleLanguages);
          setSourcePreferences(saved.sourcePreferences.join(", "));
          break;
        case "library":
          setLibraryRoot(saved.libraryRoot);
          setCustomDirectoryRules(saved.customDirectoryRules);
          setRestrictedRatingScope(saved.restrictedRatingScope);
          break;
        case "strm":
          setStrmEnabled(saved.strmEnabled);
          setStrmRoot(saved.strmRoot);
          setStrmPlaybackMode(saved.strmPlaybackMode);
          break;
        case "model":
          setModelConfigs(toEditableModelConfigs(saved.modelConfigs));
          setActiveModelId(saved.activeModelId);
          break;
        case "resources":
          setPanSouEnabled(saved.panSouEnabled);
          setPanSouBaseUrl(saved.panSouBaseUrl);
          setJyingEnabled(saved.jyingEnabled);
          setJyingApiKey("");
          setJyingApiKeyConfigured(saved.jyingApiKeyConfigured);
          setClearJyingApiKey(false);
          setJyingTestResult(null);
          break;
        case "metadata":
          setSearchMetadataSources(saved.searchMetadataSources);
          setMetadataProviders(saved.metadataProviders);
          break;
        case "naming":
          setMovieNamingParts(saved.movieNamingParts);
          setNamingParts(saved.namingParts);
          setEpisodePadding(saved.episodePadding);
          setEpisodePaddingFields(saved.episodePaddingFields);
          break;
      }
      toast.success(saveNotices[group]);
      return true;
    } catch {
      toast.error("网络请求失败，请稍后重试。");
      return false;
    } finally {
      setPendingGroup(null);
    }
  }

  async function saveResourceDialog() {
    if (resourceDialog === "pansou" && !panSouBaseUrl.trim()) {
      setError("请填写 PanSou 地址。");
      return;
    }
    const saved = await saveGroup("resources");
    if (saved) {
      finishResourceDialog();
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (activeTab === "notifications") {
      return;
    }
    if (document.activeElement instanceof HTMLElement) {
      if (document.activeElement.closest(".settings-model-section")) {
        return;
      }
      if (
        document.activeElement.closest(".settings-inspection-preferences")
      ) {
        void saveGroup("inspectionPreferences");
        return;
      }
      if (document.activeElement.closest(".settings-naming-section")) {
        void saveGroup("naming");
        return;
      }
    }
    void saveGroup(activeTab);
  }

  async function triggerInspectionNow() {
    setInspectionTriggering(true);
    setMessageGroup("inspection");
    setError("");
    try {
      const response = await fetch("/api/inspections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trigger: "manual" })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { runId: number; tasks: number; status: string };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "巡检触发失败。");
        return;
      }
      const tasks = payload.data?.tasks ?? 0;
      toast.success(
        tasks > 0
          ? `巡检已启动，共 ${tasks} 个任务。`
          : "巡检已创建；当前没有活跃订阅。"
      );
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setInspectionTriggering(false);
    }
  }

  function renderMessages(group: SettingsSaveGroup) {
    if (messageGroup !== group || !error) {
      return null;
    }
    return (
      <div className="settings-messages" aria-live="polite">
        <div className="error-box">{error}</div>
      </div>
    );
  }

  async function clearMetadataCache() {
    setClearingMetadataCache(true);
    setMessageGroup("metadata");
    setError("");
    try {
      const response = await fetch("/api/settings/metadata-cache", {
        method: "DELETE"
      });
      const payload = (await response.json()) as {
        ok: boolean;
        data?: { deleted: number };
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        toast.error(payload.error?.message ?? "清理元数据缓存失败。");
        return;
      }
      toast.success(
        `元数据缓存已清理，共删除 ${payload.data?.deleted ?? 0} 条记录。`
      );
    } catch {
      toast.error("网络请求失败，请稍后重试。");
    } finally {
      setClearingMetadataCache(false);
      setClearMetadataCacheOpen(false);
    }
  }

  return (
    <form className="settings-form" onSubmit={handleSubmit}>
      <div className="settings-tabs" role="tablist" aria-label="设置分组">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`settings-tab-${tab.id}`}
              className={`settings-tab${active ? " active" : ""}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="settings-panel"
              disabled={pendingGroup !== null}
              onClick={() => {
                setActiveTab(tab.id);
                setMessageGroup(null);
                setError("");
              }}
            >
              <Icon size={17} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div
        className={`settings-panel${
          activeTab === "inspection" || activeTab === "library"
            ? " settings-panel-split"
            : ""
        }${activeTab === "notifications" ? " settings-panel-notifications" : ""}`}
        id="settings-panel"
        role="tabpanel"
        aria-labelledby={`settings-tab-${activeTab}`}
      >
        {activeTab === "inspection" ? (
          <>
            <section className="settings-section-card">
              <div className="settings-section-head">
                <div>
                  <h2>任务</h2>
                  <p>设置每日触发时间和同时执行任务数。</p>
                </div>
              </div>
              <div className="settings-grid">
                <div className="field full">
                  <label id="inspection-times-label">巡检时间</label>
                  <div
                    className="time-tag-list"
                    role="group"
                    aria-labelledby="inspection-times-label"
                  >
                    {inspectionTimes.map((time) => (
                      <span className="time-tag" key={time}>
                        <Clock size={16} />
                        <span>{time}</span>
                        <button
                          className="time-tag-remove"
                          type="button"
                          aria-label={`删除巡检时间 ${time}`}
                          onClick={() => removeInspectionTime(time)}
                        >
                          <X size={15} strokeWidth={2.5} />
                        </button>
                      </span>
                    ))}
                    <div className="time-add-inline">
                      <input
                        className="time-add-input"
                        type="time"
                        step={60}
                        value={inspectionTimeDraft}
                        onChange={(event) => {
                          setInspectionTimeDraft(event.target.value);
                          setInspectionTimeError("");
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addInspectionTime();
                          }
                        }}
                        disabled={inspectionTimes.length >= MAX_INSPECTION_TIMES}
                        aria-label="新的巡检时间"
                      />
                      <button
                        className="time-add-button"
                        type="button"
                        disabled={
                          inspectionTimes.length >= MAX_INSPECTION_TIMES ||
                          !inspectionTimeDraft
                        }
                        onClick={addInspectionTime}
                      >
                        <Plus size={15} strokeWidth={2.4} />
                        添加
                      </button>
                    </div>
                  </div>
                  {inspectionTimeError ? (
                    <span className="field-error" role="status">
                      {inspectionTimeError}
                    </span>
                  ) : null}
                  <span className="field-hint">
                    北京时间，至少保留 1 个、最多 {MAX_INSPECTION_TIMES} 个；输入时间后点击「添加时间」，点击标签右侧 × 删除。
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="concurrency">同时巡检任务数</label>
                  <NumberInput
                    id="concurrency"
                    label="同时巡检任务数"
                    value={concurrency}
                    onChange={setConcurrency}
                    min={1}
                    max={10}
                    required
                    ariaDescribedBy="concurrency-hint"
                  />
                  <span className="field-hint" id="concurrency-hint">
                    每个网盘账号一次只处理一个任务，不同账号可同时进行。
                  </span>
                </div>
              </div>
              <div className="settings-group-save">
                <button
                  className="button"
                  type="submit"
                  disabled={pendingGroup !== null}
                >
                  {pendingGroup === "inspection" ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  保存
                </button>
                <button
                  className="button-secondary"
                  type="button"
                  disabled={pendingGroup !== null || inspectionTriggering}
                  onClick={() => void triggerInspectionNow()}
                >
                  {inspectionTriggering ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <RefreshCw size={16} />
                  )}
                  立即巡检
                </button>
                {renderMessages("inspection")}
              </div>
            </section>
            <section className="settings-section-card settings-inspection-preferences">
              <div className="settings-section-head">
                <div>
                  <h2>偏好</h2>
                  <p>决定巡检时的字幕筛选和候选排序。</p>
                </div>
              </div>
              <div className="settings-grid">
                <div className="field full settings-field-compact">
                  <label htmlFor="subtitle-languages">字幕语言</label>
                  <MultiSelectMenu
                    id="subtitle-languages"
                    values={subtitleLanguages}
                    onChange={setSubtitleLanguages}
                    options={subtitleLanguageOptions}
                    ariaDescribedBy="subtitle-languages-hint"
                  />
                  <span className="field-hint" id="subtitle-languages-hint">
                    可多选，顺序即优先级。
                  </span>
                </div>
                <div className="field full">
                  <label htmlFor="source-preferences">片源偏好</label>
                  <input
                    id="source-preferences"
                    value={sourcePreferences}
                    onChange={(event) =>
                      setSourcePreferences(event.target.value)
                    }
                    placeholder="1080p, WEB-DL, BluRay"
                  />
                  <span className="field-hint">
                    优先根据偏好挑选片源。
                  </span>
                </div>
              </div>
              <div className="settings-group-save">
                <button
                  className="button"
                  type="button"
                  aria-label="保存巡检偏好"
                  disabled={pendingGroup !== null}
                  onClick={() => void saveGroup("inspectionPreferences")}
                >
                  {pendingGroup === "inspectionPreferences" ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  保存
                </button>
                {renderMessages("inspectionPreferences")}
              </div>
            </section>
            <section
              className="settings-section-card settings-model-section"
              aria-label="模型设置"
            >
              <ModelSettings
                models={modelConfigs}
                activeModelId={activeModelId}
                onModelsChange={setModelConfigs}
                onActiveModelIdChange={setActiveModelId}
                ref={modelSettingsRef}
              />
              <div className="settings-group-save">
                <button
                  className="button"
                  type="button"
                  aria-label="保存模型设置"
                  disabled={pendingGroup !== null}
                  onClick={() => void saveGroup("model")}
                >
                  {pendingGroup === "model" ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  保存
                </button>
                <button
                  className="button-secondary icon-only-button"
                  type="button"
                  disabled={
                    pendingGroup !== null || modelConfigs.length >= 30
                  }
                  aria-haspopup="dialog"
                  aria-label="添加模型"
                  title="添加模型"
                  onClick={() => modelSettingsRef.current?.openAddModel()}
                >
                  <Plus size={16} aria-hidden="true" />
                </button>
                {renderMessages("model")}
              </div>
            </section>
          </>
        ) : null}

        {activeTab === "library" ? (
          <>
            <section className="settings-section-card">
              <div className="settings-section-head">
                <div>
                  <h2>分类与目录</h2>
                  <p>设置入库路径。</p>
                </div>
              </div>
              <div className="settings-grid">
                <div className="field full settings-field-compact">
                  <label htmlFor="library-root">媒体根目录</label>
                  <input
                    id="library-root"
                    value={libraryRoot}
                    onChange={(event) => setLibraryRoot(event.target.value)}
                    placeholder="/DriveVision"
                    required
                  />
                  <span className="field-hint">
                    网盘中的绝对路径。修改后不自动迁移历史文件。
                  </span>
                </div>
                <div className="field full settings-field-compact">
                  <label htmlFor="restricted-rating-scope">限制级判断规则</label>
                  <SelectMenu
                    id="restricted-rating-scope"
                    value={restrictedRatingScope}
                    onValueChange={(value) =>
                      setRestrictedRatingScope(value as RestrictedRatingScope)
                    }
                    options={restrictedRatingScopeOptions}
                    ariaDescribedBy="restricted-rating-scope-hint"
                  />
                  <span className="field-hint" id="restricted-rating-scope-hint">
                    A：只依据来源国家（地区）判断是否为限制级。B：汇总所有国家（地区），只要有一个是限制级就判断为限制级。
                    来源国家（地区）：电影取制作国家（地区），剧集取来源国家（地区）。
                  </span>
                </div>
                <div className="field full">
                  <div className="settings-field-head">
                    <div>
                      <strong>目录规则预选项</strong>
                      <span className="field-hint">
                        点击按钮覆盖下方规则，确认后需点击“保存”。
                      </span>
                    </div>
                  </div>
                  <div className="rule-preset-grid">
                    {CUSTOM_DIRECTORY_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        className="rule-preset"
                        type="button"
                        title={preset.description}
                        onClick={() => {
                          setMessageGroup(null);
                          setError("");
                          setPendingCustomDirectoryPreset(preset);
                        }}
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field full">
                  <label htmlFor="custom-directory-rules">自定义目录规则</label>
                  <textarea
                    id="custom-directory-rules"
                    className="settings-yaml-input"
                    value={customDirectoryRules}
                    onChange={(event) =>
                      setCustomDirectoryRules(event.target.value)
                    }
                    rows={20}
                    spellCheck={false}
                    required
                  />
                  <span className="field-hint">
                    YAML 键是目录，过滤键作为条件；按从上到下、深度优先命中第一个末级目录。
                    过滤键：media_type、restricted、genre_ids、original_language、country、
                    release_year。
                  </span>
                </div>
              </div>
              <div className="settings-group-save">
                <button
                  className="button"
                  type="button"
                  aria-label="保存媒体库设置"
                  disabled={pendingGroup !== null}
                  onClick={() => void saveGroup("library")}
                >
                  {pendingGroup === "library" ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  保存
                </button>
                {renderMessages("library")}
              </div>
            </section>
            <section className="settings-section-card settings-naming-section">
              <div className="settings-section-head">
                <div>
                  <h2>整理命名</h2>
                  <p>分别决定电影和剧集的入库文件命名；剧集支持集数格式。</p>
                </div>
              </div>
              <div className="settings-grid">
                <div className="field full">
                  <label id="movie-naming-parts-label">电影命名</label>
                  <NamingPartsBuilder
                    values={movieNamingParts}
                    episodePadding={episodePadding}
                    episodePaddingFields={episodePaddingFields}
                    fields={MOVIE_NAMING_FIELDS}
                    showEpisodePadding={false}
                    sampleValues={movieNamingSampleValues}
                    onChange={setMovieNamingParts}
                    onEpisodePaddingChange={setEpisodePadding}
                    onEpisodePaddingFieldsChange={setEpisodePaddingFields}
                    ariaLabelledBy="movie-naming-parts-label"
                  />
                </div>
                <div className="field full">
                  <label id="series-naming-parts-label">剧集命名</label>
                  <NamingPartsBuilder
                    values={namingParts}
                    episodePadding={episodePadding}
                    episodePaddingFields={episodePaddingFields}
                    onChange={setNamingParts}
                    onEpisodePaddingChange={setEpisodePadding}
                    onEpisodePaddingFieldsChange={setEpisodePaddingFields}
                    ariaLabelledBy="series-naming-parts-label"
                  />
                </div>
              </div>

              <div className="settings-group-save">
                <button
                  className="button"
                  type="button"
                  aria-label="保存整理命名"
                  disabled={pendingGroup !== null}
                  onClick={() => void saveGroup("naming")}
                >
                  {pendingGroup === "naming" ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  保存
                </button>
                {renderMessages("naming")}
              </div>
            </section>
          </>
        ) : null}

        {activeTab === "strm" ? (
          <>
            <div className="settings-section-head">
              <div>
                <h2>STRM</h2>
                <p>STRM 生成设置。</p>
              </div>
            </div>
            <div className="settings-grid">
              <div className="field full settings-field-compact">
                <label className="settings-checkbox" htmlFor="strm-enabled">
                  <input
                    id="strm-enabled"
                    type="checkbox"
                    checked={strmEnabled}
                    onChange={(event) => setStrmEnabled(event.target.checked)}
                  />
                  <span>启用 STRM</span>
                </label>
                <span className="field-hint">
                  开启后，新入库或重新整理的视频会生成 .strm 文件。
                </span>
              </div>
              <div className="field full settings-field-compact">
                <label htmlFor="strm-root">STRM 生成目录</label>
                <input
                  id="strm-root"
                  value={strmRoot}
                  onChange={(event) => setStrmRoot(event.target.value)}
                  placeholder="D:\STRM"
                  required={strmEnabled}
                />
                <span className="field-hint">
                  修改目录不会自动移动已有 STRM 文件。
                </span>
              </div>
              <div className="field full settings-field-compact">
                <label htmlFor="strm-playback-mode">STRM 播放方式</label>
                <SelectMenu
                  id="strm-playback-mode"
                  value={strmPlaybackMode}
                  onValueChange={(value) =>
                    setStrmPlaybackMode(value as StrmPlaybackMode)
                  }
                  options={[
                    {
                      value: "original",
                      label: "原始画质",
                      description: "播放网盘原文件"
                    },
                    {
                      value: "transcode",
                      label: "兼容模式",
                      description: "优先播放 H.264 转码流，适合电视黑屏或无法解码原片"
                    }
                  ]}
                />
                <span className="field-hint">
                  兼容模式仅对夸克生效，会按原片分辨率选择可用的 H.264
                  转码流；没有可用转码时自动回退原文件。转码会略微降低画质。
                </span>
              </div>
            </div>
          </>
        ) : null}

        {activeTab === "resources" ? (
          <>
            <div className="settings-section-head">
              <div>
                <h2>资源</h2>
                <p>
                  PanSou 与聚影可分别开启或关闭；关闭后巡检不再请求该源，开启的源结果会合并去重。
                </p>
              </div>
            </div>
            <div
              className="settings-source-grid"
              role="list"
              aria-label="资源源卡片"
            >
              <article className="settings-source-card" role="listitem">
                <button
                  type="button"
                  className="settings-source-card-main"
                  onClick={() => openResourceDialog("pansou")}
                  aria-haspopup="dialog"
                  aria-label="设置 PanSou"
                >
                  <span className="settings-source-card-head">
                    <span
                      className={`settings-source-status${
                        panSouEnabled ? " is-on" : ""
                      }`}
                      aria-hidden="true"
                    />
                    <strong className="settings-source-name">PanSou</strong>
                    <span className="settings-source-kind">盘搜</span>
                  </span>
                  <span className="settings-source-description">
                    公共盘搜或自建实例，参与巡检资源搜索。
                  </span>
                  <span className="settings-source-meta">
                    {panSouBaseUrl || "未填写地址"}
                  </span>
                  <span className="settings-source-badges">
                    <span
                      className={`badge ${
                        panSouEnabled ? "badge-success" : "badge-muted"
                      }`}
                    >
                      {panSouEnabled ? "已启用" : "已停用"}
                    </span>
                  </span>
                </button>
              </article>

              <article className="settings-source-card" role="listitem">
                <button
                  type="button"
                  className="settings-source-card-main"
                  onClick={() => openResourceDialog("jying")}
                  aria-haspopup="dialog"
                  aria-label="设置聚影"
                >
                  <span className="settings-source-card-head">
                    <span
                      className={`settings-source-status${
                        jyingEnabled && jyingKeyAvailable ? " is-on" : ""
                      }`}
                      aria-hidden="true"
                    />
                    <strong className="settings-source-name">聚影</strong>
                    <span className="settings-source-kind">个人 API</span>
                  </span>
                  <span className="settings-source-description">
                    使用个人只读 API Key 查询聚影影片资源。
                  </span>
                  <span className="settings-source-badges">
                    <span
                      className={`badge ${
                        jyingKeyAvailable ? "badge-info" : "badge-warning"
                      }`}
                    >
                      {jyingKeyAvailable ? "已配置 Key" : "待配置 Key"}
                    </span>
                    <span
                      className={`badge ${
                        jyingEnabled ? "badge-success" : "badge-muted"
                      }`}
                    >
                      {jyingEnabled ? "已启用" : "已停用"}
                    </span>
                  </span>
                </button>
              </article>
            </div>
          </>
        ) : null}

        {activeTab === "metadata" ? (
          <>
            <div className="settings-section-head">
              <div>
                <h2>搜索 &amp; 订阅</h2>
                <p>
                  选择参与搜索的元数据源；来源参数在「插件」页的插件设置中维护。
                </p>
              </div>
            </div>
            <div className="settings-search-sources-card">
              <div className="field full">
                <label htmlFor="metadata-search-sources">搜索数据源</label>
                <MultiSelectMenu
                  id="metadata-search-sources"
                  values={searchMetadataSources}
                  onChange={setSearchMetadataSources}
                  options={metadataSearchSourceOptions}
                  required
                  showOrder={false}
                  unlimitedLabel="请选择搜索数据源"
                  unlimitedDescription="尚未选择搜索数据源"
                  ariaLabel="选择搜索数据源"
                  ariaDescribedBy="metadata-search-sources-hint"
                />
              </div>
            </div>
            <h3 className="settings-subheading" id="metadata-sources-title">
              元数据源
            </h3>
            <div
              className="settings-source-grid"
              role="list"
              aria-labelledby="metadata-sources-title"
            >
              {metadataProviders.map((provider) => {
                const secretState = metadataSecretState(provider);
                const ready =
                  secretState.label === "已配置" ||
                  secretState.label === "无需密钥";
                const isSearchSource = searchMetadataSources.includes(
                  provider.id
                );
                return (
                  <article
                    className="settings-source-card is-readonly"
                    role="listitem"
                    key={provider.id}
                  >
                    <div className="settings-source-card-main">
                      <span className="settings-source-card-head">
                        <span
                          className={`settings-source-status${
                            ready ? " is-on" : ""
                          }`}
                          aria-hidden="true"
                        />
                        <strong className="settings-source-name">
                          {provider.name}
                        </strong>
                        {isSearchSource ? (
                          <span className="settings-source-kind">搜索</span>
                        ) : null}
                      </span>
                      <span className="settings-source-description">
                        {provider.description}
                      </span>
                      <span className="settings-source-meta">
                        {metadataCapabilitySummary(provider)}
                      </span>
                      <span className="settings-source-badges">
                        <span className={`badge ${secretState.tone}`}>
                          {secretState.label}
                        </span>
                        <span
                          className={`badge ${
                            provider.required ? "badge-info" : "badge-muted"
                          }`}
                        >
                          {provider.required ? "必需内置" : provider.version}
                        </span>
                        <span className="badge badge-muted">只读</span>
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        ) : null}

        {activeTab === "system" ? (
          <>
            <div className="settings-section-head">
              <div>
                <h2>基础设置</h2>
                <p>服务器的全局功能。</p>
              </div>
            </div>
            <div className="settings-grid">
              <div className="field full settings-field-compact">
                <label htmlFor="app-base-url">访问域名</label>
                <input
                  id="app-base-url"
                  type="url"
                  value={appBaseUrl}
                  onChange={(event) => setAppBaseUrl(event.target.value)}
                  placeholder="http://192.168.1.10:3000"
                  required
                />
                <span className="field-hint">
                  外部通知里的“查看详情”和 .strm
                  播放地址都会使用这个地址。需填写手机、Emby / Jellyfin
                  等外部设备可访问的盘影 http(s) 地址，默认
                  http://localhost:3000。
                </span>
              </div>
            </div>
            <div className="settings-note">
              <p>
                保存修改后，STRM 已启用时会自动重建全部 .strm 文件。
              </p>
            </div>
          </>
        ) : null}

        {activeTab === "notifications" ? (
          <NotificationSettings initial={notificationSettings} />
        ) : null}

        {activeTab !== "notifications" &&
        activeTab !== "inspection" &&
        activeTab !== "library" ? (
          <>
            <div className="settings-group-save">
              <button
                className="button"
                type="submit"
                disabled={pendingGroup !== null}
              >
                {pendingGroup === activeTab ? (
                  <LoaderCircle className="spinner" size={16} />
                ) : (
                  <Save size={16} />
                )}
                保存
              </button>
              {activeTab === "strm" ? (
                <button
                  className="button-secondary"
                  type="button"
                  onClick={rebuildStrm}
                  disabled={strmRebuilding || !strmEnabled}
                >
                  {strmRebuilding ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={16} />
                  )}
                  {strmRebuilding ? "正在生成" : "立即重建"}
                </button>
              ) : null}
              {activeTab === "metadata" ? (
                <button
                  className="button-secondary"
                  type="button"
                  disabled={clearingMetadataCache}
                  onClick={() => setClearMetadataCacheOpen(true)}
                >
                  {clearingMetadataCache ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Trash2 size={16} />
                  )}
                  {clearingMetadataCache ? "清理中" : "清理缓存"}
                </button>
              ) : null}
              {renderMessages(activeTab)}
            </div>
          </>
        ) : null}
      </div>

      <dialog
        ref={resourceDialogRef}
        className="settings-source-dialog"
        aria-labelledby="settings-resource-dialog-title"
        aria-modal="true"
        onClose={() => setResourceDialog(null)}
        onCancel={(event) => {
          event.preventDefault();
          closeResourceDialog();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            closeResourceDialog();
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            event.target instanceof HTMLInputElement &&
            event.target.type !== "checkbox" &&
            pendingGroup === null
          ) {
            event.preventDefault();
            void saveResourceDialog();
          }
        }}
      >
        {resourceDialog ? (
          <div className="settings-source-dialog-shell">
            <header className="settings-source-dialog-head">
              <div>
                <h2 id="settings-resource-dialog-title">
                  {resourceDialog === "pansou" ? "PanSou" : "聚影"}
                </h2>
                <p>
                  {resourceDialog === "pansou"
                    ? "配置盘搜地址并测试连通性；停用后巡检不再请求该源。"
                    : "配置聚影个人只读 API Key；Key 只在服务端加密保存。"}
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                title="关闭"
                aria-label="关闭资源源设置"
                onClick={closeResourceDialog}
              >
                <X size={16} />
              </button>
            </header>
            <div className="settings-source-dialog-body">
              <label className="settings-source-enable">
                <span className="settings-source-enable-copy">
                  <strong>
                    {resourceDialog === "pansou" ? "启用 PanSou" : "启用聚影"}
                  </strong>
                  <span>
                    {resourceDialog === "pansou"
                      ? panSouEnabled
                        ? "已启用，巡检会请求 PanSou。"
                        : "已停用，巡检不会请求 PanSou。"
                      : jyingEnabled
                        ? "已启用，巡检会请求聚影。"
                        : "已停用，巡检不会请求聚影。"}
                  </span>
                </span>
                <span className="settings-source-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={
                      resourceDialog === "pansou" ? panSouEnabled : jyingEnabled
                    }
                    aria-label={
                      resourceDialog === "pansou" ? "启用 PanSou" : "启用聚影"
                    }
                    onChange={(event) => {
                      if (resourceDialog === "pansou") {
                        setPanSouEnabled(event.target.checked);
                      } else {
                        setJyingEnabled(event.target.checked);
                      }
                    }}
                  />
                  <span
                    className="settings-source-switch-track"
                    aria-hidden="true"
                  />
                </span>
              </label>

              {resourceDialog === "pansou" ? (
                <div className="settings-grid">
                  <div className="field full">
                    <label htmlFor="pansou-base-url">PanSou 地址</label>
                    <div className="pansou-test-row">
                      <input
                        id="pansou-base-url"
                        value={panSouBaseUrl}
                        onChange={(event) => {
                          setPanSouBaseUrl(event.target.value);
                          setPanSouTestResult(null);
                        }}
                        placeholder="https://pansou.app"
                        required
                      />
                      <button
                        className="button-secondary pansou-test-button"
                        type="button"
                        onClick={testPanSou}
                        disabled={panSouTesting || !panSouBaseUrl.trim()}
                      >
                        {panSouTesting ? (
                          <LoaderCircle className="spinner" size={15} />
                        ) : (
                          <Wifi size={15} />
                        )}
                        {panSouTesting ? "测试中" : "测试连接"}
                      </button>
                    </div>
                    <span className="field-hint">
                      默认使用公共地址 https://pansou.app；自建实例填写完整
                      HTTP(S) 地址。测试只会访问当前输入地址，不会保存设置。
                    </span>
                    {panSouTestResult ? (
                      <span
                        className={`pansou-test-result ${
                          panSouTestResult.ok ? "is-success" : "is-error"
                        }`}
                        role={panSouTestResult.ok ? "status" : "alert"}
                      >
                        {panSouTestResult.ok ? (
                          <CircleCheck size={14} aria-hidden="true" />
                        ) : (
                          <CircleX size={14} aria-hidden="true" />
                        )}
                        <span>{panSouTestResult.message}</span>
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="settings-grid">
                  <div className="field full">
                    <label htmlFor="jying-api-key">聚影 API Key</label>
                    <div className="pansou-test-row">
                      <input
                        id="jying-api-key"
                        type="password"
                        value={jyingApiKey}
                        onChange={(event) => {
                          setJyingApiKey(event.target.value);
                          setJyingTestResult(null);
                        }}
                        placeholder={
                          jyingApiKeyConfigured
                            ? "已保存，留空保持不变"
                            : "填写聚影个人 API Key"
                        }
                        autoComplete="new-password"
                        disabled={clearJyingApiKey}
                      />
                      <button
                        className="button-secondary pansou-test-button"
                        type="button"
                        onClick={testJying}
                        disabled={
                          jyingTesting ||
                          clearJyingApiKey ||
                          (!jyingApiKey.trim() && !jyingApiKeyConfigured)
                        }
                      >
                        {jyingTesting ? (
                          <LoaderCircle className="spinner" size={15} />
                        ) : (
                          <KeyRound size={15} />
                        )}
                        {jyingTesting ? "测试中" : "测试连接"}
                      </button>
                    </div>
                    <span className="field-hint">
                      使用聚影个人只读接口 X-API-Key，无需 AppID。Key
                      只在服务端加密保存，不会回传到浏览器。{" "}
                      <a
                        href="https://jying.top/api-developer-guide#personal-access"
                        target="_blank"
                        rel="noreferrer"
                      >
                        获取 Key / 接入说明
                      </a>
                    </span>
                    {jyingApiKeyConfigured ? (
                      <label
                        className="settings-checkbox"
                        htmlFor="clear-jying-api-key"
                      >
                        <input
                          id="clear-jying-api-key"
                          type="checkbox"
                          checked={clearJyingApiKey}
                          onChange={(event) => {
                            setClearJyingApiKey(event.target.checked);
                            setJyingTestResult(null);
                          }}
                        />
                        <span>清除已保存的聚影 API Key</span>
                      </label>
                    ) : null}
                    {jyingEnabled && !jyingKeyAvailable ? (
                      <span className="field-hint">
                        已启用但尚未配置 Key；保存后巡检会跳过聚影，补上 Key
                        才会参与搜索。
                      </span>
                    ) : null}
                    {jyingTestResult ? (
                      <span
                        className={`pansou-test-result ${
                          jyingTestResult.ok ? "is-success" : "is-error"
                        }`}
                        role={jyingTestResult.ok ? "status" : "alert"}
                      >
                        {jyingTestResult.ok ? (
                          <CircleCheck size={14} aria-hidden="true" />
                        ) : (
                          <CircleX size={14} aria-hidden="true" />
                        )}
                        <span>{jyingTestResult.message}</span>
                      </span>
                    ) : null}
                  </div>
                </div>
              )}
              {error ? <div className="error-box">{error}</div> : null}
            </div>
            <div className="settings-source-dialog-actions">
              <button
                type="button"
                className="button-secondary"
                onClick={closeResourceDialog}
              >
                取消
              </button>
              <button
                type="button"
                className="button"
                onClick={() => void saveResourceDialog()}
                disabled={pendingGroup !== null}
              >
                {pendingGroup === "resources" ? (
                  <LoaderCircle className="spinner" size={16} />
                ) : (
                  <Save size={16} />
                )}
                保存
              </button>
            </div>
          </div>
        ) : null}
      </dialog>

      <ConfirmDialog
        open={pendingCustomDirectoryPreset !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingCustomDirectoryPreset(null);
          }
        }}
        title="确认覆盖当前规则？"
        description={
          pendingCustomDirectoryPreset
            ? `将用「${pendingCustomDirectoryPreset.name}」覆盖当前 YAML 规则。\n覆盖后仍需点击“保存”才会生效。`
            : ""
        }
        confirmLabel="覆盖规则"
        cancelLabel="取消"
        destructive
        onConfirm={applyCustomDirectoryPreset}
      />
      <ConfirmDialog
        open={clearMetadataCacheOpen}
        onOpenChange={setClearMetadataCacheOpen}
        title="清理元数据缓存？"
        description="会删除全部已缓存的元数据详情与季集数据。下一次巡检或页面请求会重新访问对应元数据源。"
        confirmLabel="清理缓存"
        cancelLabel="取消"
        destructive
        onConfirm={clearMetadataCache}
      />
    </form>
  );
}
