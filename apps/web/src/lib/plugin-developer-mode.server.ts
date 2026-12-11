import "server-only";
import { AppError } from "@drivevision/core";
import { query, queryOne } from "./db.server";

const DEVELOPER_MODE_KEY = "pluginDeveloperMode";

export async function isPluginDeveloperModeEnabled(): Promise<boolean> {
  const row = await queryOne<{ value_json: unknown }>(
    "select value_json from app_setting where key = $1",
    [DEVELOPER_MODE_KEY]
  );
  return row?.value_json === true;
}

export async function setPluginDeveloperMode(enabled: boolean): Promise<boolean> {
  await query(
    `insert into app_setting (key, value_json)
     values ($1, $2::jsonb)
     on conflict (key) do update
     set value_json = excluded.value_json,
         updated_at = now()`,
    [DEVELOPER_MODE_KEY, JSON.stringify(enabled)]
  );
  return enabled;
}

export async function assertPluginDeveloperMode(): Promise<void> {
  if (!(await isPluginDeveloperModeEnabled())) {
    throw new AppError(
      "PLUGIN_DEVELOPER_MODE_REQUIRED",
      "安装第三方插件前必须开启开发者模式。"
    );
  }
}
