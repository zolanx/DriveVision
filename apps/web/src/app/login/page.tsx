import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth.server";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { LoginForm } from "./login-form";

export const metadata = { title: "登录" };

export default async function LoginPage() {
  const session = await getSession();
  if (session) {
    redirect("/discover");
  }
  return (
    <main className="login-page">
      <div className="login-theme">
        <ThemeToggle />
      </div>
      <div className="login-card">
        <div className="login-brand">
          <div className="brand-mark">
            <BrandMark />
          </div>
          <div>
            <div className="brand-name">盘影</div>
            <div className="brand-sub">DriveVision</div>
          </div>
        </div>
        <LoginForm />
      </div>
    </main>
  );
}
