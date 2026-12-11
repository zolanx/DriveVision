"use client";

import * as PopoverPrimitive from "@radix-ui/react-popover";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Blocks,
  Database,
  ExternalLink,
  FileText,
  Info,
  LoaderCircle,
  MoreVertical,
  PackageCheck,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Store,
  Trash2,
  Upload
} from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { PluginDialog } from "@/components/plugin-dialogs";
import { PluginIcon } from "@/components/plugin-icon";
import { useToast } from "@/components/toast";
import { formatDateTime } from "@/lib/format";
import type {
  PluginCardView,
  PluginCatalogData,
  PluginDialogKind,
  PluginDiscoverView,
  PluginRepositoryView
} from "@/lib/plugins";

const tabs = [
  { id: "builtin", label: "内置", icon: Blocks },
  { id: "discover", label: "发现", icon: Store },
  { id: "installed", label: "已安装", icon: PackageCheck }
] as const;

type PluginTab = (typeof tabs)[number]["id"];

export function PluginCatalog({ catalog }: { catalog: PluginCatalogData }) {
  const router = useRouter();
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<PluginTab>("builtin");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    kind: PluginDialogKind;
    card: PluginCardView;
  } | null>(null);
  const [uninstallTarget, setUninstallTarget] =
    useState<PluginCardView | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [developerMode, setDeveloperMode] = useState(catalog.developerMode);
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [repositoryError, setRepositoryError] = useState<string | null>(null);
  const [repositoryTarget, setRepositoryTarget] =
    useState<PluginRepositoryView | null>(null);
  const [repositoryRemoving, setRepositoryRemoving] = useState(false);
  const [repositoryRemoveError, setRepositoryRemoveError] = useState<
    string | null
  >(null);
  const [selectedPackage, setSelectedPackage] = useState<File | null>(null);
  const [packageError, setPackageError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const repositoryInputRef = useRef<HTMLInputElement>(null);
  const packageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDeveloperMode(catalog.developerMode);
  }, [catalog.developerMode]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setDialog((current) => {
      if (!current) {
        return current;
      }
      const next = [...catalog.builtIn, ...catalog.installed].find(
        (card) => card.id === current.card.id
      );
      if (next) {
        return { ...current, card: next };
      }
      const discover = catalog.discover.find(
        (plugin) =>
          plugin.id === current.card.id &&
          plugin.repositoryUrl === current.card.sourceUrl
      );
      return discover
        ? { ...current, card: discoverCardView(discover) }
        : null;
    });
  }, [catalog]);

  const filteredDiscover = useMemo(() => {
    const query = debouncedSearch.trim().toLowerCase();
    if (!query) {
      return catalog.discover;
    }
    return catalog.discover.filter(
      (plugin) =>
        plugin.name.toLowerCase().includes(query) ||
        plugin.description.toLowerCase().includes(query)
    );
  }, [catalog.discover, debouncedSearch]);

  const counts: Record<PluginTab, number> = {
    builtin: catalog.builtIn.length,
    discover: catalog.discover.length,
    installed: catalog.installed.length
  };

  function openPrimary(card: PluginCardView) {
    if (card.actions.data) {
      setDialog({ kind: "data", card });
      return;
    }
    if (card.actions.settings) {
      setDialog({ kind: "settings", card });
      return;
    }
    if (card.actions.about) {
      setDialog({ kind: "about", card });
    }
  }

  function openMenuAction(kind: PluginDialogKind, card: PluginCardView) {
    setDialog({ kind, card });
  }

  function openDiscoverAbout(plugin: PluginDiscoverView) {
    setDialog({ kind: "about", card: discoverCardView(plugin) });
  }

  async function togglePlugin(card: PluginCardView) {
    setBusy(`toggle:${card.id}`);
    try {
      await requestOk(`/api/plugins/${encodeURIComponent(card.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !card.enabled })
      });
      toast.success(`${card.name}${card.enabled ? "已关闭" : "已启用"}。`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function uninstallPlugin() {
    if (!uninstallTarget) {
      return;
    }
    setUninstalling(true);
    setUninstallError(null);
    try {
      await requestOk(
        `/api/plugins/${encodeURIComponent(uninstallTarget.id)}`,
        { method: "DELETE" }
      );
      toast.success(`${uninstallTarget.name}已卸载。`);
      setDialog(null);
      setUninstallTarget(null);
      router.refresh();
    } catch (error) {
      setUninstallError(errorMessage(error));
    } finally {
      setUninstalling(false);
    }
  }

  async function toggleDeveloperMode() {
    setBusy("developer");
    try {
      const result = await requestOk<{ enabled: boolean }>(
        "/api/plugins/developer-mode",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: !developerMode })
        }
      );
      setDeveloperMode(result.enabled);
      toast.success(result.enabled ? "开发者模式已开启。" : "开发者模式已关闭。");
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function addRepository() {
    const url = repositoryUrl.trim();
    if (!url) {
      setRepositoryError("请输入 GitHub 仓库地址。");
      repositoryInputRef.current?.focus();
      return;
    }
    setRepositoryError(null);
    setBusy("repository:add");
    try {
      const repository = await requestOk<{ label: string }>(
        "/api/plugins/repositories",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url })
        }
      );
      setRepositoryUrl("");
      toast.success(`已添加仓库 ${repository.label}。`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function refreshRepository(repository: PluginRepositoryView) {
    setBusy(`repository:refresh:${repository.id}`);
    try {
      await requestOk(
        `/api/plugins/repositories/${repository.id}`,
        { method: "POST" }
      );
      toast.success(`${repository.label} 索引已刷新。`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function removeRepository() {
    if (!repositoryTarget) {
      return;
    }
    setRepositoryRemoving(true);
    setRepositoryRemoveError(null);
    try {
      await requestOk(
        `/api/plugins/repositories/${repositoryTarget.id}`,
        { method: "DELETE" }
      );
      toast.success(`已移除仓库 ${repositoryTarget.label}；已安装插件不受影响。`);
      setRepositoryTarget(null);
      router.refresh();
    } catch (error) {
      setRepositoryRemoveError(errorMessage(error));
    } finally {
      setRepositoryRemoving(false);
    }
  }

  async function installFromRepository(plugin: PluginDiscoverView) {
    if (!developerMode) {
      toast.warning("安装或更新第三方插件前，请先在发现设置中开启开发者模式。");
      return;
    }
    setBusy(`install:${plugin.repositoryId}:${plugin.id}`);
    try {
      await requestOk("/api/plugins/repositories/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          repositoryId: plugin.repositoryId,
          pluginId: plugin.id
        })
      });
      toast.success(`${plugin.name} ${plugin.version} 已安装。`);
      setActiveTab("installed");
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function uploadPlugin() {
    if (!selectedPackage) {
      setPackageError("请先选择 .zip 插件包。");
      packageInputRef.current?.focus();
      return;
    }
    setPackageError(null);
    if (!developerMode) {
      toast.warning("上传安装前，请先在发现设置中开启开发者模式。");
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", selectedPackage);
      const installed = await requestOk<{ name: string; version: string }>(
        "/api/plugins/upload",
        { method: "POST", body: form }
      );
      toast.success(`已安装 ${installed.name} ${installed.version}。`);
      setSelectedPackage(null);
      if (packageInputRef.current) {
        packageInputRef.current.value = "";
      }
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="card plugins-card">
      <div className="plugins-tabs" role="tablist" aria-label="插件分类">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`plugins-tab-${tab.id}`}
              className={`plugins-tab${active ? " active" : ""}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="plugins-panel"
              onClick={() => setActiveTab(tab.id)}
            >
              <Icon size={17} />
              <span>{tab.label}</span>
              <span className="plugins-tab-count">{counts[tab.id]}</span>
            </button>
          );
        })}
      </div>

      <div
        className="plugins-panel"
        id="plugins-panel"
        role="tabpanel"
        aria-labelledby={`plugins-tab-${activeTab}`}
      >
        {activeTab === "builtin" ? (
          <>
            <div className="plugins-section-head">
              <div>
                <h2>内置插件</h2>
                <p>随应用打包，默认安装；只能启用或关闭，不能卸载。</p>
              </div>
              <span className="badge badge-muted">{catalog.builtIn.length} 个</span>
            </div>
            <div className="plugin-grid">
              {catalog.builtIn.map((card) => (
                <PluginCard
                  key={card.id}
                  card={card}
                  busy={busy === `toggle:${card.id}`}
                  onOpen={openPrimary}
                  onDialog={openMenuAction}
                  onToggle={togglePlugin}
                  onUninstall={(plugin) => {
                    setUninstallError(null);
                    setUninstallTarget(plugin);
                  }}
                />
              ))}
            </div>
          </>
        ) : null}

        {activeTab === "discover" ? (
          <>
            <div className="plugins-section-head">
              <div>
                <h2>发现插件</h2>
                <p>
                  从已添加的 GitHub 仓库读取根目录 plugins.json；所有插件平铺展示，不分组。
                </p>
              </div>
              <span className="badge badge-muted">
                {filteredDiscover.length} / {catalog.discover.length} 个
              </span>
            </div>

            <div className="plugins-toolbar">
              <label className="plugin-search">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  placeholder="搜索插件名称或简介"
                  aria-label="搜索插件名称或简介"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
            </div>

            <details className="plugin-discover-settings">
              <summary>
                <Settings2 size={16} aria-hidden="true" />
                <span>发现设置</span>
                <span className="badge badge-muted">
                  {catalog.repositories.length} 个仓库
                </span>
              </summary>
              <div className="plugin-discover-settings-body">
                <div className="plugin-upload-row">
                  <div>
                    <strong>开发者模式</strong>
                    <p>安装或更新第三方插件、上传本地插件包时必需。</p>
                  </div>
                  <span className="settings-source-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={developerMode}
                      disabled={busy === "developer"}
                      aria-label="启用插件开发者模式"
                      onChange={toggleDeveloperMode}
                    />
                    <span
                      className="settings-source-switch-track"
                      aria-hidden="true"
                    />
                  </span>
                </div>

                <form
                  className="plugin-repository-add"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void addRepository();
                  }}
                >
                  <input
                    ref={repositoryInputRef}
                    value={repositoryUrl}
                    placeholder="https://github.com/owner/repo"
                    aria-label="GitHub 插件仓库地址"
                    aria-invalid={repositoryError ? "true" : undefined}
                    aria-describedby={
                      repositoryError ? "plugin-repository-error" : undefined
                    }
                    disabled={busy === "repository:add"}
                    onChange={(event) => {
                      setRepositoryUrl(event.target.value);
                      if (repositoryError) {
                        setRepositoryError(null);
                      }
                    }}
                  />
                  <button
                    className="button"
                    type="submit"
                    disabled={busy === "repository:add"}
                  >
                    {busy === "repository:add" ? (
                      <LoaderCircle className="spinner" size={15} />
                    ) : (
                      <Plus size={15} />
                    )}
                    添加仓库
                  </button>
                </form>
                {repositoryError ? (
                  <p
                    id="plugin-repository-error"
                    className="field-error"
                    role="alert"
                  >
                    {repositoryError}
                  </p>
                ) : null}
                <p className="field-hint">
                  只支持公开 GitHub 仓库。仓库根目录必须提供 plugins.json；一个仓库可以包含多个插件。
                </p>

                <div className="plugin-repository-list">
                  {catalog.repositories.length === 0 ? (
                    <p className="muted">还没有添加插件仓库。</p>
                  ) : (
                    catalog.repositories.map((repository) => (
                      <div
                        className="plugin-repository-row"
                        key={repository.id}
                      >
                        <div className="plugin-repository-copy">
                          <strong>{repository.label}</strong>
                          <p>
                            {repository.pluginCount} 个插件 ·{" "}
                            {repository.fetchedAt
                              ? `更新于 ${formatDateTime(repository.fetchedAt)}`
                              : "尚未读取"}
                          </p>
                          {repository.error ? (
                            <p className="plugin-repository-error">
                              {repository.error}
                            </p>
                          ) : null}
                        </div>
                        <div className="plugin-repository-actions">
                          <button
                            className="icon-button"
                            type="button"
                            title="刷新仓库索引"
                            aria-label={`刷新 ${repository.label}`}
                            disabled={
                              busy === `repository:refresh:${repository.id}`
                            }
                            onClick={() => void refreshRepository(repository)}
                          >
                            {busy === `repository:refresh:${repository.id}` ? (
                              <LoaderCircle className="spinner" size={15} />
                            ) : (
                              <RefreshCw size={15} />
                            )}
                          </button>
                          <button
                            className="icon-button plugin-repository-remove"
                            type="button"
                            title="移除仓库"
                            aria-label={`移除 ${repository.label}`}
                            onClick={() => {
                              setRepositoryRemoveError(null);
                              setRepositoryTarget(repository);
                            }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </details>

            {catalog.repositories.length === 0 ? (
              <EmptyState
                icon={<Store size={22} />}
                title="还没有插件仓库"
                description="展开发现设置，添加 GitHub 仓库地址后即可浏览和安装插件。"
              />
            ) : filteredDiscover.length === 0 ? (
              <EmptyState
                icon={<Search size={22} />}
                title="没有匹配的插件"
                description="搜索只匹配插件名称和简介，换个关键词试试。"
              />
            ) : (
              <div className="plugin-grid">
                {filteredDiscover.map((plugin) => (
                  <PluginDiscoverCard
                    key={`${plugin.repositoryId}:${plugin.id}`}
                    plugin={plugin}
                    busy={
                      busy === `install:${plugin.repositoryId}:${plugin.id}`
                    }
                    developerMode={developerMode}
                    onInstall={installFromRepository}
                    onAbout={openDiscoverAbout}
                  />
                ))}
              </div>
            )}
          </>
        ) : null}

        {activeTab === "installed" ? (
          <>
            <div className="plugins-section-head">
              <div>
                <h2>已安装的第三方插件</h2>
                <p>
                  来自 GitHub 仓库或手动上传；安装和更新需要开发者模式。
                </p>
              </div>
              <span className="badge badge-warning">未签名</span>
            </div>

            <div className="plugin-upload-panel">
              <div className="plugin-upload-row">
                <div>
                  <strong>本地安装</strong>
                  <p>上传 .zip 插件包；包根目录必须包含 manifest.json。</p>
                </div>
                <span
                  className={`badge ${developerMode ? "badge-success" : "badge-muted"}`}
                >
                  {developerMode ? "开发者模式已开启" : "开发者模式未开启"}
                </span>
              </div>
              <div className="plugin-upload-warning">
                <ShieldAlert size={16} aria-hidden="true" />
                <span>
                  第三方插件是未签名代码，只应在可信来源使用。SHA-256
                  只用于完整性记录，不作为信任依据。
                </span>
              </div>
              <div className="plugin-upload-controls">
                <input
                  ref={packageInputRef}
                  className="plugin-upload-input"
                  type="file"
                  accept=".zip,application/zip,application/x-zip-compressed"
                  disabled={!developerMode || uploading}
                  aria-invalid={packageError ? "true" : undefined}
                  aria-describedby={
                    packageError ? "plugin-package-error" : undefined
                  }
                  onChange={(event) => {
                    setSelectedPackage(event.target.files?.[0] ?? null);
                    setPackageError(null);
                  }}
                />
                <button
                  className="button"
                  type="button"
                  disabled={!developerMode || uploading}
                  onClick={uploadPlugin}
                >
                  {uploading ? (
                    <LoaderCircle className="spinner" size={15} />
                  ) : (
                    <Upload size={15} />
                  )}
                  {uploading ? "安装中" : "上传安装"}
                </button>
              </div>
              {selectedPackage ? (
                <p className="plugin-upload-file">
                  已选择 {selectedPackage.name} ·{" "}
                  {Math.max(1, Math.ceil(selectedPackage.size / 1024))} KB
                </p>
              ) : null}
              {packageError ? (
                <p
                  id="plugin-package-error"
                  className="field-error"
                  role="alert"
                >
                  {packageError}
                </p>
              ) : null}
              {!developerMode ? (
                <p className="field-hint">
                  到「发现」页签展开发现设置，开启开发者模式后即可安装。
                </p>
              ) : null}
            </div>

            {catalog.installed.length === 0 ? (
              <EmptyState
                icon={<PackageCheck size={22} />}
                title="还没有安装第三方插件"
                description="到「发现」页签添加仓库并安装，或在上方上传 .zip 插件包。"
              />
            ) : (
              <div className="plugin-grid">
                {catalog.installed.map((card) => (
                  <PluginCard
                    key={card.id}
                    card={card}
                    busy={busy === `toggle:${card.id}`}
                    onOpen={openPrimary}
                    onDialog={openMenuAction}
                    onToggle={togglePlugin}
                    onUninstall={(plugin) => {
                      setUninstallError(null);
                      setUninstallTarget(plugin);
                    }}
                  />
                ))}
              </div>
            )}
          </>
        ) : null}
      </div>

      {dialog ? (
        <PluginDialog
          open
          kind={dialog.kind}
          card={dialog.card}
          onOpenChange={(open) => {
            if (!open) {
              setDialog(null);
            }
          }}
          onChanged={() => router.refresh()}
        />
      ) : null}

      <ConfirmDialog
        open={uninstallTarget !== null}
        onOpenChange={(open) => {
          if (!open && !uninstalling) {
            setUninstallTarget(null);
          }
        }}
        title={`卸载${uninstallTarget?.name ?? "插件"}`}
        description="确定卸载这个第三方插件？安装包、配置和插件数据会删除；网盘账号、媒体文件、订阅和审计记录保留。"
        confirmLabel={uninstalling ? "卸载中..." : "卸载"}
        destructive
        confirmDisabled={uninstalling}
        closeOnConfirm={false}
        error={uninstallError}
        onConfirm={uninstallPlugin}
      />

      <ConfirmDialog
        open={repositoryTarget !== null}
        onOpenChange={(open) => {
          if (!open && !repositoryRemoving) {
            setRepositoryTarget(null);
          }
        }}
        title={`移除仓库 ${repositoryTarget?.label ?? ""}`}
        description="只移除插件仓库和索引缓存；已经安装的插件、插件数据和订阅都会保留。"
        confirmLabel={repositoryRemoving ? "移除中..." : "移除"}
        destructive
        confirmDisabled={repositoryRemoving}
        closeOnConfirm={false}
        error={repositoryRemoveError}
        onConfirm={removeRepository}
      />
    </section>
  );
}

function PluginCard({
  card,
  busy,
  onOpen,
  onDialog,
  onToggle,
  onUninstall
}: {
  card: PluginCardView;
  busy: boolean;
  onOpen: (card: PluginCardView) => void;
  onDialog: (kind: PluginDialogKind, card: PluginCardView) => void;
  onToggle: (card: PluginCardView) => void;
  onUninstall: (card: PluginCardView) => void;
}) {
  return (
    <article className="plugin-card is-clickable">
      <button
        className="plugin-card-hit"
        type="button"
        aria-label={`打开${card.name}`}
        onClick={() => onOpen(card)}
      />
      <header className="plugin-card-head">
        <span
          className={`plugin-status-dot${card.enabled ? " is-on" : ""}`}
          title={card.statusLabel}
          aria-label={card.statusLabel}
        />
        <h3>{card.name}</h3>
        <span className="plugin-card-version">v{card.version}</span>
      </header>
      <div className="plugin-card-body">
        <p className="plugin-card-description">{card.description}</p>
        <PluginIcon src={card.iconUrl} name={card.name} />
      </div>
      <footer className="plugin-card-foot">
        <span className="plugin-card-origin" title={card.author || "未提供作者"}>
          {card.origin === "builtin" ? "内置" : card.author || "未提供作者"}
        </span>
        <PluginCardMenu
          card={card}
          busy={busy}
          onDialog={onDialog}
          onToggle={onToggle}
          onUninstall={onUninstall}
        />
      </footer>
    </article>
  );
}

function PluginCardMenu({
  card,
  busy,
  onDialog,
  onToggle,
  onUninstall
}: {
  card: PluginCardView;
  busy: boolean;
  onDialog: (kind: PluginDialogKind, card: PluginCardView) => void;
  onToggle: (card: PluginCardView) => void;
  onUninstall: (card: PluginCardView) => void;
}) {
  const hasActions =
    card.actions.data ||
    card.actions.settings ||
    card.actions.about ||
    card.actions.toggle ||
    card.actions.uninstall;
  if (!hasActions) {
    return null;
  }
  return (
    <div className="plugin-card-menu">
      <PopoverPrimitive.Root>
        <PopoverPrimitive.Trigger asChild>
          <button
            className="plugin-card-menu-trigger"
            type="button"
            aria-label={`${card.name}更多操作`}
          >
            <MoreVertical size={18} strokeWidth={2.2} />
          </button>
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            className="plugin-card-menu-content"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-label={`${card.name}操作`}
          >
            {card.actions.data ? (
              <PopoverPrimitive.Close asChild>
                <button
                  className="plugin-card-menu-item"
                  type="button"
                  onClick={() => onDialog("data", card)}
                >
                  <Database size={16} />
                  <span>数据</span>
                </button>
              </PopoverPrimitive.Close>
            ) : null}
            {card.actions.settings ? (
              <PopoverPrimitive.Close asChild>
                <button
                  className="plugin-card-menu-item"
                  type="button"
                  onClick={() => onDialog("settings", card)}
                >
                  <Settings2 size={16} />
                  <span>设置</span>
                </button>
              </PopoverPrimitive.Close>
            ) : null}
            {card.actions.about ? (
              <PopoverPrimitive.Close asChild>
                <button
                  className="plugin-card-menu-item"
                  type="button"
                  onClick={() => onDialog("about", card)}
                >
                  <Info size={16} />
                  <span>关于</span>
                </button>
              </PopoverPrimitive.Close>
            ) : null}
            {card.actions.toggle || card.actions.uninstall ? (
              <div className="plugin-card-menu-separator" />
            ) : null}
            {card.actions.toggle ? (
              <PopoverPrimitive.Close asChild>
                <button
                  className="plugin-card-menu-item"
                  type="button"
                  disabled={busy}
                  onClick={() => onToggle(card)}
                >
                  {busy ? (
                    <LoaderCircle className="spinner" size={16} />
                  ) : (
                    <Power size={16} />
                  )}
                  <span>{card.enabled ? "关闭" : "启用"}</span>
                </button>
              </PopoverPrimitive.Close>
            ) : null}
            {card.actions.uninstall ? (
              <PopoverPrimitive.Close asChild>
                <button
                  className="plugin-card-menu-item is-danger"
                  type="button"
                  onClick={() => onUninstall(card)}
                >
                  <Trash2 size={16} />
                  <span>卸载</span>
                </button>
              </PopoverPrimitive.Close>
            ) : null}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}

function PluginDiscoverCard({
  plugin,
  busy,
  developerMode,
  onInstall,
  onAbout
}: {
  plugin: PluginDiscoverView;
  busy: boolean;
  developerMode: boolean;
  onInstall: (plugin: PluginDiscoverView) => void;
  onAbout: (plugin: PluginDiscoverView) => void;
}) {
  const installed =
    plugin.installState === "installed" || plugin.installState === "update";
  const installDisabled = !plugin.installable || !developerMode || busy;
  return (
    <article className="plugin-card is-clickable">
      <button
        className="plugin-card-hit"
        type="button"
        aria-label={`查看${plugin.name}详情`}
        onClick={() => onAbout(plugin)}
      />
      <header className="plugin-card-head">
        <span
          className={`plugin-status-dot${installed ? " is-on" : ""}`}
          title={plugin.installLabel}
          aria-label={plugin.installLabel}
        />
        <h3>{plugin.name}</h3>
        <span className="plugin-card-version">v{plugin.version}</span>
      </header>
      <div className="plugin-card-body">
        <p className="plugin-card-description">{plugin.description}</p>
        <PluginIcon src={plugin.iconUrl} name={plugin.name} />
      </div>
      <footer className="plugin-card-foot">
        <span className="plugin-card-origin" title={plugin.repositoryLabel}>
          {plugin.author || plugin.repositoryLabel}
        </span>
        <div className="plugin-discover-actions">
          <button
            className="button plugin-install-button"
            type="button"
            disabled={installDisabled}
            title={
              !developerMode && plugin.installable
                ? "需要开启开发者模式"
                : plugin.installLabel
            }
            onClick={() => onInstall(plugin)}
          >
            {busy ? (
              <LoaderCircle className="spinner" size={14} />
            ) : (
              <Plus size={14} />
            )}
            {!developerMode && plugin.installable
              ? "需开发者模式"
              : plugin.installLabel}
          </button>
          <PopoverPrimitive.Root>
            <PopoverPrimitive.Trigger asChild>
              <button
                className="plugin-card-menu-trigger"
                type="button"
                aria-label={`${plugin.name}更多操作`}
              >
                <MoreVertical size={18} strokeWidth={2.2} />
              </button>
            </PopoverPrimitive.Trigger>
            <PopoverPrimitive.Portal>
              <PopoverPrimitive.Content
                className="plugin-card-menu-content"
                align="end"
                sideOffset={8}
                collisionPadding={12}
                aria-label={`${plugin.name}操作`}
              >
                <PopoverPrimitive.Close asChild>
                  <button
                    className="plugin-card-menu-item"
                    type="button"
                    onClick={() => onAbout(plugin)}
                  >
                    <Info size={16} />
                    <span>关于</span>
                  </button>
                </PopoverPrimitive.Close>
                {plugin.readmeUrl ? (
                  <PopoverPrimitive.Close asChild>
                    <a
                      className="plugin-card-menu-item"
                      href={plugin.readmeUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      <FileText size={16} />
                      <span>使用说明</span>
                    </a>
                  </PopoverPrimitive.Close>
                ) : null}
                <PopoverPrimitive.Close asChild>
                  <a
                    className="plugin-card-menu-item"
                    href={plugin.repositoryUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    <ExternalLink size={16} />
                    <span>项目主页</span>
                  </a>
                </PopoverPrimitive.Close>
              </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
          </PopoverPrimitive.Root>
        </div>
      </footer>
    </article>
  );
}

function discoverCardView(plugin: PluginDiscoverView): PluginCardView {
  const installed =
    plugin.installState === "installed" || plugin.installState === "update";
  return {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description,
    version: plugin.version,
    author: plugin.author,
    iconUrl: plugin.iconUrl,
    origin: "repository",
    originLabel: "第三方",
    labels: [],
    categories: [],
    enabled: installed ? true : null,
    statusLabel: plugin.installLabel,
    actions: {
      data: false,
      settings: false,
      about: true,
      toggle: false,
      uninstall: false
    },
    sourceLabel: plugin.repositoryLabel,
    sourceUrl: plugin.repositoryUrl,
    readme: plugin.readmeUrl
      ? {
          kind: "url",
          url: plugin.readmeUrl,
          label: "打开仓库 README"
        }
      : { kind: "none", url: null, label: "未提供使用说明" },
    runtime: null,
    installedAt: null
  };
}

async function requestOk<T = unknown>(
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "请求失败。";
}
