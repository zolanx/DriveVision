import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import {
  addPluginRepository,
  listPluginRepositories
} from "@/lib/plugin-repositories.server";

const addSchema = z.object({ url: z.string().trim().min(1).max(500) });

export async function GET() {
  await requireApiSession();
  try {
    const repositories = await listPluginRepositories({ refreshStale: true });
    return ok({
      repositories: repositories.map((repository) => ({
        id: repository.id,
        owner: repository.owner,
        repo: repository.repo,
        url: repository.url,
        label: `${repository.owner}/${repository.repo}`,
        pluginCount: Object.keys(repository.index?.plugins ?? {}).length,
        fetchedAt: repository.fetchedAt,
        error: repository.error
      }))
    });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) =>
      addSchema.parse(value)
    );
    const repository = await addPluginRepository(input.url);
    return ok({
      id: repository.id,
      label: `${repository.owner}/${repository.repo}`,
      url: repository.url
    });
  } catch (error) {
    return fail(error);
  }
}
