import {
  Blocks,
  CalendarDays,
  Clapperboard,
  Compass,
  Database,
  FolderCog,
  LayoutGrid,
  ListChecks,
  ScrollText,
  Search,
  Settings,
  type LucideIcon
} from "lucide-react";

export interface NavigationItem {
  href: string;
  label: string;
  group: string;
  icon: LucideIcon;
}

export const primaryNavigation: NavigationItem[] = [
  { href: "/discover", label: "推荐", group: "发现", icon: Compass },
  { href: "/search", label: "搜索", group: "发现", icon: Search },
  { href: "/subscriptions", label: "订阅", group: "订阅", icon: Clapperboard },
  { href: "/calendar", label: "日历", group: "订阅", icon: CalendarDays },
  { href: "/library", label: "媒体库", group: "存储", icon: LayoutGrid },
  { href: "/media-organize", label: "媒体整理", group: "存储", icon: FolderCog },
  { href: "/accounts", label: "网盘", group: "存储", icon: Database }
];

export const secondaryNavigation: NavigationItem[] = [
  { href: "/tasks", label: "任务", group: "系统", icon: ListChecks },
  { href: "/logs", label: "日志", group: "系统", icon: ScrollText },
  { href: "/plugins", label: "插件", group: "系统", icon: Blocks },
  { href: "/settings", label: "设置", group: "系统", icon: Settings }
];

export function isNavigationActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export interface NavigationTrail {
  group: string;
  label: string;
}

export function navigationTrail(pathname: string): NavigationTrail {
  if (pathname.startsWith("/media/")) {
    return { group: "发现", label: "作品详情" };
  }
  if (pathname.startsWith("/title/")) {
    return { group: "订阅", label: "订阅设置" };
  }
  if (pathname.startsWith("/library/")) {
    return { group: "存储", label: "媒体详情" };
  }
  if (pathname.startsWith("/tasks/")) {
    return { group: "系统", label: "任务详情" };
  }
  if (pathname.startsWith("/notifications")) {
    return { group: "系统", label: "通知" };
  }
  if (pathname.startsWith("/profile")) {
    return { group: "系统", label: "个人信息" };
  }
  const item = [...primaryNavigation, ...secondaryNavigation].find((entry) =>
    isNavigationActive(pathname, entry.href)
  );
  return { group: item?.group ?? "", label: item?.label ?? "盘影" };
}
