"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, LockKeyhole, UserRound } from "lucide-react";

export function LoginForm() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password })
      });
      const payload = (await response.json()) as {
        ok: boolean;
        error?: { message?: string };
      };
      if (!response.ok || !payload.ok) {
        setError(payload.error?.message ?? "登录失败。");
        return;
      }
      router.replace("/discover");
      router.refresh();
    } catch {
      setError("网络请求失败，请稍后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="form-grid" onSubmit={submit}>
      <div className="field">
        <label htmlFor="username">管理员用户名</label>
        <div className="search-bar login-input">
          <UserRound size={16} className="tertiary" />
          <input
            id="username"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="password">密码</label>
        <div className="search-bar login-input">
          <LockKeyhole size={16} className="tertiary" />
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </div>
      </div>
      {error ? <div className="error-box">{error}</div> : null}
      <button className="button" type="submit" disabled={pending}>
        {pending ? <span className="spinner" /> : <ArrowRight size={16} />}
        {pending ? "登录中" : "进入盘影"}
      </button>
    </form>
  );
}
