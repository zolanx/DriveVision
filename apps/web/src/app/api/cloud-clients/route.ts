import { requireApiSession } from "@/lib/auth.server";
import { fail, ok } from "@/lib/api.server";
import { listCloudClients } from "@/lib/cloud-accounts.server";

export async function GET() {
  await requireApiSession();
  try {
    return ok(await listCloudClients());
  } catch (error) {
    return fail(error);
  }
}
