import { createContext, useContext, useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import {
  getSession,
  logout,
  openExternalUrl,
  setCSRF,
  type Session
} from "./api";
import { AppShell } from "./components/app-shell";
import { KeepAliveRoutes } from "./components/keep-alive-routes";
import LoginPage from "./pages/login";
import { clearExploreSession } from "./lib/explore-session";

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
  const desktop = Boolean(session.desktop);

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

  useEffect(() => {
    if (!desktop) return;
    const handleClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) return;
      try {
        if (new URL(href).origin === window.location.origin) return;
      } catch {
        return;
      }
      event.preventDefault();
      void openExternalUrl(href).catch(() => undefined);
    };
    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, [desktop]);

  useEffect(() => {
    if (!loading && !session.authenticated) clearExploreSession();
  }, [loading, session.authenticated]);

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
        <Route
          path="/login"
          element={
            session.authenticated ? (
              <Navigate to="/discover" replace />
            ) : desktop ? (
              <div className="grid min-h-screen place-items-center bg-canvas p-4 text-center text-[13px] text-ink-muted">
                桌面端会话已失效，请重新启动盘影。
              </div>
            ) : (
              <LoginPage />
            )
          }
        />
        <Route
          path="/*"
          element={
            session.authenticated ? (
              <AppShell session={session} onSignedOut={() => setSession({ authenticated: false })}>
                <KeepAliveRoutes />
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

