import { requireSession } from "@/lib/auth.server";

export const metadata = { title: "个人信息" };

export default async function ProfilePage() {
  const session = await requireSession();
  const username = session.sub.trim() || "管理员";
  const avatarLabel = Array.from(username)[0]?.toUpperCase() ?? "管";

  return (
    <>
      <section className="card profile-card" aria-labelledby="profile-name">
        <div className="profile-identity">
          <div className="profile-avatar" aria-hidden="true">
            {avatarLabel}
          </div>
          <div className="profile-identity-copy">
            <h2 id="profile-name">{username}</h2>
            <p>管理员账户</p>
          </div>
          <span className="badge badge-success">已登录</span>
        </div>
        <dl className="profile-list">
          <div>
            <dt>账户名称</dt>
            <dd>{username}</dd>
          </div>
          <div>
            <dt>账户角色</dt>
            <dd>管理员</dd>
          </div>
          <div>
            <dt>访问范围</dt>
            <dd>全部功能</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
