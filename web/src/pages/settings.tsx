import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Bell,
  CircleCheck,
  CircleX,
  Clock,
  Database,
  FileVideo,
  FolderOpen,
  FolderTree,
  LoaderCircle,
  Monitor,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  Tags,
  Trash2,
  Wifi,
  X
} from "lucide-react";
import {
  changeDesktopPort,
  clearMetadataCache,
  createDesktopBackup,
  getDesktopAutostart,
  getDesktopInfo,
  getDesktopNotificationPrefs,
  getSettings,
  listPlugins,
  openDesktopDataDir,
  pickDesktopFolder,
  pickDesktopBackupPath,
  pickDesktopRestoreFile,
  rebuildStrm,
  saveSettings,
  setDesktopAutostart,
  setDesktopNotificationPrefs,
  restoreDesktopBackup,
  testProxy,
  triggerInspection,
  type DesktopNotificationPrefs,
  type MetadataProvider,
  type NamingPart,
  type PluginRow,
  type Settings
} from "../api";
import { useAuth } from "../app";
import { ErrorBox, Loading } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { ModelSettings } from "@/components/settings-model";
import { NamingPartsBuilder } from "@/components/settings-naming";
import { NotificationSettingsPanel } from "@/components/settings-notifications";
import { PluginIcon } from "@/components/plugin-icon";
import { PluginSettingsDialog } from "@/components/plugin-settings-dialog";
import { DiagnosticsExportButton } from "@/components/diagnostics-export-button";

const tabs = [
  { id: "system", label: "系统", icon: Settings2 },
  { id: "inspection", label: "巡检", icon: RefreshCw },
  { id: "library", label: "媒体库", icon: FolderTree },
  { id: "strm", label: "STRM", icon: FileVideo },
  { id: "resources", label: "资源", icon: Database },
  { id: "notifications", label: "通知", icon: Bell },
  { id: "metadata", label: "搜索 & 订阅", icon: Tags },
  { id: "desktop", label: "桌面端", icon: Monitor }
] as const;

type SettingsTab = (typeof tabs)[number]["id"];
type SaveGroup =
  | Exclude<SettingsTab, "notifications" | "resources" | "desktop">
  | "proxy"
  | "inspectionPreferences"
  | "offline"
  | "model"
  | "naming";

const saveNotices: Record<SaveGroup, string> = {
  system: "基础设置已保存。",
  proxy: "代理设置已保存，代理规则从下一次请求生效。",
  inspection: "巡检设置已保存。",
  inspectionPreferences: "巡检偏好已保存。",
  offline: "离线下载设置已保存。",
  library: "媒体库设置已保存。目录变更不会自动移动已有文件。",
  strm: "STRM 设置已保存。",
  model: "模型设置已保存，切换的模型从下一次请求生效。",
  metadata: "搜索数据源已保存，从下一次请求生效。",
  naming: "整理命名已保存。新规则用于后续入库与手动重新整理，不会自动重命名已有文件。"
};

const githubProxyModeOptions: Array<{ value: Settings["githubProxyMode"]; label: string }> = [
  { value: "global", label: "跟随全局" },
  { value: "direct", label: "直连" },
  { value: "custom", label: "自定义" }
];

type GlobalProxyMode = "direct" | "custom";

const globalProxyModeOptions: Array<{ value: GlobalProxyMode; label: string }> = [
  { value: "direct", label: "直连" },
  { value: "custom", label: "自定义" }
];

const subtitleLanguageOptions = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁体中文" },
  { value: "en", label: "英文" },
  { value: "fr", label: "法语" },
  { value: "de", label: "德语" },
  { value: "ja", label: "日本语" }
];

const restrictedRatingScopeOptions = [
  { value: "source", label: "A：来源国家（地区）分级规则", description: "只依据来源国家（地区）判断是否为限制级" },
  { value: "all", label: "B：所有国家（地区）分级规则", description: "汇总所有国家（地区），只要有一个是限制级就判断为限制级" }
];

const directoryPresets = [
  {
    id: "simple",
    name: "简单目录",
    description: "动画优先，其余按电影、电视剧归档。",
    rules: `动漫:\n  genre_ids: "16"\n电影:\n  media_type: "movie"\n电视剧:\n  media_type: "tv"\n`
  },
  {
    id: "restricted",
    name: "限制级目录",
    description: "先归档限制级，其余再按动画、电影、电视剧归档。",
    rules: `限制级:\n  restricted: true\n动漫:\n  genre_ids: "16"\n电影:\n  media_type: "movie"\n电视剧:\n  media_type: "tv"\n`
  },
  {
    id: "complex",
    name: "细分目录",
    description: "细分限制级、儿童、电影题材与剧集地区，并带兜底目录。",
    rules: `限制级:\n  restricted: true\n儿童:\n  genre_ids: "10762"\n电影:\n  media_type: "movie"\n  动画电影:\n    genre_ids: "16"\n  华语电影:\n    original_language: "zh,cn,bo,za"\n  外语电影:\n电视剧:\n  media_type: "tv"\n  国漫:\n    genre_ids: "16"\n    country: "CN,TW,HK"\n  日漫:\n    genre_ids: "16"\n    country: "JP"\n  动漫:\n    genre_ids: "16"\n  纪录片:\n    genre_ids: "99"\n  综艺:\n    genre_ids: "10764,10767"\n  国产剧:\n    country: "CN,TW,HK"\n  欧美剧:\n    country: "US,FR,GB,DE,ES,IT,NL,PT,RU,UK"\n  日韩剧:\n    country: "JP,KP,KR,TH,IN,SG"\n  未分类:\n`
  }
];

const MAX_INSPECTION_TIMES = 8;

function nextAvailableInspectionTime(times: string[]) {
  for (let hour = 0; hour < 24; hour += 1) {
    const candidate = `${String(hour).padStart(2, "0")}:00`;
    if (!times.includes(candidate)) return candidate;
  }
  return "";
}

function splitList(value: string) {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function normalizeProxyNoProxy(value: string) {
  return value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean).join("\n");
}

function isEnabledResourceSource(plugin: PluginRow) {
  return plugin.manifest.type === "resource-source" && plugin.enabled;
}

