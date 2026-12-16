import "server-only";
import {
  AppError,
  cloudClientCredentialLabel,
  cloudClientLabel,
  decryptSecret,
  getCloudClientDefinition,
  isAppError,
  isCloudClientId,
  type CloudClientCredentialType,
  type CloudClientDefinition,
  type CloudClientId,
  type CloudClientLoginMethod,
  type CredentialType
} from "@drivevision/core";
import { getEncryptionKey } from "./env.server";
import { query, queryOne } from "./db.server";
import { emitNotification } from "./notifications.server";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import {
  createWebCloudDriveClient,
  pluginCloudLoginVerify
} from "./plugin-cloud-drive.server";

export type CloudAccountStatus = "connected" | "expired" | "disabled";
export type CloudAccountEffectiveStatus =
  | "connected"
  | "unavailable"
  | "expired";

export interface CloudAccountSummary {
  id: number;
  cloudClientId: CloudClientId;
  cloudClientName: string;
  cloudClientMark: string;
  cloudClientAccent: string;
  clientEnabled: boolean;
  clientAvailable: boolean;
  credentialType: CredentialType;
  displayName: string;
  maskedAccountId: string | null;
  status: CloudAccountStatus;
  effectiveStatus: CloudAccountEffectiveStatus;
  quotaTotal: number | null;
  quotaUsed: number | null;
  lastCheckedAt: string | null;
  createdAt: string;
  activeSubscriptionCount: number;
  fileCount: number;
}

export interface CloudClientSummary {
  id: CloudClientId;
  name: string;
  mark: string;
  accent: string;
  available: boolean;
  enabled: boolean;
  accountCount: number;
  connectedAccountCount: number;
  expiredAccountCount: number;
  loginMethods: CloudClientLoginMethod[];
  credentialTypes: CloudClientCredentialType[];
  shareHosts: string[];
  shareUrlPatterns: string[];
  qrClients: Array<{ id: string; label: string; help?: string }>;
  credentialHints: CloudClientDefinition["credentialHints"];
  capabilities: CloudClientDefinition["capabilities"];
}

interface CloudAccountRow {
  id: number;
  cloud_client_id: CloudClientId;
  client_enabled: boolean;
  credential_type: CredentialType;
  display_name: string;
  external_account_id: string | null;
  status: CloudAccountStatus;
  quota_total: number | null;
  quota_used: number | null;
  last_checked_at: Date | string | null;
  created_at: Date | string;
  active_subscription_count: number;
  file_count: number;
}

interface CloudAccountCredentialRow {
  id: number;
  cloud_client_id: CloudClientId;
  credential_type: CredentialType;
  credential_encrypted: string;
  status: CloudAccountStatus;
}

export async function listCloudClients(): Promise<CloudClientSummary[]> {
  const definitions = await loadCloudClientDefinitions();
  if (definitions.length === 0) {
    return [];
  }
  const [installations, counts] = await Promise.all([
    query<{ capability_id: string; enabled: boolean }>(
      `select capability.capability_id, installation.enabled
       from plugin_capability capability
       join plugin_installation installation
         on installation.plugin_id = capability.plugin_id
       where capability.type = 'cloud-client'
         and capability.status = 'active'
         and installation.status = 'installed'`
    ),
    query<{
      cloud_client_id: CloudClientId;
      account_count: number;
      connected_count: number;
      expired_count: number;
    }>(
      `select cloud_client_id,
              count(*)::int as account_count,
              count(*) filter (where status = 'connected')::int as connected_count,
              count(*) filter (where status = 'expired')::int as expired_count
       from cloud_account
       group by cloud_client_id`
    )
  ]);
  const enabledById = new Map(
    installations.rows.map((row) => [row.capability_id, row.enabled])
  );
  const countsById = new Map(
    counts.rows.map((row) => [row.cloud_client_id, row])
  );
  return definitions.map((definition) => {
    const row = countsById.get(definition.id);
    return {
      id: definition.id,
      name: definition.name,
      mark: definition.mark,
      accent: definition.accent,
      available: definition.available,
      enabled: enabledById.get(definition.id) ?? false,
      accountCount: row?.account_count ?? 0,
      connectedAccountCount: row?.connected_count ?? 0,
      expiredAccountCount: row?.expired_count ?? 0,
      loginMethods: [...definition.loginMethods],
      credentialTypes: [...definition.credentialTypes],
      shareHosts: [...definition.shareHosts],
      shareUrlPatterns: [...(definition.shareUrlPatterns ?? [])],
      qrClients: (definition.qrClients ?? []).map((client) => ({
        ...client
      })),
      credentialHints: definition.credentialHints,
      capabilities: definition.capabilities
    };
  });
}

