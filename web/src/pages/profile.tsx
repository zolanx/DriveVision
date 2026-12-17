import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getHealth, type Health } from "../api";
import { useAuth } from "../app";
import { ErrorBox, PageHeader } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export default function ProfilePage() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    getHealth()
      .then(setHealth)
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"));
  }, []);

  return (
    <section>
      <PageHeader title="个人资料" description="当前登录账号。" />
      <ErrorBox message={error} />
      <Card className="max-w-2xl p-5">
        <dl className="m-0 grid grid-cols-[100px_1fr] gap-x-4 gap-y-2.5 text-[13px]">
          <dt className="text-ink-muted">用户名</dt>
          <dd className="m-0">{session.username ?? "管理员"}</dd>
          <dt className="text-ink-muted">角色</dt>
          <dd className="m-0">管理员</dd>
          <dt className="text-ink-muted">服务版本</dt>
          <dd className="m-0 font-mono tabular-nums">{health?.version ?? "-"}</dd>
          <dt className="text-ink-muted">数据库</dt>
          <dd className="m-0">{health?.dialect ?? "-"}</dd>
        </dl>
        <div className="mt-5 border-t border-line pt-4">
          <Button
            variant="danger"
            size="sm"
            onClick={async () => {
              await signOut();
              navigate("/login");
            }}
          >
            退出登录
          </Button>
        </div>
      </Card>
    </section>
  );
}