export default function SettingsPage() {
  const toast = useToast();
  const { session } = useAuth();
  const desktop = Boolean(session.desktop);
  const [searchParams] = useSearchParams();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    const tab = searchParams.get("tab");
    return tabs.some((item) => item.id === tab) ? (tab as SettingsTab) : "system";
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pendingGroup, setPendingGroup] = useState<SaveGroup | null>(null);
  const [inspectionDraft, setInspectionDraft] = useState("");
  const [inspectionTimeError, setInspectionTimeError] = useState("");
  const [triggeringInspection, setTriggeringInspection] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<(typeof directoryPresets)[number] | null>(null);
  const [resourcePlugins, setResourcePlugins] = useState<PluginRow[]>([]);
  const [resourceSettingsPlugin, setResourceSettingsPlugin] = useState<PluginRow | null>(null);
  const [desktopDataDir, setDesktopDataDir] = useState("");
  const [openingDataDir, setOpeningDataDir] = useState(false);
  const [desktopPort, setDesktopPort] = useState(0);
  const [portDraft, setPortDraft] = useState("");
  const [portDialogOpen, setPortDialogOpen] = useState(false);
  const [changingPort, setChangingPort] = useState(false);
  const [portError, setPortError] = useState("");
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [backupDialogOpen, setBackupDialogOpen] = useState(false);
  const [backupPath, setBackupPath] = useState("");
  const [backupPassword, setBackupPassword] = useState("");
  const [backupPasswordConfirm, setBackupPasswordConfirm] = useState("");
  const [backupError, setBackupError] = useState("");
  const [pickingBackupPath, setPickingBackupPath] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [lastBackupPath, setLastBackupPath] = useState("");
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restorePath, setRestorePath] = useState("");
  const [restorePassword, setRestorePassword] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const [pickingRestoreFile, setPickingRestoreFile] = useState(false);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [notificationPrefs, setNotificationPrefs] = useState<DesktopNotificationPrefs>({
    enabled: true,
    warning: true,
    error: true,
    taskComplete: true
  });
  const [notificationPrefsBusy, setNotificationPrefsBusy] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [rebuildingStrm, setRebuildingStrm] = useState(false);
  const [sourcePreferencesText, setSourcePreferencesText] = useState("");
  const [proxyPasswordDraft, setProxyPasswordDraft] = useState("");
  const [githubProxyPasswordDraft, setGithubProxyPasswordDraft] = useState("");
  const [clearProxyPassword, setClearProxyPassword] = useState(false);
  const [clearGithubProxyPassword, setClearGithubProxyPassword] = useState(false);
  const [proxyTesting, setProxyTesting] = useState<"global" | "github" | null>(null);
  const [proxyTestResult, setProxyTestResult] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [globalProxyMode, setGlobalProxyMode] = useState<GlobalProxyMode>("direct");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!desktop) return;
    getDesktopInfo()
      .then((info) => {
        if (mountedRef.current) {
          setDesktopDataDir(info.dataDir);
          setDesktopPort(info.port);
          setPortDraft(String(info.port));
        }
      })
      .catch(() => undefined);
    getDesktopAutostart()
      .then((info) => {
        if (mountedRef.current) setAutostart(info.enabled);
      })
      .catch(() => undefined);
    getDesktopNotificationPrefs()
      .then((info) => {
        if (mountedRef.current) setNotificationPrefs(info);
      })
      .catch(() => undefined);
  }, [desktop]);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [value, pluginRows] = await Promise.all([getSettings(), listPlugins()]);
      if (!mountedRef.current) return;
      setSettings(value);
      setGlobalProxyMode(value.proxyUrl.trim() ? "custom" : "direct");
      setForm({ ...value, proxyNoProxy: normalizeProxyNoProxy(value.proxyNoProxy) });
      setInspectionDraft(nextAvailableInspectionTime(value.inspectionTimes ?? []));
      setSourcePreferencesText((value.sourcePreferences ?? []).join(", "));
      setResourcePlugins(pluginRows.filter(isEnabledResourceSource));
      setProxyPasswordDraft("");
      setGithubProxyPasswordDraft("");
      setClearProxyPassword(false);
      setClearGithubProxyPassword(false);
      setProxyTestResult({});
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : "设置加载失败");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }

  async function loadResourcePlugins() {
    try {
      const pluginRows = await listPlugins();
      if (mountedRef.current) {
        setResourcePlugins(pluginRows.filter(isEnabledResourceSource));
      }
    } catch (caught) {
      if (mountedRef.current) {
        toast.error(caught instanceof Error ? caught.message : "资源来源加载失败");
      }
    }
  }

  async function openDataDir() {
    setOpeningDataDir(true);
    try {
      await openDesktopDataDir();
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "打开数据目录失败。");
    } finally {
      setOpeningDataDir(false);
    }
  }

  async function changePort() {
    const port = Number(portDraft.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setPortError("端口必须在 1–65535 之间。");
      return;
    }
    if (port === desktopPort) {
      setPortError("端口未变化。");
      return;
    }
    setChangingPort(true);
    setPortError("");
    try {
      const result = await changeDesktopPort(port);
      setDesktopPort(result.port);
      setPortDialogOpen(false);
      toast.success(`端口已修改为 ${result.port}，正在切换…`);
    } catch (caught) {
      setPortError(caught instanceof Error ? caught.message : "修改端口失败。");
    } finally {
      setChangingPort(false);
    }
  }

  async function toggleAutostart(enabled: boolean) {
    setAutostartBusy(true);
    try {
      const result = await setDesktopAutostart(enabled);
      setAutostart(result.enabled);
      toast.success(result.enabled ? "已开启开机自启。" : "已关闭开机自启。");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "设置开机自启失败。");
    } finally {
      setAutostartBusy(false);
    }
  }

  async function saveNotificationPrefs(next: DesktopNotificationPrefs) {
    setNotificationPrefsBusy(true);
    try {
      const result = await setDesktopNotificationPrefs(next);
      setNotificationPrefs(result.preferences);
      toast.success("桌面通知设置已保存。");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存桌面通知设置失败。");
    } finally {
      setNotificationPrefsBusy(false);
    }
  }

  async function pickStrmRoot() {
    setPickingFolder(true);
    try {
      const result = await pickDesktopFolder();
      if (result.path) update("strmRoot", result.path);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "选择文件夹失败。");
    } finally {
      setPickingFolder(false);
    }
  }

  function openBackupDialog() {
    setBackupPath("");
    setBackupPassword("");
    setBackupPasswordConfirm("");
    setBackupError("");
    setBackupDialogOpen(true);
  }

  async function chooseBackupPath() {
    setPickingBackupPath(true);
    setBackupError("");
    try {
      const result = await pickDesktopBackupPath();
      if (result.path) setBackupPath(result.path);
    } catch (caught) {
      setBackupError(caught instanceof Error ? caught.message : "打开保存对话框失败。");
    } finally {
      setPickingBackupPath(false);
    }
  }

  async function submitBackup() {
    const path = backupPath.trim();
    if (!path) {
      setBackupError("请选择备份保存位置。");
      return;
    }
    if (backupPassword.length < 8) {
      setBackupError("备份密码至少需要 8 个字符。");
      return;
    }
    if (backupPassword !== backupPasswordConfirm) {
      setBackupError("两次输入的备份密码不一致。");
      return;
    }
    setCreatingBackup(true);
    setBackupError("");
    try {
      const result = await createDesktopBackup(path, backupPassword);
      setBackupDialogOpen(false);
      setBackupPassword("");
      setBackupPasswordConfirm("");
      setLastBackupPath(result.path);
      toast.success(`备份已保存到 ${result.path}`);
    } catch (caught) {
      setBackupError(caught instanceof Error ? caught.message : "生成备份失败。");
    } finally {
      setCreatingBackup(false);
    }
  }

  function openRestoreDialog() {
    setRestorePath("");
    setRestorePassword("");
    setRestoreError("");
    setRestoreDialogOpen(true);
  }

  async function chooseRestoreFile() {
    setPickingRestoreFile(true);
    setRestoreError("");
    try {
      const result = await pickDesktopRestoreFile();
      if (result.path) setRestorePath(result.path);
    } catch (caught) {
      setRestoreError(caught instanceof Error ? caught.message : "打开文件选择器失败。");
    } finally {
      setPickingRestoreFile(false);
    }
  }

  function beginRestore() {
    const path = restorePath.trim();
    if (!path) {
      setRestoreError("请选择要恢复的备份文件。");
      return;
    }
    if (!path.toLowerCase().endsWith(".dvbackup")) {
      setRestoreError("请选择 .dvbackup 备份文件。");
      return;
    }
    if (restorePassword.length < 8) {
      setRestoreError("请输入正确的备份密码。");
      return;
    }
    setRestoreError("");
    setRestoreConfirmOpen(true);
  }

  async function submitRestore() {
    setRestoring(true);
    setRestoreError("");
    try {
      await restoreDesktopBackup(restorePath.trim(), restorePassword);
      setRestoreConfirmOpen(false);
      setRestoreDialogOpen(false);
      setRestorePassword("");
      toast.info("正在校验并恢复备份，应用将自动重启…");
    } catch (caught) {
      setRestoreConfirmOpen(false);
      setRestoreError(caught instanceof Error ? caught.message : "恢复备份失败。");
    } finally {
      setRestoring(false);
    }
  }

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setForm((current) => current ? { ...current, [key]: value } : current);
  }

  async function saveGroup(group: SaveGroup, payload?: Record<string, unknown>, successMessage?: string) {
    if (!form) return false;
    if (group === "proxy" && globalProxyMode === "custom" && !form.proxyUrl.trim()) {
      toast.error("请填写全局代理地址。");
      return false;
    }
    setPendingGroup(group);
    setError("");
    try {
      const next = await saveSettings(payload ?? buildGroupPayload(group));
      const keys = savedKeys(group);
      setForm((current) => {
        if (!current) return current;
        const merged = { ...current };
        for (const key of keys) {
          (merged as Record<string, unknown>)[key] = (next as unknown as Record<string, unknown>)[key];
        }
        return merged;
      });
      setSettings(next);
      if (group === "inspection") {
        setInspectionDraft(nextAvailableInspectionTime(next.inspectionTimes ?? []));
        setInspectionTimeError("");
      }
      if (group === "inspectionPreferences") {
        setSourcePreferencesText((next.sourcePreferences ?? []).join(", "));
      }
      if (group === "system") {
        setForm((current) => current ? { ...current, appBaseUrl: next.appBaseUrl } : current);
      }
      if (group === "proxy") {
        setGlobalProxyMode(next.proxyUrl.trim() ? "custom" : "direct");
        setProxyPasswordDraft("");
        setGithubProxyPasswordDraft("");
        setClearProxyPassword(false);
        setClearGithubProxyPassword(false);
        setProxyTestResult({});
      }
      toast.success(successMessage ?? saveNotices[group]);
      return true;
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "保存失败");
      return false;
    } finally {
      setPendingGroup(null);
    }
  }

  function buildGroupPayload(group: SaveGroup): Record<string, unknown> {
    if (!form) return {};
    switch (group) {
      case "system":
        return desktop ? {} : { appBaseUrl: form.appBaseUrl };
      case "proxy": {
        const customGlobal = globalProxyMode === "custom";
        return {
          proxyUrl: customGlobal ? form.proxyUrl.trim() : "",
          proxyUsername: customGlobal ? form.proxyUsername.trim() : "",
          proxyPassword: customGlobal ? (clearProxyPassword ? "" : proxyPasswordDraft || undefined) : undefined,
          clearProxyPassword: customGlobal ? clearProxyPassword : true,
          githubProxyMode: form.githubProxyMode,
          githubProxyUrl: form.githubProxyUrl.trim(),
          githubProxyUsername: form.githubProxyUsername.trim(),
          githubProxyPassword: clearGithubProxyPassword ? "" : githubProxyPasswordDraft || undefined,
          clearGithubProxyPassword,
          proxyNoProxy: normalizeProxyNoProxy(form.proxyNoProxy)
        };
      }
      case "inspection":
        return { inspectionTimes: form.inspectionTimes, inspectionConcurrency: form.inspectionConcurrency };
      case "inspectionPreferences":
        return { subtitleLanguages: form.subtitleLanguages, sourcePreferences: splitList(sourcePreferencesText) };
      case "offline":
        return { offlineDownload: form.offlineDownload };
      case "library":
        return { libraryRoot: form.libraryRoot, customDirectoryRules: form.customDirectoryRules, restrictedRatingScope: form.restrictedRatingScope };
      case "strm":
        return { strmEnabled: form.strmEnabled, strmRoot: form.strmRoot, strmPlaybackMode: form.strmPlaybackMode };
      case "model":
        return { modelConfigs: form.modelConfigs, activeModelId: form.activeModelId };
      case "metadata":
        return { searchMetadataSources: form.searchMetadataSources };
      case "naming":
        return {
          folderNamingParts: form.folderNamingParts,
          movieNamingParts: form.movieNamingParts,
          namingParts: form.namingParts,
          episodePadding: form.episodePadding,
          episodePaddingFields: form.episodePaddingFields
        };
    }
  }

  function savedKeys(group: SaveGroup): (keyof Settings)[] {
    switch (group) {
      case "system": return [
        "appBaseUrl"
      ];
      case "proxy": return [
        "proxyUrl", "proxyUsername", "proxyPasswordSet", "githubProxyMode", "githubProxyUrl",
        "githubProxyUsername", "githubProxyPasswordSet", "proxyNoProxy"
      ];
      case "inspection": return ["inspectionTimes", "inspectionConcurrency"];
      case "inspectionPreferences": return ["subtitleLanguages", "sourcePreferences"];
      case "offline": return ["offlineDownload"];
      case "library": return ["libraryRoot", "customDirectoryRules", "restrictedRatingScope"];
      case "strm": return ["strmEnabled", "strmRoot", "strmPlaybackMode"];
      case "model": return ["modelConfigs", "activeModelId"];
      case "metadata": return ["searchMetadataSources", "metadataProviders"];
      case "naming": return ["folderNamingParts", "movieNamingParts", "namingParts", "episodePadding", "episodePaddingFields"];
    }
  }

  function addInspectionTime() {
    if (!form) return;
    if (!/^\d{2}:\d{2}$/.test(inspectionDraft)) return setInspectionTimeError("请选择有效的巡检时间。");
    if (form.inspectionTimes.includes(inspectionDraft)) return setInspectionTimeError("该巡检时间已存在。");
    if (form.inspectionTimes.length >= MAX_INSPECTION_TIMES) return setInspectionTimeError(`最多添加 ${MAX_INSPECTION_TIMES} 个巡检时间。`);
    const next = [...form.inspectionTimes, inspectionDraft].sort((left, right) => left.localeCompare(right));
    update("inspectionTimes", next);
    setInspectionDraft(nextAvailableInspectionTime(next));
    setInspectionTimeError("");
  }

  function removeInspectionTime(time: string) {
    if (!form) return;
    if (form.inspectionTimes.length === 1) return setInspectionTimeError("至少保留 1 个巡检时间。");
    update("inspectionTimes", form.inspectionTimes.filter((item) => item !== time));
    setInspectionTimeError("");
  }

  async function triggerInspectionNow() {
    setTriggeringInspection(true);
    try {
      const result = await triggerInspection();
      toast.success(result.taskCount > 0 ? `巡检已启动，共 ${result.taskCount} 个任务。` : "巡检已创建；当前没有活跃订阅。");
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "巡检触发失败。");
    } finally {
      setTriggeringInspection(false);
    }
  }

  async function rebuildStrmFiles() {
    setRebuildingStrm(true);
    try {
      const result = await rebuildStrm() as { generated?: number; failed?: number; unsupported?: number; skipped?: number };
      const message = `已生成 ${result.generated ?? 0} 个，失败 ${result.failed ?? 0} 个，不支持 ${result.unsupported ?? 0} 个，跳过 ${result.skipped ?? 0} 个。`;
      if ((result.failed ?? 0) > 0) toast.warning(message);
      else toast.success(message);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "重新生成失败。");
    } finally {
      setRebuildingStrm(false);
    }
  }

  async function clearCache() {
    setClearingCache(true);
    try {
      const result = await clearMetadataCache();
      toast.success(`元数据缓存已清理，共删除 ${result.deleted} 条记录。`);
      setClearCacheOpen(false);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "清理元数据缓存失败。");
    } finally {
      setClearingCache(false);
    }
  }

  async function runProxyTest(kind: "global" | "github") {
    if (!form) return;
    const globalURL = globalProxyMode === "custom" ? form.proxyUrl.trim() : "";
    const globalUsername = globalProxyMode === "custom" ? form.proxyUsername.trim() : "";
    const globalPassword = globalProxyMode === "custom" ? proxyPasswordDraft || undefined : undefined;
    const globalClearPassword = globalProxyMode === "direct" || clearProxyPassword;
    setProxyTesting(kind);
    const key = kind;
    setProxyTestResult((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    try {
      const result = await testProxy(
        kind === "global"
          ? {
              scope: "global",
              mode: "global",
              url: globalURL,
              username: globalUsername,
              password: globalPassword,
              clearPassword: globalClearPassword,
              bypass: form.proxyNoProxy.trim()
            }
          : {
              scope: "github",
              mode: form.githubProxyMode,
              url: form.githubProxyMode === "custom" ? form.githubProxyUrl.trim() : globalURL,
              username: form.githubProxyMode === "custom" ? form.githubProxyUsername.trim() : globalUsername,
              password: form.githubProxyMode === "custom" ? (githubProxyPasswordDraft || undefined) : globalPassword,
              clearPassword: form.githubProxyMode === "custom" ? clearGithubProxyPassword : globalClearPassword,
              bypass: form.proxyNoProxy.trim()
            }
      );
      const route = result.viaProxy ? (result.route === "github" ? "GitHub 代理" : "全局代理") : "直连";
      setProxyTestResult((current) => ({
        ...current,
        [key]: { ok: true, message: `连接成功：耗时 ${result.latencyMs} ms，路径：${route}。` }
      }));
    } catch (caught) {
      setProxyTestResult((current) => ({
        ...current,
        [key]: { ok: false, message: caught instanceof Error ? caught.message : "代理测试失败。" }
      }));
    } finally {
      setProxyTesting(null);
    }
  }

  if (loading) return <Loading />;
  if (!settings || !form) return <ErrorBox message={error || "设置加载失败"} />;

  return (
    <section className="space-y-4">
      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          const nextTab = value as SettingsTab;
          setActiveTab(nextTab);
          setError("");
          if (nextTab === "resources") void loadResourcePlugins();
        }}
      >
        <div className="page-tabs">
          <TabsList className="flex w-fit max-w-full flex-wrap">
            {tabs.filter((tab) => tab.id !== "desktop" || desktop).map((tab) => {
              const Icon = tab.icon;
              return (
                <TabsTrigger key={tab.id} value={tab.id} disabled={pendingGroup !== null}>
                  <Icon className="size-4" />
                  {tab.label}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>

        <TabsContent value="system" className="space-y-4">
          <Card className="p-4">
            <h2 className="m-0 text-[15px] font-semibold">基础设置</h2>
            <p className="mb-4 mt-1 text-xs text-ink-muted">服务器的全局功能。</p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="app-base-url">访问域名</Label>
              <Input
                id="app-base-url"
                type="url"
                value={form.appBaseUrl}
                readOnly={desktop}
                onChange={(event) => {
                  if (!desktop) update("appBaseUrl", event.target.value);
                }}
                placeholder="http://192.168.1.10:3000"
              />
              <span className="text-[11px] text-ink-muted">
                {desktop
                  ? "桌面端访问地址由本地端口决定，只读；修改端口请到「桌面端」页签。"
                  : "外部通知里的“查看详情”和 .strm 播放地址都会使用这个地址，需填写外部设备可访问的盘影 http(s) 地址。"}
              </span>
            </div>
            {desktop ? null : (
              <>
                <div className="mt-4 rounded-control border border-line bg-surface-inset p-3 text-xs text-ink-muted">
                  保存修改后，STRM 已启用时会自动重建全部 .strm 文件。
                </div>
                <div className="mt-4 flex items-center gap-2">
                  <Button variant="primary" size="sm" onClick={() => saveGroup("system")} disabled={pendingGroup !== null}>
                    {pendingGroup === "system" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                    保存
                  </Button>
                </div>
              </>
            )}
          </Card>
          <Card className="p-4">
            <h3 className="m-0 text-[15px] font-semibold">代理</h3>
            <p className="mb-4 mt-1 text-xs text-ink-muted">后端所有外网请求的代理规则。本机、回环地址和私有网段始终直连。</p>
            <h4 className="m-0 text-sm font-semibold">全局代理</h4>
            <p className="mb-4 mt-1 text-xs text-ink-muted">选择自定义后，所有未命中不代理地址或 GitHub 独立规则的后端请求都走这个代理。</p>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-ink-secondary">代理模式</span>
                  <div className="inline-flex w-fit rounded-panel bg-surface-hover p-1">
                    {globalProxyModeOptions.map((option) => (
                      <label key={option.value} className="relative cursor-pointer">
                        <input
                          className="peer sr-only"
                          type="radio"
                          name="global-proxy-mode"
                          value={option.value}
                          checked={globalProxyMode === option.value}
                          onChange={() => {
                            setGlobalProxyMode(option.value);
                            setProxyTestResult((current) => {
                              const next = { ...current };
                              delete next.global;
                              return next;
                            });
                          }}
                        />
                        <span className="inline-flex h-8 items-center rounded-control px-3 text-xs font-medium text-ink-muted transition-colors hover:text-ink peer-checked:bg-surface peer-checked:text-ink peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-accent/35">
                          {option.label}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
                <Button
                  size="sm"
                  onClick={() => runProxyTest("global")}
                  disabled={proxyTesting !== null || (globalProxyMode === "custom" && !form.proxyUrl.trim())}
                >
                  {proxyTesting === "global" ? <LoaderCircle className="size-4 animate-spin" /> : <Wifi className="size-4" />}
                  测试
                </Button>
              </div>
              {proxyTestResult.global ? <TestResult result={proxyTestResult.global} /> : null}
              {globalProxyMode === "custom" ? (
                <div className="grid gap-4">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="proxy-url">代理服务器</Label>
                    <Input
                      id="proxy-url"
                      value={form.proxyUrl}
                      placeholder="http://127.0.0.1:7890"
                      onChange={(event) => {
                        update("proxyUrl", event.target.value);
                        setProxyTestResult((current) => {
                          const next = { ...current };
                          delete next.global;
                          return next;
                        });
                      }}
                    />
                    <span className="text-[11px] text-ink-muted">支持 http:// 和 https:// 代理；https:// 表示用 TLS 连接代理服务器。用户名和密码要么都填，要么都留空。</span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="proxy-username">用户名（可选）</Label>
                      <Input
                        id="proxy-username"
                        value={form.proxyUsername}
                        autoComplete="off"
                        onChange={(event) => update("proxyUsername", event.target.value)}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="proxy-password">密码（可选）</Label>
                      <Input
                        id="proxy-password"
                        type="password"
                        value={proxyPasswordDraft}
                        autoComplete="new-password"
                      placeholder={form.proxyPasswordSet && !clearProxyPassword ? "已配置，留空保持原密码" : "未配置"}
                        disabled={clearProxyPassword}
                        onChange={(event) => setProxyPasswordDraft(event.target.value)}
                      />
                      {form.proxyPasswordSet ? (
                        <label className="flex items-center gap-2 text-xs text-ink-secondary">
                          <input
                            type="checkbox"
                            checked={clearProxyPassword}
                            onChange={(event) => setClearProxyPassword(event.target.checked)}
                          />
                          清除已保存的密码
                        </label>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="proxy-no-proxy">不代理地址</Label>
                    <Textarea
                      id="proxy-no-proxy"
                      className="min-h-40 font-mono text-xs"
                      value={form.proxyNoProxy}
                      placeholder="10.0.0.0/8"
                      spellCheck={false}
                      onChange={(event) => update("proxyNoProxy", event.target.value)}
                    />
                    <span className="text-[11px] text-ink-muted">每行一个；支持主机名、IP 或 CIDR，不支持端口。本机、回环和私有网段始终直连。</span>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="my-5 border-t border-line" />
            <h4 className="m-0 text-sm font-semibold">GitHub 代理</h4>
            <p className="mb-4 mt-1 text-xs text-ink-muted">按目标域名匹配：github.com、*.github.com 和 *.githubusercontent.com，作用于所有后端请求。</p>
            <div className="grid gap-4">
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-ink-secondary">代理模式</span>
                  <div className="inline-flex w-fit rounded-panel bg-surface-hover p-1">
                    {githubProxyModeOptions.map((option) => (
                      <label key={option.value} className="relative cursor-pointer">
                        <input
                          className="peer sr-only"
                          type="radio"
                          name="github-proxy-mode"
                          value={option.value}
                          checked={form.githubProxyMode === option.value}
                          onChange={() => {
                            update("githubProxyMode", option.value);
                            setProxyTestResult((current) => {
                              const next = { ...current };
                              delete next.github;
                              return next;
                            });
                          }}
                        />
                        <span className="inline-flex h-8 items-center rounded-control px-3 text-xs font-medium text-ink-muted transition-colors hover:text-ink peer-checked:bg-surface peer-checked:text-ink peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-accent/35">
                          {option.label}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
                <Button
                  size="sm"
                  onClick={() => runProxyTest("github")}
                  disabled={proxyTesting !== null || (form.githubProxyMode === "custom" && !form.githubProxyUrl.trim())}
                >
                  {proxyTesting === "github" ? <LoaderCircle className="size-4 animate-spin" /> : <Wifi className="size-4" />}
                  测试
                </Button>
              </div>
              {form.githubProxyMode === "custom" ? (
                <>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="github-proxy-url">代理服务器</Label>
                    <Input
                      id="github-proxy-url"
                      value={form.githubProxyUrl}
                      placeholder="http://127.0.0.1:7890"
                      onChange={(event) => update("githubProxyUrl", event.target.value)}
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="github-proxy-username">用户名（可选）</Label>
                      <Input
                        id="github-proxy-username"
                        value={form.githubProxyUsername}
                        autoComplete="off"
                        onChange={(event) => update("githubProxyUsername", event.target.value)}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="github-proxy-password">密码（可选）</Label>
                      <Input
                        id="github-proxy-password"
                        type="password"
                        value={githubProxyPasswordDraft}
                        autoComplete="new-password"
                        placeholder={form.githubProxyPasswordSet && !clearGithubProxyPassword ? "已配置，留空保持不变" : "未配置"}
                        disabled={clearGithubProxyPassword}
                        onChange={(event) => setGithubProxyPasswordDraft(event.target.value)}
                      />
                      {form.githubProxyPasswordSet ? (
                        <label className="flex items-center gap-2 text-xs text-ink-secondary">
                          <input
                            type="checkbox"
                            checked={clearGithubProxyPassword}
                            onChange={(event) => setClearGithubProxyPassword(event.target.checked)}
                          />
                          清除已保存的密码
                        </label>
                      ) : null}
                    </div>
                  </div>
                </>
              ) : null}
              {proxyTestResult.github ? <TestResult result={proxyTestResult.github} /> : null}
            </div>
            <div className="mt-4 flex items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => saveGroup("proxy")} disabled={pendingGroup !== null}>
                {pendingGroup === "proxy" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="inspection" className="space-y-4">
          <Card className="p-4">
            <div>
              <h2 className="m-0 text-[15px] font-semibold">任务</h2>
              <p className="mb-4 mt-1 text-xs text-ink-muted">设置每日触发时间和同时执行任务数。</p>
            </div>
            <div className="grid gap-4">
              <div className="flex flex-col gap-1.5">
                <Label>巡检时间</Label>
                <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-inset p-2">
                  {form.inspectionTimes.map((time) => (
                    <span key={time} className="inline-flex items-center gap-1 rounded-control border border-line bg-surface px-2 py-1 text-xs">
                      <Clock className="size-3.5 text-ink-muted" />
                      {time}
                      <button type="button" className="text-ink-muted hover:text-danger" aria-label={`删除巡检时间 ${time}`} onClick={() => removeInspectionTime(time)}>
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  <div className="inline-flex items-center gap-1">
                    <Input
                      type="time"
                      className="h-8 w-28"
                      value={inspectionDraft}
                      disabled={form.inspectionTimes.length >= MAX_INSPECTION_TIMES}
                      onChange={(event) => {
                        setInspectionDraft(event.target.value);
                        setInspectionTimeError("");
                      }}
                    />
                    <Button type="button" size="icon-sm" variant="ghost" aria-label="添加巡检时间" onClick={addInspectionTime}>
                      <Plus className="size-4" />
                    </Button>
                  </div>
                </div>
                {inspectionTimeError ? <span className="text-[11px] text-danger">{inspectionTimeError}</span> : null}
                <span className="text-[11px] text-ink-muted">最多添加 {MAX_INSPECTION_TIMES} 个时间。</span>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="inspection-concurrency">巡检并发数</Label>
                <Input
                  id="inspection-concurrency"
                  type="number"
                  min={1}
                  max={10}
                  value={form.inspectionConcurrency}
                  onChange={(event) => update("inspectionConcurrency", Math.min(10, Math.max(1, Number(event.target.value) || 1)))}
                />
                <span className="text-[11px] text-ink-muted">每个网盘账号一次只处理一个任务，不同账号可同时进行。</span>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => saveGroup("inspection")} disabled={pendingGroup !== null}>
                {pendingGroup === "inspection" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
              <Button size="sm" onClick={triggerInspectionNow} disabled={pendingGroup !== null || triggeringInspection}>
                {triggeringInspection ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                立即巡检
              </Button>
            </div>
          </Card>

          <Card className="p-4">
            <h2 className="m-0 text-[15px] font-semibold">偏好</h2>
            <p className="mb-4 mt-1 text-xs text-ink-muted">决定巡检时的字幕筛选和候选排序。</p>
            <div className="grid gap-4">
              <div className="flex flex-col gap-1.5">
                <Label>字幕语言</Label>
                <div className="grid gap-1 rounded-control border border-line bg-surface-inset p-2 sm:grid-cols-3">
                  {subtitleLanguageOptions.map((option) => {
                    const checked = form.subtitleLanguages.includes(option.value);
                    return (
                      <label key={option.value} className="flex items-center gap-2 rounded-control px-2 py-1 text-xs hover:bg-surface-hover">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            update(
                              "subtitleLanguages",
                              checked
                                ? form.subtitleLanguages.filter((item) => item !== option.value)
                                : [...form.subtitleLanguages, option.value]
                            )
                          }
                        />
                        {option.label}
                      </label>
                    );
                  })}
                </div>
                <span className="text-[11px] text-ink-muted">可多选，顺序即优先级。</span>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="source-preferences">片源偏好</Label>
                <Input
                  id="source-preferences"
                  value={sourcePreferencesText}
                  placeholder="1080p, WEB-DL, BluRay"
                  onChange={(event) => setSourcePreferencesText(event.target.value)}
                />
                <span className="text-[11px] text-ink-muted">优先根据偏好挑选片源。</span>
              </div>
            </div>
            <div className="mt-4">
              <Button variant="primary" size="sm" onClick={() => saveGroup("inspectionPreferences")} disabled={pendingGroup !== null}>
                {pendingGroup === "inspectionPreferences" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
          </Card>

          <Card className="p-4">
            <h2 className="m-0 text-[15px] font-semibold">离线下载</h2>
            <p className="mb-4 mt-1 text-xs text-ink-muted">控制资源获取顺序、下载协议和后台任务的重试与清理。</p>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="offline-method">资源获取方式</Label>
                <Select
                  value={form.offlineDownload.method}
                  onValueChange={(value) =>
                    update("offlineDownload", {
                      ...form.offlineDownload,
                      method: value as typeof form.offlineDownload.method
                    })
                  }
                >
                  <SelectTrigger id="offline-method"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="share_first">分享链接优先</SelectItem>
                    <SelectItem value="offline_first">离线下载优先</SelectItem>
                    <SelectItem value="share_only">仅分享链接</SelectItem>
                    <SelectItem value="offline_only">仅离线下载</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="offline-protocol">离线下载协议偏好</Label>
                <Select
                  value={form.offlineDownload.protocol}
                  onValueChange={(value) =>
                    update("offlineDownload", {
                      ...form.offlineDownload,
                      protocol: value as typeof form.offlineDownload.protocol
                    })
                  }
                >
                  <SelectTrigger id="offline-protocol"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动选择</SelectItem>
                    <SelectItem value="ed2k_first">ED2K 优先</SelectItem>
                    <SelectItem value="magnet_first">磁力优先</SelectItem>
                    <SelectItem value="ed2k_only">仅 ED2K</SelectItem>
                    <SelectItem value="magnet_only">仅磁力</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {[
                { key: "timeoutHours", label: "下载超时（小时）", min: 1 },
                { key: "pollSeconds", label: "进度查询间隔（秒）", min: 1 },
                { key: "concurrency", label: "单账号并发下载数", min: 1 },
                { key: "retries", label: "失败重试次数", min: 0 }
              ].map((field) => (
                <div className="flex flex-col gap-1.5" key={field.key}>
                  <Label htmlFor={`offline-${field.key}`}>{field.label}</Label>
                  <Input
                    id={`offline-${field.key}`}
                    type="number"
                    min={field.min}
                    value={form.offlineDownload[field.key as "timeoutHours" | "pollSeconds" | "concurrency" | "retries"]}
                    onChange={(event) =>
                      update("offlineDownload", {
                        ...form.offlineDownload,
                        [field.key]: Math.max(field.min, Number(event.target.value) || field.min)
                      })
                    }
                  />
                </div>
              ))}
              <div className="flex items-center justify-between gap-3 rounded-control border border-line bg-surface-inset px-3 py-2 md:col-span-2">
                <div>
                  <Label htmlFor="offline-auto-remove">自动清理网盘离线任务记录</Label>
                  <p className="m-0 mt-0.5 text-[11px] text-ink-muted">仅清理盘影创建且已完成入库的网盘记录，保留文件与本地历史。</p>
                </div>
                <Switch
                  id="offline-auto-remove"
                  checked={form.offlineDownload.autoRemove}
                  onCheckedChange={(checked) =>
                    update("offlineDownload", { ...form.offlineDownload, autoRemove: checked })
                  }
                />
              </div>
            </div>
            <div className="mt-4">
              <Button variant="primary" size="sm" onClick={() => saveGroup("offline")} disabled={pendingGroup !== null}>
                {pendingGroup === "offline" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
          </Card>

          <Card className="p-4">
            <ModelSettings
              models={form.modelConfigs}
              activeModelId={form.activeModelId}
              onModelsChange={(models) => update("modelConfigs", models)}
              onActiveModelChange={(id) => update("activeModelId", id)}
            />
            <div className="mt-4">
              <Button variant="primary" size="sm" onClick={() => saveGroup("model")} disabled={pendingGroup !== null}>
                {pendingGroup === "model" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="library" className="space-y-4">
          <Card className="p-4">
            <h2 className="m-0 text-[15px] font-semibold">分类与目录</h2>
            <p className="mb-4 mt-1 text-xs text-ink-muted">设置入库路径。</p>
            <div className="grid gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="library-root">媒体根目录</Label>
                <Input
                  id="library-root"
                  value={form.libraryRoot}
                  placeholder="/DriveVision"
                  onChange={(event) => update("libraryRoot", event.target.value)}
                />
                <span className="text-[11px] text-ink-muted">网盘中的绝对路径。修改后不自动迁移历史文件。</span>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>限制级判断规则</Label>
                <Select value={form.restrictedRatingScope} onValueChange={(value) => update("restrictedRatingScope", value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {restrictedRatingScopeOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-[11px] text-ink-muted">
                  {restrictedRatingScopeOptions.find((option) => option.value === form.restrictedRatingScope)?.description}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <div>
                  <strong className="text-xs">目录规则预设</strong>
                  <span className="ml-2 text-[11px] text-ink-muted">点击按钮覆盖下方规则，确认后需点击“保存”。</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {directoryPresets.map((preset) => (
                    <Button key={preset.id} type="button" size="sm" title={preset.description} onClick={() => setPendingPreset(preset)}>
                      {preset.name}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="custom-directory-rules">自定义目录规则</Label>
                <Textarea
                  id="custom-directory-rules"
                  className="min-h-64 font-mono text-xs"
                  value={form.customDirectoryRules}
                  spellCheck={false}
                  onChange={(event) => update("customDirectoryRules", event.target.value)}
                />
                <span className="text-[11px] text-ink-muted">
                  YAML 键是目录，过滤键作为条件；按从上到下、深度优先命中第一个末级目录。过滤键：media_type、restricted、genre_ids、original_language、country、release_year。
                </span>
              </div>
            </div>
            <div className="mt-4">
              <Button variant="primary" size="sm" onClick={() => saveGroup("library")} disabled={pendingGroup !== null}>
                {pendingGroup === "library" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
          </Card>

          <Card className="p-4">
            <h2 className="m-0 text-[15px] font-semibold">整理命名</h2>
            <p className="mb-4 mt-1 text-xs text-ink-muted">文件夹命名决定所有作品目录；电影命名和剧集命名决定入库文件名。</p>
            <div className="grid gap-5">
              <div className="flex flex-col gap-2">
                <Label>文件夹命名</Label>
                <NamingPartsBuilder
                  values={form.folderNamingParts}
                  episodePadding={form.episodePadding}
                  episodePaddingFields={form.episodePaddingFields}
                  fields={["titleZh", "titleEn", "year", "externalId"]}
                  showEpisodePadding={false}
                  folder
                  onChange={(parts: NamingPart[]) => update("folderNamingParts", parts)}
                  onEpisodePaddingChange={(value) => update("episodePadding", value)}
                  onEpisodePaddingFieldsChange={(fields) => update("episodePaddingFields", fields)}
                />
                <span className="text-[11px] text-ink-muted">
                  {"默认格式：中文名称 (年份) {外部 ID}；缺失字段自动省略，全部缺失时回退“未命名”。"}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <Label>电影命名</Label>
                <NamingPartsBuilder
                  values={form.movieNamingParts}
                  episodePadding={form.episodePadding}
                  episodePaddingFields={form.episodePaddingFields}
                  fields={["titleZh", "titleEn", "year", "resolution", "source", "videoCodec", "audioCodec", "edition"]}
                  showEpisodePadding={false}
                  movie
                  onChange={(parts: NamingPart[]) => update("movieNamingParts", parts)}
                  onEpisodePaddingChange={(value) => update("episodePadding", value)}
                  onEpisodePaddingFieldsChange={(fields) => update("episodePaddingFields", fields)}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label>剧集命名</Label>
                <NamingPartsBuilder
                  values={form.namingParts}
                  episodePadding={form.episodePadding}
                  episodePaddingFields={form.episodePaddingFields}
                  onChange={(parts: NamingPart[]) => update("namingParts", parts)}
                  onEpisodePaddingChange={(value) => update("episodePadding", value)}
                  onEpisodePaddingFieldsChange={(fields) => update("episodePaddingFields", fields)}
                />
              </div>
            </div>
            <div className="mt-4">
              <Button variant="primary" size="sm" onClick={() => saveGroup("naming")} disabled={pendingGroup !== null}>
                {pendingGroup === "naming" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="strm">
          <Card className="p-4">
            <h2 className="m-0 text-[15px] font-semibold">STRM</h2>
            <p className="mb-4 mt-1 text-xs text-ink-muted">STRM 生成设置。</p>
            <div className="grid gap-4">
              <label className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                <span>
                  <strong className="block text-[13px]">启用 STRM</strong>
                  <span className="text-[11px] text-ink-muted">开启后，新入库或重新整理的视频会生成 .strm 文件。</span>
                </span>
                <Switch checked={form.strmEnabled} onCheckedChange={(checked) => update("strmEnabled", checked)} />
              </label>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="strm-root">STRM 生成目录</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="strm-root"
                    className="min-w-0 flex-1"
                    value={form.strmRoot}
                    placeholder="D:\STRM"
                    onChange={(event) => update("strmRoot", event.target.value)}
                  />
                  {desktop ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void pickStrmRoot()}
                      disabled={pickingFolder}
                    >
                      <FolderOpen />
                      选择文件夹
                    </Button>
                  ) : null}
                </div>
                <span className="text-[11px] text-ink-muted">修改目录不会自动移动已有 STRM 文件。</span>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>STRM 播放方式</Label>
                <Select value={form.strmPlaybackMode} onValueChange={(value) => update("strmPlaybackMode", value)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="original">原始画质</SelectItem>
                    <SelectItem value="transcode">兼容模式</SelectItem>
                  </SelectContent>
                </Select>
                <span className="text-[11px] text-ink-muted">兼容模式仅对夸克生效，优先播放 H.264 转码流；没有可用转码时回退原文件。</span>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => saveGroup("strm")} disabled={pendingGroup !== null}>
                {pendingGroup === "strm" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
              <Button size="sm" onClick={rebuildStrmFiles} disabled={rebuildingStrm || !form.strmEnabled}>
                {rebuildingStrm ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                {rebuildingStrm ? "正在生成" : "立即重建"}
              </Button>
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="resources" className="space-y-4">
          <div>
            <h2 className="m-0 text-[15px] font-semibold">资源</h2>
            <p className="mb-0 mt-1 text-xs text-ink-muted">
              资源来源由插件提供；点击卡片配置参数并测试连接。
            </p>
          </div>
          {resourcePlugins.length === 0 ? (
            <div className="flex min-h-44 items-center rounded-panel border border-dashed border-line-strong bg-surface/60 p-6 text-[13px] text-ink-muted">
              暂无已启用的资源来源
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
              {resourcePlugins.map((plugin) => (
                <ResourceSourceCard
                  key={plugin.id}
                  plugin={plugin}
                  onClick={() => setResourceSettingsPlugin(plugin)}
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="notifications">
          <NotificationSettingsPanel />
        </TabsContent>

        <TabsContent value="metadata" className="space-y-4">
          <div>
            <h2 className="m-0 text-[15px] font-semibold">搜索 & 订阅</h2>
            <p className="mb-0 mt-1 text-xs text-ink-muted">选择参与搜索的元数据源；来源参数在「插件」页的插件设置中维护。</p>
          </div>
          <Card className="p-4">
            <Label>搜索数据源</Label>
            <div className="mt-2 grid gap-1 rounded-control border border-line bg-surface-inset p-2 sm:grid-cols-2">
              {form.metadataProviders.filter((provider) => provider.capabilities.search).map((provider) => {
                const checked = form.searchMetadataSources.includes(provider.id);
                return (
                  <label key={provider.id} className="flex items-start gap-2 rounded-control px-2 py-1.5 text-xs hover:bg-surface-hover">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={checked}
                      onChange={() =>
                        update(
                          "searchMetadataSources",
                          checked
                            ? form.searchMetadataSources.filter((id) => id !== provider.id)
                            : [...form.searchMetadataSources, provider.id]
                        )
                      }
                    />
                    <span>
                      <strong className="block text-ink">{provider.name}</strong>
                      <span className="block text-[11px] text-ink-muted">{provider.description}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            <span className="mt-1 block text-[11px] text-ink-muted">可多选；至少保留一个搜索数据源。</span>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={() => saveGroup("metadata")} disabled={pendingGroup !== null}>
                {pendingGroup === "metadata" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
              <Button size="sm" variant="danger" onClick={() => setClearCacheOpen(true)} disabled={clearingCache}>
                {clearingCache ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                清理缓存
              </Button>
            </div>
          </Card>
          <div>
            <h3 className="mb-2 mt-0 text-sm font-semibold">元数据源</h3>
            <div className="grid gap-3 md:grid-cols-2">
              {form.metadataProviders.map((provider) => (
                <MetadataProviderCard key={provider.id} provider={provider} />
              ))}
            </div>
          </div>
        </TabsContent>
        {desktop ? (
          <TabsContent value="desktop" className="space-y-4">
            <Card className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="m-0 text-[15px] font-semibold">开机自启</h2>
                  <p className="mb-0 mt-1 text-xs text-ink-muted">
                    登录 Windows 时自动在托盘启动，不显示主窗口；默认关闭。
                  </p>
                </div>
                <Switch
                  checked={autostart}
                  disabled={autostartBusy}
                  onCheckedChange={(checked) => void toggleAutostart(checked)}
                  aria-label="开机自启"
                />
              </div>
            </Card>
            <Card className="p-4">
              <h2 className="m-0 text-[15px] font-semibold">Windows 通知</h2>
              <p className="mb-3 mt-1 text-xs text-ink-muted">
                窗口不在前台时，以下事件会显示为 Windows 通知；窗口在前台时只显示应用内提示，不重复弹窗。点击通知会打开对应页面。外部通知渠道不受此设置影响。
              </p>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[13px] font-medium">启用桌面通知</span>
                  <Switch
                    checked={notificationPrefs.enabled}
                    disabled={notificationPrefsBusy}
                    onCheckedChange={(checked) =>
                      void saveNotificationPrefs({ ...notificationPrefs, enabled: checked })
                    }
                    aria-label="启用桌面通知"
                  />
                </div>
                {(
                  [
                    ["warning", "警告", "警告级别的事件提醒。"],
                    ["error", "错误", "错误级别的事件提醒。"],
                    ["taskComplete", "任务完成", "巡检、整理、核对、媒体整理和插件任务完成。"]
                  ] as const
                ).map(([key, label, description]) => (
                  <div key={key} className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[13px]">{label}</div>
                      <div className="text-xs text-ink-muted">{description}</div>
                    </div>
                    <Switch
                      checked={notificationPrefs[key]}
                      disabled={notificationPrefsBusy || !notificationPrefs.enabled}
                      onCheckedChange={(checked) =>
                        void saveNotificationPrefs({ ...notificationPrefs, [key]: checked })
                      }
                      aria-label={`桌面通知：${label}`}
                    />
                  </div>
                ))}
              </div>
            </Card>
            <Card className="p-4">
              <h2 className="m-0 text-[15px] font-semibold">本地端口</h2>
              <p className="mb-4 mt-1 text-xs text-ink-muted">
                桌面端只监听 127.0.0.1 的本地端口，默认 18480；访问地址随端口派生且只读。修改端口需要重新生成全部 STRM 文件。
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="desktop-port">端口</Label>
                  <Input
                    id="desktop-port"
                    inputMode="numeric"
                    className="w-32"
                    value={portDraft}
                    onChange={(event) => {
                      setPortDraft(event.target.value);
                      setPortError("");
                    }}
                  />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setPortError("");
                    setPortDialogOpen(true);
                  }}
                  disabled={changingPort}
                >
                  修改端口
                </Button>
                <span className="text-xs text-ink-muted">当前端口：{desktopPort || "-"}</span>
              </div>
            </Card>
            <Card className="p-4">
              <h2 className="m-0 text-[15px] font-semibold">备份与恢复</h2>
              <p className="mb-4 mt-1 text-xs text-ink-muted">
                生成带密码加密的 .dvbackup 文件，包含数据库一致性快照、密钥、头像和已安装插件；不包含日志、缓存、令牌和桌面设置。备份密码无法找回，请妥善保管。
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button size="sm" variant="primary" onClick={openBackupDialog}>
                  <Save />
                  生成备份
                </Button>
                <Button size="sm" onClick={openRestoreDialog}>
                  <RefreshCw />
                  恢复备份
                </Button>
                {lastBackupPath ? (
                  <span className="min-w-0 flex-1 break-all text-xs text-ink-muted">
                    上次备份：{lastBackupPath}
                  </span>
                ) : null}
              </div>
            </Card>
            <Card className="p-4">
              <h2 className="m-0 text-[15px] font-semibold">诊断包</h2>
              <p className="mb-4 mt-1 text-xs text-ink-muted">
                导出日志、版本信息与脱敏运行摘要，用于排查问题。诊断包不包含密钥、令牌、password、Cookie、账号凭据、数据库连接或环境变量，也不会自动上传。
              </p>
              <DiagnosticsExportButton variant="primary" size="sm" />
            </Card>
            <Card className="p-4">
              <h2 className="m-0 text-[15px] font-semibold">数据目录</h2>
              <p className="mb-4 mt-1 text-xs text-ink-muted">桌面端固定使用本机数据目录。</p>
              <div className="flex flex-wrap items-center gap-3">
                <code className="min-w-0 flex-1 break-all rounded-control border border-line bg-surface-inset px-3 py-2 font-mono text-xs text-ink-secondary">
                  {desktopDataDir || "-"}
                </code>
                <Button size="sm" variant="primary" onClick={() => void openDataDir()} disabled={openingDataDir}>
                  <FolderOpen />
                  打开数据目录
                </Button>
              </div>
            </Card>
          </TabsContent>
        ) : null}
      </Tabs>

      {resourceSettingsPlugin ? (
        <PluginSettingsDialog
          plugin={resourceSettingsPlugin}
          open
          onOpenChange={(open) => {
            if (!open) setResourceSettingsPlugin(null);
          }}
          onSaved={loadResourcePlugins}
        />
      ) : null}

      <Dialog open={pendingPreset !== null} onOpenChange={(open) => !open && setPendingPreset(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认覆盖当前规则？</DialogTitle>
            <DialogDescription>
              {pendingPreset ? `将用「${pendingPreset.name}」覆盖当前 YAML 规则。覆盖后仍需点击“保存”才会生效。` : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingPreset(null)}>取消</Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!pendingPreset) return;
                update("customDirectoryRules", pendingPreset.rules);
                toast.success(`已载入「${pendingPreset.name}」，保存后对新媒体生效。`);
                setPendingPreset(null);
              }}
            >
              覆盖规则
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={clearCacheOpen} onOpenChange={setClearCacheOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>清理元数据缓存？</DialogTitle>
            <DialogDescription>
              会删除全部已缓存的元数据详情与季集数据。下一次巡检或页面请求会重新访问对应元数据源。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setClearCacheOpen(false)} disabled={clearingCache}>取消</Button>
            <Button variant="danger" onClick={clearCache} disabled={clearingCache}>
              {clearingCache ? <LoaderCircle className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              清理缓存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={portDialogOpen}
        onOpenChange={(open) => {
          if (!changingPort) setPortDialogOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>修改本地端口？</DialogTitle>
            <DialogDescription>
              将本地端口修改为 {portDraft.trim() || "-"} 后，需要重新生成全部 STRM 文件，旧 .strm 将指向新地址。确定继续吗？
            </DialogDescription>
          </DialogHeader>
          {portError ? (
            <p className="mb-3 rounded-control border border-danger-line bg-danger-soft px-3 py-2 text-body text-danger" role="alert">
              {portError}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPortDialogOpen(false)} disabled={changingPort}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void changePort()} disabled={changingPort}>
              {changingPort ? <LoaderCircle className="size-4 animate-spin" /> : null}
              修改并重建 STRM
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={backupDialogOpen}
        onOpenChange={(open) => {
          if (!creatingBackup) setBackupDialogOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>生成加密备份</DialogTitle>
            <DialogDescription>
              备份使用你设置的密码加密（AES-256-GCM）。密码不会保存，忘记后无法恢复备份。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="backup-path">保存位置</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="backup-path"
                  className="min-w-0 flex-1"
                  value={backupPath}
                  onChange={(event) => {
                    setBackupPath(event.target.value);
                    setBackupError("");
                  }}
                  placeholder="例如 D:\Backups\drivevision-20261224.dvbackup"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void chooseBackupPath()}
                  disabled={pickingBackupPath || creatingBackup}
                >
                  {pickingBackupPath ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}
                  选择位置
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="backup-password">备份密码</Label>
              <Input
                id="backup-password"
                type="password"
                autoComplete="new-password"
                value={backupPassword}
                onChange={(event) => {
                  setBackupPassword(event.target.value);
                  setBackupError("");
                }}
                placeholder="至少 8 个字符"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="backup-password-confirm">确认备份密码</Label>
              <Input
                id="backup-password-confirm"
                type="password"
                autoComplete="new-password"
                value={backupPasswordConfirm}
                onChange={(event) => {
                  setBackupPasswordConfirm(event.target.value);
                  setBackupError("");
                }}
                placeholder="再次输入备份密码"
              />
            </div>
            <div className="rounded-panel border border-warning/35 bg-warning/5 p-3 text-xs text-ink-secondary">
              备份密码无法找回。请把密码与备份文件分开保存。
            </div>
            <ErrorBox message={backupError} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setBackupDialogOpen(false)} disabled={creatingBackup}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void submitBackup()} disabled={creatingBackup}>
              {creatingBackup ? <LoaderCircle className="animate-spin" /> : null}
              {creatingBackup ? "正在生成…" : "生成备份"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={restoreDialogOpen}
        onOpenChange={(open) => {
          if (!restoring) setRestoreDialogOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>从备份恢复</DialogTitle>
            <DialogDescription>
              选择 .dvbackup 文件并输入备份密码。恢复会替换当前数据库、密钥、头像和已安装插件。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="restore-path">备份文件</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="restore-path"
                  className="min-w-0 flex-1"
                  value={restorePath}
                  onChange={(event) => {
                    setRestorePath(event.target.value);
                    setRestoreError("");
                  }}
                  placeholder="选择或输入 .dvbackup 文件路径"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void chooseRestoreFile()}
                  disabled={pickingRestoreFile || restoring}
                >
                  {pickingRestoreFile ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}
                  选择文件
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="restore-password">备份密码</Label>
              <Input
                id="restore-password"
                type="password"
                autoComplete="off"
                value={restorePassword}
                onChange={(event) => {
                  setRestorePassword(event.target.value);
                  setRestoreError("");
                }}
                placeholder="生成备份时设置的密码"
              />
            </div>
            <div className="rounded-panel border border-warning/35 bg-warning/5 p-3 text-xs text-ink-secondary">
              恢复前会自动把当前数据快照保存到数据目录的 backups\pre-restore，恢复失败会自动回滚。恢复成功后应用自动重启；当前机器的端口、自启、窗口和通知设置保持不变。
            </div>
            <ErrorBox message={restoreError} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRestoreDialogOpen(false)} disabled={restoring}>
              取消
            </Button>
            <Button variant="danger" onClick={beginRestore} disabled={restoring}>
              下一步
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={restoreConfirmOpen}
        onOpenChange={(open) => {
          if (!restoring) setRestoreConfirmOpen(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认替换当前数据？</DialogTitle>
            <DialogDescription>
              当前数据库、密钥、头像和已安装插件将被备份内容替换。恢复期间盘影会停止服务，成功后自动重启；失败时自动回滚到恢复前快照。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRestoreConfirmOpen(false)} disabled={restoring}>
              取消
            </Button>
            <Button variant="danger" onClick={() => void submitRestore()} disabled={restoring}>
              {restoring ? <LoaderCircle className="animate-spin" /> : null}
              {restoring ? "正在恢复…" : "替换并恢复"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function TestResult({ result }: { result: { ok: boolean; message: string } }) {
  return (
    <span className={`flex items-start gap-1.5 text-[11px] ${result.ok ? "text-success" : "text-danger"}`}>
      {result.ok ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : <CircleX className="mt-0.5 size-3.5 shrink-0" />}
      <span>{result.message}</span>
    </span>
  );
}

function ResourceSourceCard({ plugin, onClick }: { plugin: PluginRow; onClick: () => void }) {
  const manifest = plugin.manifest;
  const type = manifest.type;
  const typeLabel = type ? (type === "resource-source" ? "资源来源" : type) : "";
  return (
    <Card className="h-[150px] min-w-0 max-w-[350px] overflow-hidden transition-colors hover:border-line-strong">
      <button
        type="button"
        className="flex h-full w-full flex-col text-left focus-visible:outline-none"
        onClick={onClick}
      >
        <div className="flex min-w-0 flex-1 gap-3 px-3 py-2.5">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="size-2 shrink-0 rounded-full bg-success"
                role="img"
                aria-label="已启用"
                title="已启用"
              />
              <h2 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold">{manifest.name}</h2>
              <span className="shrink-0 rounded-full border border-line bg-surface-raised px-2 py-0.5 font-mono text-[11px] leading-4 text-ink-muted">
                v{plugin.version}
              </span>
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
              <p className="mb-0 line-clamp-2 min-w-0 text-xs leading-4 text-ink-muted">
                {manifest.description || "没有描述。"}
              </p>
              <PluginIcon
                pluginId={plugin.id}
                fallback={manifest.name}
                className="size-10 shrink-0 rounded-[10px] object-cover text-sm"
              />
            </div>
          </div>
        </div>
        <div className="flex h-9 shrink-0 items-center gap-2 border-t border-line bg-surface-inset/50 px-3">
          {plugin.source === "builtin" ? (
            <img src="/favicon.svg" alt="" className="size-5 shrink-0 rounded-full object-cover" />
          ) : (
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-raised text-[10px] font-semibold text-ink-muted">
              {(manifest.author || plugin.id).slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-xs text-ink-muted">
            {manifest.author || plugin.id}
          </span>
          {typeLabel ? <span className="shrink-0 text-xs text-ink-muted">{typeLabel}</span> : null}
          <Badge variant={plugin.configured ? "success" : "warning"}>
            {plugin.configured ? "已配置" : "未配置"}
          </Badge>
        </div>
      </button>
    </Card>
  );
}

function MetadataProviderCard({ provider }: { provider: MetadataProvider }) {
  const secretFields = provider.fields.filter((field) => field.secret);
  const configured = secretFields.filter((field) => provider.secretConfigured[field.key]).length;
  const secretLabel = secretFields.length === 0
    ? "无需密钥"
    : configured === 0
      ? "未配置"
      : configured === secretFields.length
        ? "已配置"
        : `${configured}/${secretFields.length} 已配置`;
  const secretVariant = secretFields.length === 0
    ? "default"
    : configured === 0
      ? "default"
      : configured === secretFields.length
        ? "success"
        : "warning";
  const capabilities = [
    provider.capabilities.discover ? "发现" : "",
    provider.capabilities.search ? "搜索" : "",
    provider.capabilities.detail ? "详情" : "",
    provider.capabilities.season ? "季集" : "",
    provider.capabilities.imageUrl ? "图片" : ""
  ].filter(Boolean).join(" · ");
  return (
    <Card className="p-4">
      <div className="flex items-start gap-2">
        <span className={`mt-1 size-2 shrink-0 rounded-full ${secretLabel === "已配置" || secretLabel === "无需密钥" ? "bg-success" : "border border-ink-muted"}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-sm">{provider.name}</strong>
            <Badge variant={secretVariant as "default" | "success" | "warning"}>{secretLabel}</Badge>
            <Badge variant={provider.required ? "info" : "default"}>{provider.required ? "必需内置" : provider.version}</Badge>
            <Badge>只读</Badge>
          </div>
          <p className="mb-0 mt-1 text-xs text-ink-muted">{provider.description}</p>
          <p className="mb-0 mt-2 text-[11px] text-ink-muted">{capabilities}</p>
        </div>
      </div>
    </Card>
  );
}
