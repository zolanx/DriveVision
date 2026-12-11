import { z } from "zod";
import { AppError } from "@drivevision/core";
import { createSessionToken, setSessionCookie, verifyAdminCredentials } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { createLogger, logFailure } from "@/lib/logger.server";

const schema = z.object({
  username: z.string().min(1).max(200),
  password: z.string().min(1).max(500)
});

export async function POST(request: Request) {
  const logger = createLogger("auth");
  let username = "";
  try {
    const credentials = await parseJson(request, (value) => schema.parse(value));
    username = credentials.username;
    if (!verifyAdminCredentials(credentials.username, credentials.password)) {
      throw new AppError("VALIDATION_ERROR", "用户名或密码错误。");
    }
    await setSessionCookie(createSessionToken(credentials.username));
    await logger.info("管理员登录成功。", { username });
    return ok({ authenticated: true });
  } catch (error) {
    await logFailure({
      scope: "auth",
      message: "管理员登录失败。",
      error,
      details: username ? { username } : undefined
    });
    return fail(error);
  }
}
