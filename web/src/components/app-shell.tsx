import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Boxes,
  Blocks,
  CalendarDays,
  Clapperboard,
  Compass,
  Database,
  FolderCog,
  LayoutGrid,
  ListChecks,
  LogOut,
  Menu,
  Moon,
  Palette,
  ScrollText,
  Search,
  Settings,
  Sun,
  UserRound,
  X
} from "lucide-react";
import { logout, setCSRF, unreadCount, type Session } from "@/api";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { ThemePanel } from "@/components/theme-panel";
import { useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";

const primaryGroups = [
  {
    title: "发现",
    items: [
      { to: "/discover", label: "推荐", icon: Compass },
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
  { to: "/inspections", label: "巡检", icon: Boxes },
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
  const { theme, setTheme } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [unread, setUnread] = useState(0);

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

  useEffect(() => {
    unreadCount()
      .then((result) => setUnread(result.count ?? 0))
      .catch(() => setUnread(0));
  }, [location.pathname]);

  const active = (href: string) => location.pathname === href || location.pathname.startsWith(`${href}/`);
  const displayName = session.username?.trim() || "管理员";
  const avatarLabel = Array.from(displayName)[0]?.toUpperCase() ?? "管";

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
                      "flex items-center gap-2.5 rounded-control border-l-2 px-2.5 py-2 text-[13px] transition-colors",
                      isActive
                        ? "border-accent bg-surface-hover text-ink"
                        : "border-transparent text-ink-secondary hover:bg-surface-hover hover:text-ink"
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
                    "flex items-center gap-2.5 rounded-control border-l-2 px-2.5 py-2 text-[13px] transition-colors",
                    isActive
                      ? "border-accent bg-surface-hover text-ink"
                      : "border-transparent text-ink-secondary hover:bg-surface-hover hover:text-ink"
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
              className="flex h-9 w-full max-w-[440px] items-center gap-2 rounded-control border border-line bg-surface-inset px-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20"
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
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="切换明暗主题"
              title={theme === "dark" ? "切换到明亮主题" : "切换到黑暗主题"}
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              {theme === "dark" ? <Sun /> : <Moon />}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="外观主题"
              title="外观主题"
              onClick={() => setThemeOpen(true)}
            >
              <Palette />
            </Button>
            <Link
              to="/notifications"
              className="relative grid size-8 place-items-center rounded-control text-ink-secondary hover:bg-surface-hover hover:text-ink"
              aria-label="通知"
              title="通知"
            >
              <Bell className="size-4" />
              {unread > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-4 text-white">
                  {unread > 99 ? "99+" : unread}
                </span>
              ) : null}
            </Link>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-1 rounded-full bg-surface-raised text-xs font-semibold"
                  aria-label="打开账户菜单"
                  title={displayName}
                >
                  {avatarLabel}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>
                  <span className="block text-[13px] font-medium text-ink">{displayName}</span>
                  <span className="block font-normal text-ink-muted">管理员</span>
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
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-danger focus:bg-danger/10 focus:text-danger"
                  disabled={signingOut}
                  onSelect={() => void signOut()}
                >
                  <LogOut />
                  {signingOut ? "正在退出" : "退出登录"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
          {children}
        </main>
      </div>
      <ThemePanel open={themeOpen} onOpenChange={setThemeOpen} />
    </div>
  );
}
