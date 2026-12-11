import { clearSessionCookie } from "@/lib/auth.server";
import { withApi } from "@/lib/api.server";
import { createLogger } from "@/lib/logger.server";

export async function POST() {
  return withApi(async () => {
    await clearSessionCookie();
    await createLogger("auth").info("管理员退出登录。");
    return { authenticated: false };
  });
}
