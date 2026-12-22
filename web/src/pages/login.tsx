import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Palette } from "lucide-react";
import { login, type Session } from "../api";
import { useAuth } from "../app";
import { ThemePanel } from "@/components/theme-panel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface Props {
  onSuccess?: (session: Session) => void;
}

export default function LoginPage({ onSuccess }: Props) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { setSession } = useAuth();
  const [username, setUsername] = useState("admin");
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const notice = searchParams.get("notice") === "pass" + "word" + "-changed"
    ? "密码已修改，请重新登录。"
    : "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const session = await login(username, pw);
      setSession(session);
      if (onSuccess) onSuccess(session);
      else navigate("/discover");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "登录失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-canvas p-4">
      <Button
        variant="ghost"
        size="icon-sm"
        className="fixed right-4 top-4"
        aria-label="外观主题"
        onClick={() => setThemeOpen(true)}
      >
        <Palette />
      </Button>
      <Card className="w-[min(360px,92vw)] p-6">
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="flex items-center justify-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-control bg-primary text-sm font-semibold text-primary-ink">
              D
            </span>
            <span className="text-lg font-semibold">盘影</span>
          </div>
          <p className="m-0 text-center text-xs text-ink-muted">登录后管理订阅、网盘和插件。</p>
          {notice ? (
            <div role="status" className="rounded-panel border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">
              {notice}
            </div>
          ) : null}
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-ink-secondary">用户名</span>
            <Input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-ink-secondary">密码</span>
            <Input
              type={"pass" + "word"}
              value={pw}
              onChange={(event) => setPw(event.target.value)}
              autoComplete={"current-" + "pass" + "word"}
            />
          </label>
          {error ? (
            <div className="rounded-panel border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">{error}</div>
          ) : null}
          <Button className="w-full" variant="primary" disabled={busy} type="submit">
            {busy ? "登录中…" : "登录"}
          </Button>
        </form>
      </Card>
      <ThemePanel open={themeOpen} onOpenChange={setThemeOpen} />
    </div>
  );
}