export async function setCloudClientEnabled(
  cloudClientId: CloudClientId,
  enabled: boolean
): Promise<CloudClientSummary> {
  if (!isCloudClientId(cloudClientId)) {
    throw new AppError("VALIDATION_ERROR", "不支持的网盘客户端。");
  }
  const definitions = await loadCloudClientDefinitions();
  const definition = definitions.find((item) => item.id === cloudClientId);
  if (!definition) {
    throw new AppError("CLOUD_CLIENT_NOT_SUPPORTED", "网盘客户端不存在。");
  }
  if (enabled && !definition.available) {
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      `${definition.name}客户端尚未接入，暂时不能启用。`
    );
  }
  const capability = await queryOne<{ plugin_id: string }>(
    `select plugin_id
     from plugin_capability
     where capability_id = $1
       and type = 'cloud-client'
       and status = 'active'`,
    [cloudClientId]
  );
  const updated = capability
    ? await queryOne<{ plugin_id: string }>(
        `update plugin_installation
         set enabled = $2, updated_at = now()
         where plugin_id = $1 and status = 'installed'
         returning plugin_id`,
        [capability.plugin_id, enabled]
      )
    : null;
  if (!updated) {
    throw new AppError("VALIDATION_ERROR", "网盘客户端不存在。");
  }
  const clients = await listCloudClients();
  const client = clients.find((item) => item.id === cloudClientId);
  if (!client) {
    throw new AppError("INTERNAL_ERROR", "网盘客户端状态无法读取。");
  }
  return client;
}

export async function isCloudClientEnabled(
  cloudClientId: CloudClientId
): Promise<boolean> {
  const row = await queryOne<{ enabled: boolean }>(
    `select installation.enabled
     from plugin_capability capability
     join plugin_installation installation
       on installation.plugin_id = capability.plugin_id
     where capability.capability_id = $1
       and capability.type = 'cloud-client'
       and capability.status = 'active'
       and installation.status = 'installed'`,
    [cloudClientId]
  );
  return row?.enabled ?? false;
}

export async function assertCloudClientEnabled(
  cloudClientId: CloudClientId
): Promise<void> {
  if (!(await isCloudClientEnabled(cloudClientId))) {
    await loadCloudClientDefinitions();
    throw new AppError(
      "CLOUD_CLIENT_DISABLED",
      `${cloudClientLabel(cloudClientId)}客户端已禁用，请先在插件页启用。`
    );
  }
}

function definitionFor(cloudClientId: CloudClientId): CloudClientDefinition {
  return getCloudClientDefinition(cloudClientId);
}

