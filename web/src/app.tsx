import { createContext, useContext, useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import {
  getSession,
  logout,
  setCSRF,
  type Session
} from "./api";
import { AppShell } from "./components/app-shell";
import AccountsPage from "./pages/accounts";
import CalendarPage from "./pages/calendar";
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
    return <div className="grid min-h-screen place-items-center bg-canvas text-[13px] text-ink-muted">加载中…</div>;
  }

  return (
    <AuthContext.Provider value={{ session, setSession, signOut }}>
      <Routes>
        <Route path="/login" element={session.authenticated ? <Navigate to="/discover" replace /> : <LoginPage />} />
        <Route
          path="/*"
          element={
            session.authenticated ? (
              <AppShell session={session} onSignedOut={() => setSession({ authenticated: false })}>
                <Routes>
                  <Route path="/" element={<Navigate to="/discover" replace />} />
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
              </AppShell>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
      </Routes>
    </AuthContext.Provider>
  );
}

