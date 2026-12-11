import { z } from "zod";
import { requireApiSession } from "@/lib/auth.server";
import { fail, ok, parseJson } from "@/lib/api.server";
import { query } from "@/lib/db.server";
import { triggerInspection } from "@/lib/inspection.server";
import { logFailure } from "@/lib/logger.server";
import { getSettings } from "@/lib/settings.server";
import { resolveMetadataIdentity } from "@/lib/metadata.server";

const schema = z.object({
  trigger: z.enum(["manual", "scheduled"]).default("manual"),
  target: z
    .object({
      metadataSource: z.string().trim().min(1).max(64),
      externalId: z.string().trim().min(1).max(200),
      mediaType: z.enum(["movie", "tv"])
    })
    .optional()
});

export async function GET() {
  await requireApiSession();
  try {
    const result = await query(
      `select r.id, r.trigger, r.scope, r.status, r.started_at, r.finished_at,
              r.error_code, r.created_at,
              count(t.id)::int as task_count,
              count(t.id) filter (where t.status = 'succeeded')::int as succeeded_count,
              count(t.id) filter (where t.status = 'failed')::int as failed_count,
              count(t.id) filter (where t.status = 'retry_wait')::int as retry_count
       from inspection_run r
       left join inspection_task t on t.run_id = r.id
       group by r.id
       order by r.created_at desc
       limit 20`
    );
    return ok(result.rows);
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  await requireApiSession();
  try {
    const input = await parseJson(request, (value) => schema.parse(value ?? {}));
    let target;
    if (input.target) {
      const identity = resolveMetadataIdentity(await getSettings(), {
        mediaType: input.target.mediaType,
        metadataSource: input.target.metadataSource,
        externalId: input.target.externalId
      });
      target = {
        metadataSource: identity.source,
        externalId: identity.externalId,
        mediaType: input.target.mediaType
      };
    }
    return ok(await triggerInspection(input.trigger, target));
  } catch (error) {
    await logFailure({
      scope: "inspection",
      message: "手动触发巡检失败。",
      error
    });
    return fail(error);
  }
}
