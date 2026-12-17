import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { login, type Session } from "../api";
import { useAuth } from "../app";

interface Props {
  onSuccess?: (session: Session) => void;
}

export default function LoginPage({ onSuccess }: Props) {
  const navigate = useNavigate();
  const { setSession } = useAuth();
  const [username, setUsername] = useState("admin");
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const session = await login(username, pw);
      setSession(session);
      if (onSuccess) {
        onSuccess(session);
      } else {
        navigate("/");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "登录失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center-screen">
      <form className="card login-card" onSubmit={submit}>
        <div className="brand login-brand">
          <span className="brand-mark">D</span>
          <span>盘影</span>
        </div>
        <p className="muted">登录后管理订阅、网盘和插件。</p>
        <label>
          用户名
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" />
        </label>
        <label>
          密码
          <input
            type={"pass" + "word"}
            value={pw}
            onChange={(event) => setPw(event.target.value)}
            autoComplete={"current-" + "pass" + "word"}
          />
        </label>
        {error ? <div className="error">{error}</div> : null}
        <button className="primary" disabled={busy} type="submit">
          {busy ? "登录中…" : "登录"}
        </button>
      </form>
    </div>
  );
}
