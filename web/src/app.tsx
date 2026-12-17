import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import {
  getSession,
  logout,
  setCSRF,
  type Session
} from "./api";
import AccountsPage from "./pages/accounts";
import CalendarPage from "./pages/calendar";
import DashboardPage from "./pages/dashboard";
import DiscoverPage from "./pages/discover";
import InspectionsPage from "./pages/inspections";
import LibraryPage from "./pages/library";
import LoginPage from "./pages/login";
import LogsPage from "./pages/logs";
import MediaOrganizePage from "./pages/media-organize";
import MediaPage from "./pages/media";
import NotificationsPage from "./pages/notifications";
import PluginDetailPage from "./pages/plugin-detail";
import PluginsPage from "./pages/plugins";
import PluginViewPage from "./pages/plugin-view";
import ProfilePage from "./pages/profile";
import SearchPage from "./pages/search";
import SettingsPage from "./pages/settings";
import SubscriptionPage from "./pages/subscription";
import SubscriptionsPage from "./pages/subscriptions";
import TaskDetailPage from "./pages/task-detail";
import TasksPage from "./pages/tasks";

interface AuthState {
  session: Session;
  setSession: (session: Session) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return value;
}

export default function App() {
  const [session, setSession] = useState<Session>({ authenticated: false });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getSession()
      .then((value) => {
        setSession(value);
        if (value.csrf) {
          setCSRF(value.csrf);
        }
      })
      .catch(() => setSession({ authenticated: false }))
      .finally(() => setLoading(false));
  }, []);

  const signOut = async () => {
    await logout();
    setSession({ authenticated: false });
  };

  if (loading) {
    return <div className="center-screen">加载中…</div>;
  }

  return (
    <AuthContext.Provider value={{ session, setSession, signOut }}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/*"
          element={
            session.authenticated ? (
              <Shell>
                <Routes>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/discover" element={<DiscoverPage />} />
                  <Route path="/search" element={<SearchPage />} />
                  <Route path="/subscriptions" element={<SubscriptionsPage />} />
                  <Route path="/subscription" element={<SubscriptionPage />} />
                  <Route path="/media" element={<MediaPage />} />
                  <Route path="/library" element={<LibraryPage />} />
                  <Route path="/media-organize" element={<MediaOrganizePage />} />
                  <Route path="/inspections" element={<InspectionsPage />} />
                  <Route path="/tasks" element={<TasksPage />} />
                  <Route path="/tasks/:kind/:id" element={<TaskDetailPage />} />
                  <Route path="/notifications" element={<NotificationsPage />} />
                  <Route path="/accounts" element={<AccountsPage />} />
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route path="/logs" element={<LogsPage />} />
                  <Route path="/profile" element={<ProfilePage />} />
                  <Route path="/plugins" element={<PluginsPage />} />
                  <Route path="/plugins/:id" element={<PluginDetailPage />} />
                  <Route path="/plugins/:id/view" element={<PluginViewPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Shell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
      </Routes>
    </AuthContext.Provider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const groups: Array<{ title: string; items: Array<{ to: string; label: string; end?: boolean }> }> = [
    {
      title: "发现",
      items: [
        { to: "/", label: "概览", end: true },
        { to: "/discover", label: "推荐" },
        { to: "/search", label: "搜索" }
      ]
    },
    {
      title: "订阅",
      items: [
        { to: "/subscriptions", label: "订阅" },
        { to: "/calendar", label: "日历" }
      ]
    },
    {
      title: "存储",
      items: [
        { to: "/library", label: "媒体库" },
        { to: "/media-organize", label: "媒体整理" },
        { to: "/accounts", label: "网盘" }
      ]
    },
    {
      title: "任务",
      items: [
        { to: "/inspections", label: "巡检" },
        { to: "/tasks", label: "任务" }
      ]
    },
    {
      title: "系统",
      items: [
        { to: "/notifications", label: "通知" },
        { to: "/logs", label: "日志" },
        { to: "/plugins", label: "插件" },
        { to: "/settings", label: "设置" },
        { to: "/profile", label: "个人资料" }
      ]
    }
  ];
  return (
    <div className="layout">
      <aside className="sidebar">
        <Link to="/" className="brand">
          <span className="brand-mark">D</span>
          <span>盘影</span>
        </Link>
        <nav>
          {groups.map((group) => (
            <div className="nav-group" key={group.title}>
              <span className="nav-group-title">{group.title}</span>
              {group.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end}>
                  {item.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span>{session.username}</span>
          <button
            className="link-button"
            onClick={async () => {
              await signOut();
              navigate("/login");
            }}
          >
            退出
          </button>
        </div>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}

