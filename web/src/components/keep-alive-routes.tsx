import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode
} from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type Location
} from "react-router-dom";
import AccountsPage from "@/pages/accounts";
import CalendarPage from "@/pages/calendar";
import DiscoverPage from "@/pages/discover";
import ExplorePage from "@/pages/explore";
import LibraryPage from "@/pages/library";
import LogsPage from "@/pages/logs";
import MediaPage from "@/pages/media";
import MediaOrganizePage from "@/pages/media-organize";
import NotificationsPage from "@/pages/notifications";
import PluginsPage from "@/pages/plugins";
import ProfilePage from "@/pages/profile";
import SearchPage from "@/pages/search";
import SettingsPage from "@/pages/settings";
import SubscriptionsPage from "@/pages/subscriptions";
import SubscriptionPage from "@/pages/subscription";
import TaskDetailPage from "@/pages/task-detail";
import TasksPage from "@/pages/tasks";
import { PageLifecycleContext } from "@/lib/page-lifecycle";

interface KeepAliveRoute {
  path: string;
  element: ReactNode;
}

const keepAliveRoutes: KeepAliveRoute[] = [
  { path: "/discover", element: <DiscoverPage /> },
  { path: "/explore", element: <ExplorePage /> },
  { path: "/search", element: <SearchPage /> },
  { path: "/subscriptions", element: <SubscriptionsPage /> },
  { path: "/calendar", element: <CalendarPage /> },
  { path: "/library", element: <LibraryPage /> },
  { path: "/media-organize", element: <MediaOrganizePage /> },
  { path: "/accounts", element: <AccountsPage /> },
  { path: "/tasks", element: <TasksPage /> },
  { path: "/logs", element: <LogsPage /> },
  { path: "/plugins", element: <PluginsPage /> },
  { path: "/settings", element: <SettingsPage /> },
  { path: "/notifications", element: <NotificationsPage /> },
  { path: "/profile", element: <ProfilePage /> }
];

const keepAliveRouteByPath = new Map(
  keepAliveRoutes.map((route) => [route.path, route])
);

interface CachedEntry {
  location: Location;
  route: KeepAliveRoute;
}

function normalizePathname(pathname: string) {
  if (pathname === "/") return pathname;
  return pathname.replace(/\/+$/, "") || "/";
}

const CachedPage = memo(function CachedPage({
  entry,
  active
}: {
  entry: CachedEntry;
  active: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lifecycle = useMemo(
    () => ({ active, scrollRef }),
    [active]
  );
  return (
    <PageLifecycleContext.Provider value={lifecycle}>
      <div
        ref={scrollRef}
        hidden={!active}
        className="app-page-scroll"
        data-page={entry.route.path}
      >
        <div className="app-page-content">
          <Routes location={entry.location}>
            <Route path={entry.route.path} element={entry.route.element} />
          </Routes>
        </div>
      </div>
    </PageLifecycleContext.Provider>
  );
});

function TransientPage({ children }: { children: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lifecycle = useMemo(() => ({ active: true, scrollRef }), []);
  return (
    <PageLifecycleContext.Provider value={lifecycle}>
      <div ref={scrollRef} className="app-page-scroll">
        <div className="app-page-content">{children}</div>
      </div>
    </PageLifecycleContext.Provider>
  );
}

export function KeepAliveRoutes() {
  const location = useLocation();
  const navigate = useNavigate();
  const cache = useRef(new Map<string, CachedEntry>());
  const previousPathname = useRef(normalizePathname(location.pathname));
  const pathname = normalizePathname(location.pathname);
  const matched = keepAliveRouteByPath.get(pathname);
  let activeKey: string | null = null;
  let restoreLocation: Location | null = null;

  if (matched) {
    const existing = cache.current.get(matched.path);
    const returningFromOtherPage =
      previousPathname.current !== matched.path;
    if (
      existing &&
      returningFromOtherPage &&
      location.search === "" &&
      existing.location.search !== ""
    ) {
      restoreLocation = existing.location;
    } else if (
      !existing ||
      existing.location.key !== location.key ||
      existing.location.search !== location.search
    ) {
      cache.current.set(matched.path, { location, route: matched });
    }
    activeKey = matched.path;
  }

  useLayoutEffect(() => {
    previousPathname.current = pathname;
    if (restoreLocation) {
      navigate(
        {
          pathname: restoreLocation.pathname,
          search: restoreLocation.search,
          hash: restoreLocation.hash
        },
        { replace: true }
      );
    }
  }, [location.key, pathname, restoreLocation, navigate]);

  return (
    <>
      {[...cache.current.values()].map((entry) => (
        <CachedPage
          key={entry.route.path}
          entry={entry}
          active={entry.route.path === activeKey}
        />
      ))}
      {activeKey === null ? (
        <TransientPage key={location.key}>
          <Routes>
            <Route path="/" element={<Navigate to="/discover" replace />} />
            <Route path="/subscription" element={<SubscriptionPage />} />
            <Route path="/media" element={<MediaPage />} />
            <Route
              path="/inspections"
              element={<Navigate to="/tasks?kind=inspection" replace />}
            />
            <Route path="/tasks/:kind/:id" element={<TaskDetailPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </TransientPage>
      ) : null}
    </>
  );
}