export async function listCloudAccounts(): Promise<CloudAccountSummary[]> {
  await loadCloudClientDefinitions();
  const result = await query<CloudAccountRow>(
    `select ca.id, ca.cloud_client_id, ca.credential_type, ca.display_name,
            ca.external_account_id, ca.status,
            ca.quota_total, ca.quota_used, ca.last_checked_at, ca.created_at,
            coalesce(pi.enabled, false) as client_enabled,
            (select count(*)::int from subscription s
              where s.status = 'active'
                and (
                  s.target_cloud_account_id = ca.id
                  or exists (
                    select 1 from coverage_record c
                    where c.cloud_account_id = ca.id
                      and c.metadata_source = s.metadata_source
                      and c.external_id = s.external_id
                      and c.media_type = s.media_type
                      and (s.media_type = 'movie' or c.season_number = s.season_number)
                  )
                )) as active_subscription_count,
            (select count(*)::int from cloud_file cf
              where cf.cloud_account_id = ca.id and cf.state = 'present') as file_count
     from cloud_account ca
     left join plugin_capability cap
       on cap.capability_id = ca.cloud_client_id
      and cap.type = 'cloud-client'
     left join plugin_installation pi on pi.plugin_id = cap.plugin_id
     order by ca.created_at, ca.id`
  );
  return result.rows.map((row) => {
    const definition = definitionFor(row.cloud_client_id);
    return {
      id: row.id,
      cloudClientId: row.cloud_client_id,
      cloudClientName: definition.name,
      cloudClientMark: definition.mark,
      cloudClientAccent: definition.accent,
      clientEnabled: row.client_enabled,
      clientAvailable: definition.available,
      credentialType: row.credential_type,
      displayName: row.display_name,
      maskedAccountId: maskAccountId(row.external_account_id),
      status: row.status,
      effectiveStatus: effectiveStatus(row, definition.available),
      quotaTotal: row.quota_total,
      quotaUsed: row.quota_used,
      lastCheckedAt: row.last_checked_at
        ? new Date(row.last_checked_at).toISOString()
        : null,
      createdAt: new Date(row.created_at).toISOString(),
      activeSubscriptionCount: row.active_subscription_count,
      fileCount: row.file_count
    };
  });
}

export async function saveCloudAccount(input: {
  cloudClientId: CloudClientId;
  credential: string;
  credentialType?: CredentialType;
  displayName?: string | null;
  reconnectAccountId?: number;
}): Promise<CloudAccountSummary> {
  if (!isCloudClientId(input.cloudClientId)) {
    throw new AppError("VALIDATION_ERROR", "不支持的网盘客户端。");
  }
  const definitions = await loadCloudClientDefinitions();
  const definition = definitions.find(
    (item) => item.id === input.cloudClientId
  );
  if (!definition) {
    throw new AppError("CLOUD_CLIENT_NOT_SUPPORTED", "网盘客户端不存在。");
  }
  if (!definition.available) {
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      `${definition.name}客户端尚未接入，暂时不能绑定账号。`
    );
  }
  await assertCloudClientEnabled(input.cloudClientId);
  if (input.reconnectAccountId !== undefined) {
    await assertCloudAccountReconnectTarget({
      accountId: input.reconnectAccountId,
      cloudClientId: input.cloudClientId
    });
  }
  const credentialType =
    input.credentialType ?? definition.credentialTypes[0];
  if (
    !credentialType ||
    !definition.credentialTypes.includes(credentialType)
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      "该网盘客户端不支持这种登录方式。"
    );
  }
  const credential = normalizeSubmittedCredential(
    input.credential.trim(),
    credentialType
  );
  const minimumLength = credentialType === "cookie" ? 20 : 8;
  if (credential.length < minimumLength) {
    throw new AppError(
      "VALIDATION_ERROR",
      `${cloudClientCredentialLabel(
        credentialType,
        definition
      )}不完整，请重新粘贴。`
    );
  }
  let accountId: number;
  try {
    const result = await pluginCloudLoginVerify({
      capabilityId: input.cloudClientId,
      credential,
      credentialType,
      displayName:
        input.reconnectAccountId === undefined
          ? input.displayName?.trim() || null
          : null,
      reconnectAccountId: input.reconnectAccountId
    });
    accountId = result.accountId;
  } catch (error) {
    if (
      isAppError(error) &&
      (error.code === "CLOUD_CLIENT_AUTH_EXPIRED" ||
        error.code === "CLOUD_CLIENT_ACCOUNT_MISMATCH" ||
        error.code === "CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE")
    ) {
      throw error;
    }
    throw new AppError(
      "CLOUD_CLIENT_AUTH_EXPIRED",
      "登录信息已失效，请重新获取。",
      { cause: error }
    );
  }
  return requireCloudAccount(accountId, "网盘账号保存后无法读取。");
}

