import { useEffect, useRef, useState } from "react";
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
import {
  clearMetadataCache,
  getSettings,
  rebuildStrm,
  saveSettings,
  testJying,
  testPanSou,
  testProxy,
  triggerInspection,
  type MetadataProvider,
  type NamingPart,
  type Settings
} from "../api";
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
type SaveGroup =
  | Exclude<SettingsTab, "notifications">
  | "proxy"
  | "inspectionPreferences"
  | "model"
  | "naming";

const saveNotices: Record<SaveGroup, string> = {
  system: "基础设置已保存。",
  proxy: "代理设置已保存，代理规则从下一次请求生效。",
  inspection: "巡检设置已保存。",
  inspectionPreferences: "巡检偏好已保存。",
  library: "媒体库设置已保存。目录变更不会自动移动已有文件。",
  strm: "STRM 设置已保存。",
  model: "模型设置已保存，切换的模型从下一次请求生效。",
  resources: "资源设置已保存，PanSou 与聚影配置从下一次请求生效。",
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

export default function SettingsPage() {
  const toast = useToast();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>("system");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pendingGroup, setPendingGroup] = useState<SaveGroup | null>(null);
  const [inspectionDraft, setInspectionDraft] = useState("");
  const [inspectionTimeError, setInspectionTimeError] = useState("");
  const [triggeringInspection, setTriggeringInspection] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<(typeof directoryPresets)[number] | null>(null);
  const [resourceDialog, setResourceDialog] = useState<"pansou" | "jying" | null>(null);
  const [resourceSnapshot, setResourceSnapshot] = useState<Settings | null>(null);
  const [panSouTesting, setPanSouTesting] = useState(false);
  const [panSouResult, setPanSouResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [jyingTesting, setJyingTesting] = useState(false);
  const [jyingResult, setJyingResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [jyingApiKey, setJyingApiKey] = useState("");
  const [clearJyingApiKey, setClearJyingApiKey] = useState(false);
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

  async function load() {
    setLoading(true);
    setError("");
    try {
      const value = await getSettings();
      if (!mountedRef.current) return;
      setSettings(value);
      setGlobalProxyMode(value.proxyUrl.trim() ? "custom" : "direct");
      setForm({ ...value, proxyNoProxy: normalizeProxyNoProxy(value.proxyNoProxy) });
      setInspectionDraft(nextAvailableInspectionTime(value.inspectionTimes ?? []));
      setSourcePreferencesText((value.sourcePreferences ?? []).join(", "));
      setJyingApiKey("");
      setClearJyingApiKey(false);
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
      if (group === "resources") {
        setJyingApiKey("");
        setClearJyingApiKey(false);
        setJyingResult(null);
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
        return {
          appBaseUrl: form.appBaseUrl
        };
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
      case "library":
        return { libraryRoot: form.libraryRoot, customDirectoryRules: form.customDirectoryRules, restrictedRatingScope: form.restrictedRatingScope };
      case "strm":
        return { strmEnabled: form.strmEnabled, strmRoot: form.strmRoot, strmPlaybackMode: form.strmPlaybackMode };
      case "model":
        return { modelConfigs: form.modelConfigs, activeModelId: form.activeModelId };
      case "resources":
        return {
          panSouEnabled: form.panSouEnabled,
          panSouBaseUrl: form.panSouBaseUrl,
          jyingEnabled: form.jyingEnabled,
          jyingApiKey: clearJyingApiKey ? "" : jyingApiKey.trim() || undefined
        };
      case "metadata":
        return { searchMetadataSources: form.searchMetadataSources };
      case "naming":
        return {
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
      case "library": return ["libraryRoot", "customDirectoryRules", "restrictedRatingScope"];
      case "strm": return ["strmEnabled", "strmRoot", "strmPlaybackMode"];
      case "model": return ["modelConfigs", "activeModelId"];
      case "resources": return ["panSouEnabled", "panSouBaseUrl", "jyingEnabled", "jyingApiKeyConfigured"];
      case "metadata": return ["searchMetadataSources", "metadataProviders"];
      case "naming": return ["movieNamingParts", "namingParts", "episodePadding", "episodePaddingFields"];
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

  async function runPanSouTest() {
    if (!form) return;
    const baseUrl = form.panSouBaseUrl.trim();
    if (!baseUrl) return setPanSouResult({ ok: false, message: "请先填写 PanSou 地址。" });
    setPanSouTesting(true);
    setPanSouResult(null);
    try {
      const result = await testPanSou(baseUrl);
      const health = result.health as { status?: string; plugins?: unknown[]; channels?: unknown[] } | undefined;
      if (health?.status && health.status.toLowerCase() !== "ok") {
        setPanSouResult({ ok: false, message: `盘搜服务可达，但返回状态：${health.status}。` });
      } else {
        const details = [
          health?.plugins?.length ? `${health.plugins.length} 个插件` : "",
          health?.channels?.length ? `${health.channels.length} 个频道` : ""
        ].filter(Boolean).join("、");
        setPanSouResult({ ok: true, message: `盘搜可用：耗时 ${result.latencyMs} ms${details ? `，已加载 ${details}。` : "。"}` });
      }
    } catch (caught) {
      setPanSouResult({ ok: false, message: `盘搜不可用：${caught instanceof Error ? caught.message : "连接测试失败。"}` });
    } finally {
      setPanSouTesting(false);
    }
  }

  async function runJyingTest() {
    if (clearJyingApiKey) return setJyingResult({ ok: false, message: "已选择清除聚影 API Key。" });
    const apiKey = jyingApiKey.trim();
    if (!apiKey && !form?.jyingApiKeyConfigured) return setJyingResult({ ok: false, message: "请先填写聚影 API Key。" });
    setJyingTesting(true);
    setJyingResult(null);
    try {
      const result = await testJying(apiKey);
      setJyingResult({ ok: true, message: `聚影可用：耗时 ${result.latencyMs} ms。` });
    } catch (caught) {
      setJyingResult({ ok: false, message: `聚影不可用：${caught instanceof Error ? caught.message : "连接测试失败。"}` });
    } finally {
      setJyingTesting(false);
    }
  }

  function openResourceDialog(kind: "pansou" | "jying") {
    if (!form) return;
    setResourceSnapshot(form);
    setPanSouResult(null);
    setJyingResult(null);
    setError("");
    setResourceDialog(kind);
  }

  function closeResourceDialog() {
    if (resourceSnapshot) setForm(resourceSnapshot);
    setResourceSnapshot(null);
    setJyingApiKey("");
    setClearJyingApiKey(false);
    setPanSouResult(null);
    setJyingResult(null);
    setError("");
    setResourceDialog(null);
  }

  async function saveResourceDialog() {
    if (resourceDialog === "pansou" && !form?.panSouBaseUrl.trim()) {
      setError("请填写 PanSou 地址。");
      return;
    }
    const saved = await saveGroup("resources");
    if (saved) {
      setResourceSnapshot(null);
      setResourceDialog(null);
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

  const resourceSources = [
    form.panSouEnabled ? "PanSou" : "",
    form.jyingEnabled ? "聚影" : ""
  ].filter(Boolean);
  const jyingKeyAvailable = !clearJyingApiKey && Boolean(jyingApiKey.trim() || form.jyingApiKeyConfigured);

  return (
    <section className="space-y-4">
      <Tabs value={activeTab} onValueChange={(value) => { setActiveTab(value as SettingsTab); setError(""); }}>
        <TabsList className="sticky top-14 z-20 flex h-auto w-fit max-w-full flex-wrap">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <TabsTrigger key={tab.id} value={tab.id} disabled={pendingGroup !== null}>
                <Icon className="size-4" />
                {tab.label}
              </TabsTrigger>
            );
          })}
        </TabsList>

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
                onChange={(event) => update("appBaseUrl", event.target.value)}
                placeholder="http://192.168.1.10:3000"
              />
              <span className="text-[11px] text-ink-muted">
                外部通知里的“查看详情”和 .strm 播放地址都会使用这个地址，需填写外部设备可访问的盘影 http(s) 地址。
              </span>
            </div>
            <div className="mt-4 rounded-control border border-line bg-surface-inset p-3 text-xs text-ink-muted">
              保存修改后，STRM 已启用时会自动重建全部 .strm 文件。
            </div>
            <div className="mt-4 flex items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => saveGroup("system")} disabled={pendingGroup !== null}>
                {pendingGroup === "system" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
                保存
              </Button>
            </div>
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
            <p className="mb-4 mt-1 text-xs text-ink-muted">分别决定电影和剧集的入库文件命名；剧集支持集数格式。</p>
            <div className="grid gap-5">
              <div className="flex flex-col gap-2">
                <Label>电影命名</Label>
                <NamingPartsBuilder
                  values={form.movieNamingParts}
                  episodePadding={form.episodePadding}
                  episodePaddingFields={form.episodePaddingFields}
                  fields={["titleZh", "titleEn", "year", "resolution", "source", "videoCodec", "audioCodec"]}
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
                <Input id="strm-root" value={form.strmRoot} placeholder="D:\STRM" onChange={(event) => update("strmRoot", event.target.value)} />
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
              PanSou 与聚影可分别开启或关闭；关闭后巡检不再请求该源，开启的源结果会合并去重。
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <Card className="p-4">
              <button type="button" className="w-full text-left" onClick={() => openResourceDialog("pansou")}>
                <span className="flex items-center gap-2">
                  <span className={`size-2 rounded-full ${form.panSouEnabled ? "bg-success" : "border border-ink-muted"}`} />
                  <strong className="text-sm">PanSou</strong>
                  <Badge>盘搜</Badge>
                </span>
                <p className="mb-2 mt-2 text-xs text-ink-muted">公共盘搜或自建实例，参与巡检资源搜索。</p>
                <span className="block truncate font-mono text-[11px] text-ink-muted">{form.panSouBaseUrl || "未填写地址"}</span>
                <Badge variant={form.panSouEnabled ? "success" : "default"} className="mt-2">{form.panSouEnabled ? "已启用" : "已停用"}</Badge>
              </button>
            </Card>
            <Card className="p-4">
              <button type="button" className="w-full text-left" onClick={() => openResourceDialog("jying")}>
                <span className="flex items-center gap-2">
                  <span className={`size-2 rounded-full ${form.jyingEnabled && form.jyingApiKeyConfigured ? "bg-success" : "border border-ink-muted"}`} />
                  <strong className="text-sm">聚影</strong>
                  <Badge>个人 API</Badge>
                </span>
                <p className="mb-2 mt-2 text-xs text-ink-muted">使用个人只读 API Key 查询聚影影片资源。</p>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant={form.jyingApiKeyConfigured ? "info" : "warning"}>{form.jyingApiKeyConfigured ? "已配置 Key" : "待配置 Key"}</Badge>
                  <Badge variant={form.jyingEnabled ? "success" : "default"}>{form.jyingEnabled ? "已启用" : "已停用"}</Badge>
                </div>
              </button>
            </Card>
          </div>
          {resourceSources.length === 0 ? <p className="m-0 text-xs text-ink-muted">当前没有启用任何资源源。</p> : null}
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
      </Tabs>

      <Dialog open={resourceDialog !== null} onOpenChange={(open) => !open && closeResourceDialog()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{resourceDialog === "pansou" ? "PanSou" : "聚影"}</DialogTitle>
            <DialogDescription>
              {resourceDialog === "pansou"
                ? "配置盘搜地址并测试连通性；停用后巡检不再请求该源。"
                : "配置聚影个人只读 API Key；Key 只在服务端加密保存。"}
            </DialogDescription>
          </DialogHeader>
          {resourceDialog && form ? (
            <div className="grid gap-4">
              <label className="flex items-center justify-between gap-3 rounded-panel border border-line bg-surface-inset p-3">
                <span>
                  <strong className="block text-[13px]">{resourceDialog === "pansou" ? "启用 PanSou" : "启用聚影"}</strong>
                  <span className="text-[11px] text-ink-muted">
                    {resourceDialog === "pansou"
                      ? form.panSouEnabled ? "已启用，巡检会请求 PanSou。" : "已停用，巡检不会请求 PanSou。"
                      : form.jyingEnabled ? "已启用，巡检会请求聚影。" : "已停用，巡检不会请求聚影。"}
                  </span>
                </span>
                <Switch
                  checked={resourceDialog === "pansou" ? form.panSouEnabled : form.jyingEnabled}
                  onCheckedChange={(checked) =>
                    resourceDialog === "pansou" ? update("panSouEnabled", checked) : update("jyingEnabled", checked)
                  }
                />
              </label>
              {resourceDialog === "pansou" ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="pansou-base-url">PanSou 地址</Label>
                  <div className="flex gap-2">
                    <Input
                      id="pansou-base-url"
                      value={form.panSouBaseUrl}
                      placeholder="https://pansou.app"
                      onChange={(event) => {
                        update("panSouBaseUrl", event.target.value);
                        setPanSouResult(null);
                      }}
                    />
                    <Button size="sm" onClick={runPanSouTest} disabled={panSouTesting || !form.panSouBaseUrl.trim()}>
                      {panSouTesting ? <LoaderCircle className="size-4 animate-spin" /> : <Wifi className="size-4" />}
                      测试连接
                    </Button>
                  </div>
                  <span className="text-[11px] text-ink-muted">测试只会访问当前输入地址，不会保存设置。</span>
                  {panSouResult ? <TestResult result={panSouResult} /> : null}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="jying-api-key">聚影 API Key</Label>
                  <div className="flex gap-2">
                    <Input
                      id="jying-api-key"
                      type="password"
                      value={jyingApiKey}
                      placeholder={form.jyingApiKeyConfigured ? "已保存，留空保持不变" : "填写聚影个人 API Key"}
                      disabled={clearJyingApiKey}
                      onChange={(event) => {
                        setJyingApiKey(event.target.value);
                        setJyingResult(null);
                      }}
                    />
                    <Button
                      size="sm"
                      onClick={runJyingTest}
                      disabled={jyingTesting || clearJyingApiKey || (!jyingApiKey.trim() && !form.jyingApiKeyConfigured)}
                    >
                      {jyingTesting ? <LoaderCircle className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
                      测试连接
                    </Button>
                  </div>
                  <span className="text-[11px] text-ink-muted">
                    使用聚影个人只读接口 X-API-Key；Key 只在服务端加密保存，不会回传到浏览器。
                  </span>
                  {form.jyingApiKeyConfigured ? (
                    <label className="flex items-center gap-2 text-xs text-ink-secondary">
                      <input
                        type="checkbox"
                        checked={clearJyingApiKey}
                        onChange={(event) => {
                          setClearJyingApiKey(event.target.checked);
                          setJyingResult(null);
                        }}
                      />
                      清除已保存的聚影 API Key
                    </label>
                  ) : null}
                  {form.jyingEnabled && !jyingKeyAvailable ? (
                    <span className="text-[11px] text-warning">已启用但尚未配置 Key；保存后巡检会跳过聚影，补上 Key 才会参与搜索。</span>
                  ) : null}
                  {jyingResult ? <TestResult result={jyingResult} /> : null}
                </div>
              )}
              {error ? <p className="m-0 text-xs text-danger">{error}</p> : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={closeResourceDialog} disabled={pendingGroup !== null}>取消</Button>
            <Button variant="primary" onClick={saveResourceDialog} disabled={pendingGroup !== null}>
              {pendingGroup === "resources" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
