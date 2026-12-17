import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getHealth, type Health } from "../api";
import { useAuth } from "../app";
import { ErrorBox } from "../ui";

export default function ProfilePage() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    getHealth().then(setHealth).catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"));
  }, []);

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>个人资料</h1>
          <p className="muted">当前登录账号。</p>
        </div>
      </header>
      <ErrorBox message={error} />
      <div className="card">
        <dl className="kv">
          <dt>用户名</dt>
          <dd>{session.username ?? "管理员"}</dd>
          <dt>角色</dt>
          <dd>管理员</dd>
          <dt>服务版本</dt>
          <dd>{health?.version ?? "-"}</dd>
          <dt>数据库</dt>
          <dd>{health?.dialect ?? "-"}</dd>
        </dl>
        <div className="actions">
          <button
            className="danger"
            onClick={async () => {
              await signOut();
              navigate("/login");
            }}
          >
            退出登录
          </button>
        </div>
      </div>
    </section>
  );
}