export async function assertCloudAccountReconnectTarget(input: {
  accountId: number;
  cloudClientId: CloudClientId;
}): Promise<{ id: number; displayName: string }> {
  const account = await queryOne<{
    id: number;
    cloud_client_id: CloudClientId;
    display_name: string;
    status: CloudAccountStatus;
  }>(
    `select id, cloud_client_id, display_name, status
     from cloud_account
     where id = $1`,
    [input.accountId]
  );
  if (!account) {
    throw new AppError("VALIDATION_ERROR", "网盘账号不存在。");
  }
  if (account.cloud_client_id !== input.cloudClientId) {
    throw new AppError(
      "VALIDATION_ERROR",
      "所选网盘账号与登录客户端不一致。"
    );
  }
  if (account.status !== "expired") {
    throw new AppError(
      "CLOUD_CLIENT_ACCOUNT_NOT_RECONNECTABLE",
      "该网盘账号当前无需重新登录。"
    );
  }
  return {
    id: account.id,
    displayName: account.display_name
  };
}

function normalizeSubmittedCredential(
  credential: string,
  credentialType: CredentialType
): string {
  if (credentialType !== "sson" || credential.startsWith("{")) {
    return credential;
  }
  const match = /(?:^|;\s*)SSON=([^;]+)/i.exec(credential);
  return match?.[1]?.trim() || credential.replace(/^["']|["']$/g, "");
}

export async function refreshCloudAccount(
  accountId: number
): Promise<CloudAccountSummary> {
  const row = await queryOne<CloudAccountCredentialRow>(
    `select id, cloud_client_id, credential_type, credential_encrypted, status
     from cloud_account where id = $1`,
    [accountId]
  );
  if (!row) {
    throw new AppError("VALIDATION_ERROR", "网盘账号不存在。");
  }
  await loadCloudClientDefinitions();
  const definition = definitionFor(row.cloud_client_id);
  if (!definition.available) {
    throw new AppError(
      "CLOUD_CLIENT_NOT_SUPPORTED",
      `${definition.name}客户端尚未接入。`
    );
  }
  await assertCloudClientEnabled(row.cloud_client_id);
  try {
    const client = createWebCloudDriveClient({
      capabilityId: row.cloud_client_id,
      accountId
    });
    await client.listFiles("0", 1);
    let quota = null;
    try {
      quota = await client.getQuota();
    } catch {
      quota = null;
    }
    await query(
      `update cloud_account set
         status = 'connected',
         quota_total = coalesce($2, quota_total),
         quota_used = coalesce($3, quota_used),
         last_checked_at = now()
       where id = $1`,
      [accountId, quota?.total ?? null, quota?.used ?? null]
    );
  } catch (error) {
    if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
      await markCloudAccountExpired(accountId);
    }
    throw error;
  }
  return requireCloudAccount(accountId, "网盘账号刷新后无法读取。");
}

export async function markCloudAccountExpired(accountId: number): Promise<void> {
  const account = await queryOne<{
    id: number;
    cloud_client_id: CloudClientId;
    display_name: string;
  }>(
    `update cloud_account
     set status = 'expired'
     where id = $1 and status = 'connected'
     returning id, cloud_client_id, display_name`,
    [accountId]
  );
  if (!account) {
    return;
  }
  await loadCloudClientDefinitions();
  await emitNotification({
    code: "account.auth_expired",
    title: "网盘账号登录失效",
    body: `${cloudClientLabel(
      account.cloud_client_id
    )}账号「${account.display_name}」登录已失效，相关巡检会跳过该账号。请重新登录。`,
    linkPath: "/accounts",
    metadata: {
      accountId: account.id,
      cloudClientId: account.cloud_client_id
    }
  });
}

export async function renameCloudAccount(
  accountId: number,
  displayName: string
): Promise<CloudAccountSummary> {
  const name = displayName.trim();
  if (!name) {
    throw new AppError("VALIDATION_ERROR", "账号名称不能为空。");
  }
  if (name.length > 100) {
    throw new AppError("VALIDATION_ERROR", "账号名称不能超过 100 个字符。");
  }
  const account = await queryOne<{ cloud_client_id: CloudClientId }>(
    `select cloud_client_id from cloud_account where id = $1`,
    [accountId]
  );
  if (!account) {
    throw new AppError("VALIDATION_ERROR", "网盘账号不存在。");
  }
  await assertCloudClientEnabled(account.cloud_client_id);
  await query(
    `update cloud_account
     set display_name = $2, updated_at = now()
     where id = $1`,
    [accountId, name]
  );
  return requireCloudAccount(accountId, "网盘账号改名后无法读取。");
}

export async function removeCloudAccount(accountId: number): Promise<{
  action: "deleted" | "disabled";
}> {
  const account = await queryOne<{ cloud_client_id: CloudClientId }>(
    `select cloud_client_id from cloud_account where id = $1`,
    [accountId]
  );
  if (!account) {
    throw new AppError("VALIDATION_ERROR", "网盘账号不存在。");
  }
  await assertCloudClientEnabled(account.cloud_client_id);
  const references = await queryOne<{ subscriptions: number; files: number }>(
    `select
       (select count(*)::int from subscription s
         where s.status = 'active'
           and (
             s.target_cloud_account_id = $1
             or exists (
               select 1 from coverage_record c
               where c.cloud_account_id = $1
                 and c.metadata_source = s.metadata_source
                 and c.external_id = s.external_id
                 and c.media_type = s.media_type
                 and (s.media_type = 'movie' or c.season_number = s.season_number)
             )
           )) as subscriptions,
       (select count(*)::int from cloud_file
         where cloud_account_id = $1 and state = 'present') as files`,
    [accountId]
  );
  if (!references) {
    throw new AppError("VALIDATION_ERROR", "网盘账号不存在。");
  }
  if (references.subscriptions > 0) {
    throw new AppError(
      "ACCOUNT_IN_USE",
      "该账号仍被活跃订阅引用，请先修改订阅目标账号。",
      { details: { subscriptions: references.subscriptions } }
    );
  }
  if (references.files > 0) {
    await query(
      "update cloud_account set status = 'disabled', updated_at = now() where id = $1",
      [accountId]
    );
    return { action: "disabled" };
  }
  await query("delete from cloud_account where id = $1", [accountId]);
  return { action: "deleted" };
}

export async function getCloudAccountCredential(accountId: number): Promise<{
  cloudClientId: CloudClientId;
  credentialType: CredentialType;
  credential: string;
}> {
  const row = await queryOne<CloudAccountCredentialRow>(
    `select id, cloud_client_id, credential_type, credential_encrypted, status
     from cloud_account where id = $1`,
    [accountId]
  );
  if (!row) {
    throw new AppError("VALIDATION_ERROR", "网盘账号不存在。");
  }
  if (row.status !== "connected") {
    throw new AppError("CLOUD_CLIENT_AUTH_EXPIRED", "网盘账号需要重新登录。");
  }
  return {
    cloudClientId: row.cloud_client_id,
    credentialType: row.credential_type,
    credential: decryptSecret(row.credential_encrypted, getEncryptionKey())
  };
}

async function requireCloudAccount(
  accountId: number,
  message: string
): Promise<CloudAccountSummary> {
  const accounts = await listCloudAccounts();
  const account = accounts.find((item) => item.id === accountId);
  if (!account) {
    throw new AppError("INTERNAL_ERROR", message);
  }
  return account;
}

function effectiveStatus(
  row: CloudAccountRow,
  clientAvailable: boolean
): CloudAccountEffectiveStatus {
  if (row.status === "expired") {
    return "expired";
  }
  if (row.status === "connected" && row.client_enabled && clientAvailable) {
    return "connected";
  }
  return "unavailable";
}

export function maskAccountId(value: string | null | undefined): string | null {
  const accountId = value?.trim();
  if (!accountId || accountId.startsWith("credential:")) {
    return null;
  }
  const at = accountId.indexOf("@");
  if (at > 0) {
    const local = accountId.slice(0, at);
    const domain = accountId.slice(at);
    return `${maskVisiblePart(local)}${domain}`;
  }
  return maskVisiblePart(accountId);
}

function maskVisiblePart(value: string): string {
  if (value.length <= 2) {
    return "*".repeat(value.length);
  }
  if (value.length <= 4) {
    return `${value.slice(0, 1)}***`;
  }
  const visible = value.length >= 8 ? 3 : 2;
  return `${value.slice(0, visible)}****${value.slice(-visible)}`;
}
