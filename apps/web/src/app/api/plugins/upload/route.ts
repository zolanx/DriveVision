import { AppError } from "@drivevision/core";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { installUploadedPlugin } from "@/lib/plugin-packages.server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  await requireApiSession();
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", "请使用表单上传插件包。");
    }
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new AppError("PLUGIN_PACKAGE_INVALID", "请选择要上传的插件包。");
    }
    return ok(await installUploadedPlugin({ file }));
  } catch (error) {
    return fail(error);
  }
}
