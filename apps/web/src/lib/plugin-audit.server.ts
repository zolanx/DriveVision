import "server-only";
import { assertPluginId } from "@drivevision/core";
import { query } from "./db.server";
import { errorDetails } from "./logger.server";

export async function recordPluginAudit(input: {
  pluginId: string;
  action: string;
  actor?: string;
  detail?: Record<string, unknown>;
}): Promise<void> {
  try {
    const pluginId = assertPluginId(input.pluginId);
    await query(
      `insert into plugin_audit (plugin_id, action, actor, detail)
       values ($1, $2, $3, $4::jsonb)`,
      [
        pluginId,
        input.action.trim().slice(0, 120),
        input.actor?.trim().slice(0, 120) || "admin",
        JSON.stringify(input.detail ?? {})
      ]
    );
  } catch (error) {
    console.error("Plugin audit write failed", errorDetails(error));
  }
}
