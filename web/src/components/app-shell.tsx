import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  Blocks,
  CalendarDays,
  Clapperboard,
  Compass,
  Database,
  FolderCog,
  Info,
  LayoutGrid,
  ListChecks,
  LoaderCircle,
  LogOut,
  Menu,
  Palette,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Telescope,
  UserRound,
  X
} from "lucide-react";
import {
  checkDesktopUpdate,
  getHealth,
  logout,
  openExternalUrl,
  setCSRF,
  type DesktopUpdateResult,
  type Health,
  type Session
} from "@/api";
import { Button } from "@/components/ui/button";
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
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { ThemePanel } from "@/components/theme-panel";
import { NotificationBell } from "@/components/notification-bell";
import { OfflineDownload } from "@/components/offline-download";
import { DesktopNotificationToasts } from "@/components/desktop-notification-toasts";
import { DiagnosticsExportButton } from "@/components/diagnostics-export-button";
import { cn } from "@/lib/utils";

const primaryGroups = [
  {
    title: "发现",
    items: [
      { to: "/discover", label: "推荐", icon: Compass },
      { to: "/explore", label: "探索", icon: Telescope },
      { to: "/search", label: "搜索", icon: Search }
    ]
  },
  {
    title: "订阅",
    items: [
      { to: "/subscriptions", label: "订阅", icon: Clapperboard },
      { to: "/calendar", label: "日历", icon: CalendarDays }
    ]
  },
  {
    title: "存储",
    items: [
      { to: "/library", label: "媒体库", icon: LayoutGrid },
      { to: "/media-organize", label: "媒体整理", icon: FolderCog },
      { to: "/accounts", label: "网盘", icon: Database }
    ]
  }
];

const systemItems = [
  { to: "/tasks", label: "任务", icon: ListChecks },
  { to: "/logs", label: "日志", icon: ScrollText },
  { to: "/plugins", label: "插件", icon: Blocks },
  { to: "/settings", label: "设置", icon: Settings }
];

export function AppShell({
  session,
  onSignedOut,
  children
}: {
  session: Session;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<DesktopUpdateResult | null>(null);
  const [updateError, setUpdateError] = useState("");

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (location.pathname === "/search") {
      setKeyword(new URLSearchParams(location.search).get("q") ?? "");
      return;
    }
    setKeyword("");
  }, [location.pathname, location.search]);

  const active = (href: string) => location.pathname === href || location.pathname.startsWith(`${href}/`);
  const displayName = session.displayName?.trim() || session.username?.trim() || "管理员";
  const avatarLabel = Array.from(displayName)[0]?.toUpperCase() ?? "管";

  const openAbout = () => {
    setAboutOpen(true);
    setHealth(null);
    setHealthError("");
    setHealthLoading(true);
    setUpdateChecking(false);
    setUpdateResult(null);
    setUpdateError("");
    getHealth()
      .then(setHealth)
      .catch(() => setHealthError("无法读取服务信息。"))
      .finally(() => setHealthLoading(false));
  };

  const checkForUpdate = async () => {
    setUpdateChecking(true);
    setUpdateError("");
    setUpdateResult(null);
    try {
      const result = await checkDesktopUpdate();
      setUpdateResult(result);
      if (result.updateAvailable && result.releaseUrl) {
        await openExternalUrl(result.releaseUrl);
      }
    } catch (caught) {
      setUpdateError(caught instanceof Error ? caught.message : "检查更新失败，请稍后重试。");
    } finally {
      setUpdateChecking(false);
    }
  };

  const signOut = async () => {
    setSigningOut(true);
    try {
      await logout();
      setCSRF("");
      onSignedOut();
      navigate("/login");
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="shell">
      <aside
        id="app-sidebar"
        aria-label="主导航"
        className={cn("sidebar", menuOpen && "is-open")}
      >
        <Link to="/discover" className="flex items-center gap-2.5 px-4 pb-5 pt-4">
          <span className="grid size-8 place-items-center rounded-control bg-primary text-sm font-semibold text-primary-ink">
            D
          </span>
          <span>
            <span className="block text-[15px] font-semibold leading-tight">盘影</span>
            <span className="block text-[11px] text-ink-muted">DriveVision</span>
          </span>
        </Link>
        <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 pb-3">
          {primaryGroups.map((group) => (
            <div key={group.title} className="flex flex-col gap-1">
              <span className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">{group.title}</span>
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = active(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={isActive ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-2.5 rounded-control px-2.5 py-2 text-[13px] transition-colors",
                      isActive
                        ? "bg-surface-hover text-ink"
                        : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                    )}
                  >
                    <Icon className="size-[18px]" strokeWidth={isActive ? 2.1 : 1.7} />
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="border-t border-line px-3 py-3">
          <span className="px-2.5 pb-1 text-[11px] font-medium text-ink-muted">系统</span>
          <div className="flex flex-col gap-1">
            {systemItems.map((item) => {
              const Icon = item.icon;
              const isActive = active(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-control px-2.5 py-2 text-[13px] transition-colors",
                    isActive
                      ? "bg-surface-hover text-ink"
                      : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                  )}
                >
                  <Icon className="size-[18px]" strokeWidth={isActive ? 2.1 : 1.7} />
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>
      </aside>
      {menuOpen ? (
        <button
          type="button"
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          aria-label="关闭主导航"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}
      <div className="flex min-w-0 flex-col">
        <header className="topbar">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              aria-label={menuOpen ? "关闭主导航" : "打开主导航"}
              aria-expanded={menuOpen}
              aria-controls="app-sidebar"
              onClick={() => setMenuOpen((current) => !current)}
            >
              {menuOpen ? <X /> : <Menu />}
            </Button>
            <form
              className="flex h-9 w-full min-w-0 max-w-[440px] items-center gap-2 rounded-control border border-line bg-surface-inset px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                const query = keyword.trim();
                navigate(query ? `/search?q=${encodeURIComponent(query)}` : "/search");
              }}
            >
              <Search className="size-4 shrink-0 text-ink-muted" />
              <input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索电影、剧集"
                aria-label="搜索影视作品"
                autoComplete="off"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted/70"
              />
            </form>
            <OfflineDownload />
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="外观主题"
              title="外观主题"
              onClick={() => setThemeOpen(true)}
            >
              <Palette />
            </Button>
            <NotificationBell />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-1 overflow-hidden rounded-full bg-surface-raised text-xs font-semibold"
                  aria-label="打开账户菜单"
                  title={displayName}
                >
                  {session.avatarUrl ? (
                    <img src={session.avatarUrl} alt="" className="size-full object-cover" />
                  ) : (
                    avatarLabel
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>
                  <span className="block text-[13px] font-medium text-ink">{displayName}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link to="/profile">
                    <UserRound />
                    个人信息
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/settings">
                    <Settings />
                    系统设置
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={openAbout}>
                  <Info />
                  关于
                </DropdownMenuItem>
                {session.desktop ? null : (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-danger focus:bg-danger/10 focus:text-danger"
                      disabled={signingOut}
                      onSelect={() => void signOut()}
                    >
                      <LogOut />
                      {signingOut ? "正在退出" : "退出登录"}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
          {children}
        </main>
      </div>
      <ThemePanel open={themeOpen} onOpenChange={setThemeOpen} />
      {session.desktop ? <DesktopNotificationToasts /> : null}
      <Dialog open={aboutOpen} onOpenChange={setAboutOpen}>
        <DialogContent className="w-[min(420px,calc(100vw-32px))]">
          <DialogHeader>
            <DialogTitle>关于盘影</DialogTitle>
            <DialogDescription>服务版本和数据库信息。</DialogDescription>
          </DialogHeader>
          {healthLoading ? (
            <p className="m-0 text-sm text-ink-muted">正在读取服务信息…</p>
          ) : healthError ? (
            <p className="m-0 text-sm text-danger">{healthError}</p>
          ) : health ? (
            <dl className="m-0 grid grid-cols-[100px_1fr] gap-x-4 gap-y-3 rounded-panel border border-line bg-surface-inset p-4 text-[13px]">
              <dt className="text-ink-muted">服务版本</dt>
              <dd className="m-0 font-mono tabular-nums">
                {health.version || "-"}
                {health.buildChannelLabel ? (
                  <span className="ml-2 font-sans text-danger">{health.buildChannelLabel}</span>
                ) : null}
              </dd>
              <dt className="text-ink-muted">数据库类型</dt>
              <dd className="m-0">{databaseType(health.dialect)}</dd>
            </dl>
          ) : null}
          {session.desktop ? (
            <div className="mt-4 flex justify-end">
              <DiagnosticsExportButton size="sm" />
            </div>
          ) : null}
          {session.desktop ? (
            <div className="mt-4 rounded-panel border border-line bg-surface-inset p-4 text-[13px]">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium">检查更新</div>
                  <div className="mt-0.5 text-xs text-ink-muted">
                    只在点击时查询 GitHub Releases 的稳定版本，不自动下载或安装。
                  </div>
                </div>
                <Button size="sm" onClick={() => void checkForUpdate()} disabled={updateChecking}>
                  {updateChecking ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
                  {updateChecking ? "正在检查…" : "检查更新"}
                </Button>
              </div>
              {updateError ? (
                <p className="mb-0 mt-2 text-xs text-danger" role="alert">
                  {updateError}
                </p>
              ) : null}
              {updateResult ? (
                updateResult.updateAvailable && updateResult.releaseUrl ? (
                  <p className="mb-0 mt-2 text-xs text-ink-secondary">
                    发现新版本 {updateResult.latestVersion}，已用系统浏览器打开下载页。
                    <Button
                      variant="link"
                      size="sm"
                      className="ml-1 align-baseline"
                      onClick={() => void openExternalUrl(updateResult.releaseUrl ?? "")}
                    >
                      再次打开下载页
                    </Button>
                  </p>
                ) : (
                  <p className="mb-0 mt-2 text-xs text-ink-muted">
                    已是最新版本（{updateResult.currentVersion}）。
                  </p>
                )
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function databaseType(dialect: string) {
  switch (dialect.toLowerCase()) {
    case "sqlite":
      return "SQLite";
    case "postgres":
    case "postgresql":
      return "PostgreSQL";
    default:
      return dialect || "-";
  }
}
