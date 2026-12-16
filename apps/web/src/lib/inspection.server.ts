import "server-only";
import {
  AppError,
  STAGING_TRANSFER_FOLDER,
  buildDrivevisionRootPath,
  buildMediaPath,
  buildNamingStem,
  buildMediaSearchQueries,
  buildStagingPath,
  candidateMatchesSeason,
  candidateTitleMatches,
  computeEpisodeCoverage,
  decryptSecret,
  detectSubtitleLanguage,
  encryptSecret,
  episodeNumbersFromVideoFiles,
  episodeRangeMatches,
  fileMatchesSeason,
  hashValue,
  isAired,
  isAppError,
  isMultiEpisodeRange,
  isMovieReleased,
  isSubtitleFile,
  isVideoFile,
  parseEpisodeFromFileName,
  parseSeasonScope,
  parseVideoNameMetadata,
  seasonScopeAllows,
  selectCandidatePool,
  matchSubtitlesForVideo,
  matchVideoFilesToEpisodes,
  orderAccountsByDriveOrder,
  orderSearchCloudClients,
  planAccountAssignments,
  cloudClientLabel,
  pickLargestVideo,
  replaceFileExtension,
  retryAsync,
  sanitizePathName,
  selectShareFilesForTransfer,
  subscriptionShouldComplete,
  uniqueFileName,
  type MediaType,
  type MediaFile,
  type AiredEpisode,
  type CloudDriveAdapter,
  type CoverageEntry,
  type DriveOrder,
  type MetadataEpisode,
  type MetadataMediaDetail,
  type NormalizedSearchCandidate,
  type CloudAccountSnapshot,
  type CloudClientId,
  type CloudFile,
  type TransferUnit
} from "@drivevision/core";
import { getPool, query, queryOne, withTransaction } from "./db.server";
import { createWebCloudDriveClient } from "./plugin-cloud-drive.server";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import {
  getEncryptionKey,
  getJyingClient,
  getPanSouClient
} from "./env.server";
import { runAgentCandidateLoop, type AgentCandidateView } from "./agent.server";
import {
  PRESEARCH_KEYWORD_LIMIT,
  SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT,
  createSupplementalSearchBudget,
  type SearchKeywordBudget
} from "./search-limits.server";
import {
  resolveMediaDirectoryPath,
  syncEpisodes,
  syncMediaDetail,
  type MediaItemRecord
} from "./media.server";
import { canonicalSubscriptionService } from "./canonical-subscription-service.server";
import {
  activeModelConfig,
  getSettings,
  type AppSettings
} from "./settings.server";
import { resolveMediaIdentity } from "./media-links.server";
import {
  getCachedMetadataDetail,
  getCachedMetadataSeason
} from "./metadata-cache.server";
import {
  parseSubscriptionDriveOrder,
  readGlobalDriveOrder
} from "./drive-order.server";
import {
  createLogger,
  createTaskLogger,
  errorDetails,
  type Logger
} from "./logger.server";
import {
  deleteStrmForCloudFiles,
  generateStrmForCloudFiles
} from "./strm.server";
import {
  isCloudClientEnabled,
  markCloudAccountExpired
} from "./cloud-accounts.server";
import { emitNotification } from "./notifications.server";

interface TaskRow {
  id: number;
  run_id: number;
  subscription_id: number;
  status:
    | "pending"
    | "running"
    | "retry_wait"
    | "succeeded"
    | "skipped"
    | "failed"
    | "cancelled";
  attempts: number;
}

export interface SubscriptionRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  season_number: number;
  title: string;
  year: number | null;
  status: "active" | "completed" | "cancelled";
  target_cloud_account_id: number | null;
  drive_order: unknown;
  original_title: string | null;
  metadata_status: string;
  release_date: string | null;
  media_item_id: number | null;
  custom_directory_path: string;
}

export interface AccountRow {
  id: number;
  cloudClientId: CloudClientId;
  client_enabled: boolean;
  credential_type: "cookie" | "token" | "sson";
  display_name: string;
  status: "connected" | "expired" | "disabled";
  quota_total: number | null;
  quota_used: number | null;
  credential_encrypted: string;
}

interface CandidateRow {
  id: number;
  cloudClientId: CloudClientId;
  title: string;
  size: number | null;
  episode_range: string | null;
  share_url_encrypted: string;
  password_encrypted: string | null;
}

interface CoverageRow {
  season_number: number;
  episode_number: number;
  state: "ingested" | "ahead";
}

interface EpisodeDbRow {
  season_number: number;
  episode_number: number;
  title: string;
  air_date: string | null;
  runtime: number | null;
}

interface RunSummary {
  runId: number;
  tasks: number;
  status: "queued" | "succeeded";
}

interface InspectionTarget {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
}

interface MediaIdentity {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
}

interface TransferResult {
  recordedAired: number;
  recorded: number;
  stagedFiles: number;
  targetFiles: number;
}

type InspectionStageStatus = "succeeded" | "skipped" | "failed";

interface InspectionStageResult<T> {
  status: InspectionStageStatus;
  value: T | null;
  error: AppError | null;
}

interface PreparedMetadata {
  detail: MetadataMediaDetail | null;
  seasonEpisodes: MetadataEpisode[];
  episodes: EpisodeDbRow[];
  numberOfSeasons: number;
  source: "provider" | "cache" | "stale-cache" | "database";
  warning: unknown | null;
}

interface CoveragePlan {
  action: "search" | "complete" | "waiting-release";
  missingEpisodes: AiredEpisode[];
  aheadEpisodes: AiredEpisode[];
  episodes: EpisodeDbRow[];
  seasonEpisodes: EpisodeDbRow[];
}

interface ResourcePlan {
  accounts: AccountRow[];
  driveOrder: DriveOrder;
  cloudClientIds: CloudClientId[];
  canFallbackToNextCloudClient: boolean;
  supplementalSearchBudget: SearchKeywordBudget;
}

interface CloudClientSearchPlan {
  taskId: number;
  subscription: SubscriptionRow;
  mediaDetail: MetadataMediaDetail | null;
  settings: AppSettings;
  cloudClientId: CloudClientId;
  driveOrder: DriveOrder;
  supplementalSearchBudget: SearchKeywordBudget;
  isMovie: boolean;
  numberOfSeasons: number;
  missingEpisodes: AiredEpisode[];
  aheadEpisodes: AiredEpisode[];
  accounts: AccountRow[];
  compatibleAccounts: AccountRow[];
  candidates: CandidateRow[];
  compatibleCloudClients: Set<CloudClientId>;
  failedAccountIds: Set<number>;
  lastAccountFailure: { error: AppError | null };
  logger: Logger;
  signal: AbortSignal;
}

interface CloudClientTransferOutcome {
  remainingEpisodes: AiredEpisode[];
  covered: boolean;
  recorded: number;
  recordedAired: number;
}

interface ModelRuntimeState {
  disabled: boolean;
}

interface SubscriptionTaskOutcome {
  status: "succeeded" | "failed";
  error: AppError | null;
}

const RUN_LOCK_KEY = 731_001;
const ACCOUNT_LOCK_BASE = 800_000;
const RUN_WORKER_LOCK_BASE = 900_000;
const MEDIA_REORGANIZE_LOCK_BASE = 950_000;

export type CancellableTaskKind =
  | "inspection"
  | "organize"
  | "reconcile"
  | "scan"
  | "cleanup"
  | "dedupe"
  | "rename"
  | "work";

interface TaskRuntimeState {
  driveVisionTaskControllers?: Map<string, AbortController>;
}

const taskRuntime = globalThis as typeof globalThis & TaskRuntimeState;
const taskControllers =
  taskRuntime.driveVisionTaskControllers ??
  (taskRuntime.driveVisionTaskControllers = new Map<string, AbortController>());

export function taskCancelledError(): AppError {
  return new AppError("TASK_CANCELLED", "任务已停止。", { retryable: false });
}

export function isTaskCancelledError(error: unknown): boolean {
  return isAppError(error) && error.code === "TASK_CANCELLED";
}

export function throwIfTaskCancelled(signal?: AbortSignal): void {
  if (!signal?.aborted) {
    return;
  }
  throw signal.reason instanceof AppError ? signal.reason : taskCancelledError();
}

function taskKey(kind: CancellableTaskKind, id: number): string {
  return `${kind}:${id}`;
}

export function registerTaskController(
  kind: CancellableTaskKind,
  id: number,
  controller: AbortController
): void {
  taskControllers.set(taskKey(kind, id), controller);
}

export function releaseTaskController(
  kind: CancellableTaskKind,
  id: number,
  controller: AbortController
): void {
  const key = taskKey(kind, id);
  if (taskControllers.get(key) === controller) {
    taskControllers.delete(key);
  }
}

async function assertInspectionRunActive(
  runId: number,
  signal: AbortSignal
): Promise<void> {
  throwIfTaskCancelled(signal);
  const run = await queryOne<{ status: string }>(
    "select status from inspection_run where id = $1",
    [runId]
  );
  if (!run || run.status === "cancelled") {
    throw taskCancelledError();
  }
}

async function assertOrganizeTaskActive(
  taskId: number,
  signal: AbortSignal
): Promise<void> {
  throwIfTaskCancelled(signal);
  const task = await queryOne<{ status: string }>(
    "select status from organize_task where id = $1",
    [taskId]
  );
  if (!task || task.status === "cancelled") {
    throw taskCancelledError();
  }
}

async function assertReconcileTaskActive(
  taskId: number,
  signal: AbortSignal
): Promise<void> {
  throwIfTaskCancelled(signal);
  const task = await queryOne<{ status: string }>(
    "select status from reconcile_task where id = $1",
    [taskId]
  );
  if (!task || task.status === "cancelled") {
    throw taskCancelledError();
  }
}

async function markInspectionRunCancelled(runId: number): Promise<void> {
  await query(
    `update inspection_run
     set status = 'cancelled', finished_at = coalesce(finished_at, now()),
         error_code = 'TASK_CANCELLED'
     where id = $1 and status in ('queued', 'running')`,
    [runId]
  );
  await query(
    `update inspection_task
     set status = 'cancelled', next_attempt_at = null,
         error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
     where run_id = $1 and status in ('pending', 'running', 'retry_wait')`,
    [runId]
  );
  await query(
    `update transfer_task
     set status = 'cancelled', error_code = 'TASK_CANCELLED',
         error_message = '任务已由用户停止。'
     where inspection_task_id in (
       select id from inspection_task where run_id = $1
     )
       and status in ('pending', 'transferring', 'verifying', 'retry_wait')`,
    [runId]
  );
}

export async function triggerInspection(
  trigger: "manual" | "scheduled",
  target?: InspectionTarget
): Promise<RunSummary> {
  await loadCloudClientDefinitions();
  let effectiveTarget = target;
  if (target) {
    const settings = await getSettings();
    const resolution = await resolveMediaIdentity(settings, {
      metadataSource: target.metadataSource,
      mediaType: target.mediaType,
      externalId: target.externalId
    });
    if (
      resolution.linkStatus === "linked" &&
      resolution.canonicalIdentity
    ) {
      effectiveTarget = {
        metadataSource: resolution.canonicalIdentity.metadataSource,
        externalId: resolution.canonicalIdentity.externalId,
        mediaType: resolution.canonicalIdentity.mediaType
      };
    }
  }
  const summary = await withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock($1)", [RUN_LOCK_KEY]);
    const existing = await client.query<{ id: number; status: string }>(
      `select id, status from inspection_run
       where status in ('queued', 'running')
       order by created_at desc limit 1`
    );
    if (existing.rowCount && existing.rows[0]) {
      throw new AppError("INSPECTION_IN_PROGRESS", "已有巡检正在运行。", {
        details: { runId: existing.rows[0].id, status: existing.rows[0].status }
      });
    }
    const run = await client.query<{ id: number }>(
      `insert into inspection_run (trigger, scope, status)
       values ($1, $2, 'queued') returning id`,
      [trigger, effectiveTarget ? "target" : "all"]
    );
    const runId = run.rows[0]?.id;
    if (!runId) {
      throw new AppError("INTERNAL_ERROR", "巡检运行创建失败。");
    }
    const tasks = effectiveTarget
      ? await client.query(
          `insert into inspection_task (run_id, subscription_id, status)
           select $1, id, 'pending' from subscription
           where status = 'active'
             and metadata_source = $2 and external_id = $3
             and media_type = $4`,
          [
            runId,
            effectiveTarget.metadataSource,
            effectiveTarget.externalId,
            effectiveTarget.mediaType
          ]
        )
      : await client.query(
          `insert into inspection_task (run_id, subscription_id, status)
           select $1, id, 'pending' from subscription where status = 'active'`,
          [runId]
        );
    if (!tasks.rowCount || tasks.rowCount === 0) {
      await client.query(
        `update inspection_run set status = 'succeeded', started_at = now(), finished_at = now()
         where id = $1`,
        [runId]
      );
      return { runId, tasks: 0, status: "succeeded" as const };
    }
    return { runId, tasks: tasks.rowCount, status: "queued" as const };
  });
  const logger = createTaskLogger("inspection", summary.runId);
  await logger.info(
    effectiveTarget
      ? summary.tasks > 0
        ? `单订阅巡检已创建，共 ${summary.tasks} 个订阅待处理。`
        : "单订阅巡检已创建；该作品没有活跃订阅。"
      : summary.tasks > 0
        ? `巡检已创建，共 ${summary.tasks} 个订阅待处理。`
        : "巡检已创建；当前没有活跃订阅。",
    { trigger, target: effectiveTarget ?? null, tasks: summary.tasks }
  );
  if (summary.status === "queued") {
    void runInspection(summary.runId).catch((error) => {
      console.error("Inspection worker failed", errorDetails(error));
    });
  }
  return summary;
}

export interface CancelTaskResult {
  kind: CancellableTaskKind;
  id: number;
  status: "cancelled";
}

export async function cancelTask(
  kind: CancellableTaskKind,
  id: number
): Promise<CancelTaskResult> {
  const outcome = await withTransaction(async (client) => {
    if (kind === "inspection") {
      const run = await client.query<{ id: number }>(
        `update inspection_run
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED'
         where id = $1 and status in ('queued', 'running')
         returning id`,
        [id]
      );
      if (!run.rowCount) {
        return null;
      }
      await client.query(
        `update inspection_task
         set status = 'cancelled', next_attempt_at = null,
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where run_id = $1 and status in ('pending', 'running', 'retry_wait')`,
        [id]
      );
      await client.query(
        `update transfer_task
         set status = 'cancelled', error_code = 'TASK_CANCELLED',
             error_message = '任务已由用户停止。'
         where inspection_task_id in (
           select id from inspection_task where run_id = $1
         )
           and status in ('pending', 'transferring', 'verifying', 'retry_wait')`,
        [id]
      );
      return { controllerKind: kind, controllerId: id };
    }

    if (kind === "reconcile") {
      const task = await client.query<{ id: number }>(
        `update reconcile_task
         set status = 'cancelled', finished_at = now(),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status = 'running'
         returning id`,
        [id]
      );
      return task.rowCount
        ? { controllerKind: kind, controllerId: id }
        : null;
    }

    if (kind === "organize") {
      const task = await client.query<{ id: number }>(
        `update organize_task
         set status = 'cancelled', finished_at = now(),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status = 'running'
         returning id`,
        [id]
      );
      return task.rowCount
        ? { controllerKind: kind, controllerId: id }
        : null;
    }

    const row = await client.query<{ id: number; parent_id: number | null }>(
      "select id, parent_id from media_task where id = $1 for update",
      [id]
    );
    const mediaTask = row.rows[0];
    if (!mediaTask) {
      return null;
    }
    const parentId = mediaTask.parent_id ?? (kind === "work" ? id : null);
    if (parentId !== null) {
      const parent = await client.query<{ id: number }>(
        `update media_task
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status in ('queued', 'running')
         returning id`,
        [parentId]
      );
      if (!parent.rowCount) {
        return null;
      }
      await client.query(
        `update media_task
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where parent_id = $1 and status in ('queued', 'running')`,
        [parentId]
      );
      return { controllerKind: "work" as const, controllerId: parentId };
    }

    const task = await client.query<{ id: number }>(
      `update media_task
       set status = 'cancelled', finished_at = coalesce(finished_at, now()),
           error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
       where id = $1 and status in ('queued', 'running')
       returning id`,
      [id]
    );
    return task.rowCount
      ? { controllerKind: kind, controllerId: id }
      : null;
  });

  if (!outcome) {
    throw new AppError("TASK_NOT_RUNNING", "任务已经结束，无法停止。");
  }

  const controller = taskControllers.get(
    taskKey(outcome.controllerKind, outcome.controllerId)
  );
  controller?.abort(taskCancelledError());

  const logger = createTaskLogger(kind, id);
  await logger.info(
    kind === "reconcile"
      ? "核对任务已停止。已完成的核对结果会保留。"
      : kind === "dedupe"
        ? "文件去重任务已停止。已经删除的网盘文件不会恢复。"
        : kind === "work"
          ? "作品整理已停止。当前步骤已停止，剩余步骤已取消；已完成步骤结果保留。"
          : kind === "scan" || kind === "cleanup" || kind === "rename"
            ? "媒体整理任务已停止。已完成的扫描、清理或改名结果会保留。"
      : "任务已停止。已完成的文件不会回滚，未完成的步骤会清理临时目录。"
  );
  if (kind === "inspection") {
    await emitNotification({
      code: "inspection.cancelled",
      title: "巡检已停止",
      body: `巡检任务 #${id} 已由用户停止，已完成的文件不会回滚。`,
      linkPath: `/tasks/inspection/${id}`,
      dedupeKey: `inspection:${id}:cancelled`
    });
  }
  return { kind, id, status: "cancelled" };
}

export async function runInspection(runId: number): Promise<void> {
  await loadCloudClientDefinitions();
  const logger = createTaskLogger("inspection", runId);
  const lockClient = await getPool().connect();
  let locked = false;
  const controller = new AbortController();
  const signal = controller.signal;
  let registered = false;
  try {
    const lock = await lockClient.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1) as locked",
      [RUN_WORKER_LOCK_BASE + runId]
    );
    locked = lock.rows[0]?.locked === true;
    if (!locked) {
      return;
    }
    registerTaskController("inspection", runId, controller);
    registered = true;
    const claimed = await queryOne<{ id: number }>(
      `update inspection_run
       set status = 'running', started_at = coalesce(started_at, now()), finished_at = null
       where id = $1 and status in ('queued', 'running')
       returning id`,
      [runId]
    );
    if (!claimed) {
      return;
    }
    await assertInspectionRunActive(runId, signal);
    await logger.info("开始执行巡检。");
    await query(
      `update inspection_task
       set status = 'pending', next_attempt_at = null
       where run_id = $1 and status = 'running'`,
      [runId]
    );
    const settings = await getSettings();
    await logger.debug("巡检参数已加载。", {
      concurrency: settings.inspectionConcurrency,
      presearchKeywordLimit: PRESEARCH_KEYWORD_LIMIT,
      supplementalSearchKeywordLimit: SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT,
      retryDelaysSeconds: settings.retryDelaysSeconds
    });
    await cleanupOrphanStaging(settings).catch((error) => {
      console.error("Staging cleanup failed", errorDetails(error));
      void logger.warning("临时目录清理失败，继续执行巡检。", errorDetails(error));
    });
    throwIfTaskCancelled(signal);

    while (true) {
      await assertInspectionRunActive(runId, signal);
      const dueTasks = await query<TaskRow>(
        `select id, run_id, subscription_id, status, attempts
         from inspection_task
         where run_id = $1
           and status in ('pending', 'retry_wait')
           and (next_attempt_at is null or next_attempt_at <= now())
         order by id`,
        [runId]
      );
      if (dueTasks.rows.length === 0) {
        const waiting = await queryOne<{ count: number; next_at: Date | null }>(
          `select count(*)::int as count, min(next_attempt_at) as next_at
           from inspection_task
           where run_id = $1 and status = 'retry_wait'`,
          [runId]
        );
        if (waiting && waiting.count > 0) {
          if (!waiting.next_at) {
            await logger.warning("检测到缺少重试时间的等待任务，已标记为失败。");
            await query(
              `update inspection_task
               set status = 'failed', error_code = 'INTERNAL_ERROR',
                   error_message = '重试时间缺失。'
               where run_id = $1 and status = 'retry_wait'`,
              [runId]
            );
            continue;
          }
          await sleepUntil(waiting.next_at, signal);
          continue;
        }
        break;
      }

      let cursor = 0;
      const concurrency = Math.max(
        1,
        Math.min(settings.inspectionConcurrency, dueTasks.rows.length)
      );
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (true) {
            if (signal.aborted) {
              break;
            }
            const index = cursor;
            cursor += 1;
            const task = dueTasks.rows[index];
            if (!task) {
              break;
            }
            await processTask(task.id, settings, signal);
          }
        })
      );
    }

    await assertInspectionRunActive(runId, signal);
    const counts = await queryOne<{
      total: number;
      done: number;
      failed: number;
      waiting: number;
    }>(
      `select count(*)::int as total,
              count(*) filter (where status in ('succeeded', 'skipped'))::int as done,
              count(*) filter (where status = 'failed')::int as failed,
              count(*) filter (where status = 'retry_wait')::int as waiting
       from inspection_task where run_id = $1`,
      [runId]
    );
    if (counts && counts.waiting > 0) {
      throw new AppError("INTERNAL_ERROR", "巡检仍有等待重试的任务。");
    }
    const finalStatus =
      !counts || counts.failed === 0
        ? "succeeded"
        : counts.done > 0
          ? "partial_failed"
          : "failed";
    const completed = await query(
      `update inspection_run
       set status = $2, finished_at = now(),
           error_code = case when $2 = 'succeeded' then null else 'PARTIAL_FAILURE' end
       where id = $1 and status = 'running'`,
      [runId, finalStatus]
    );
    if (!completed.rowCount) {
      await logger.info("巡检已停止。", { runId });
      return;
    }
    const summaryDetails = {
      total: counts?.total ?? 0,
      succeeded: counts?.done ?? 0,
      failed: counts?.failed ?? 0,
      status: finalStatus
    };
    if (finalStatus === "succeeded") {
      await logger.info("巡检完成，所有订阅任务均已处理。", summaryDetails);
    } else if (finalStatus === "partial_failed") {
      await logger.warning("巡检完成，但部分订阅任务失败。", summaryDetails);
    } else {
      await logger.error("巡检完成，但全部订阅任务失败。", summaryDetails);
    }
    const transferred = await queryOne<{ count: number }>(
      `select count(*)::int as count
       from transfer_task transfer
       join inspection_task work_task on work_task.id = transfer.inspection_task_id
       where work_task.run_id = $1 and transfer.status = 'succeeded'`,
      [runId]
    );
    const transferredCount = transferred?.count ?? 0;
    if (finalStatus === "succeeded") {
      if (transferredCount > 0) {
        await emitNotification({
          code: "inspection.succeeded",
          title: "巡检完成",
          body: `本次巡检处理 ${summaryDetails.total} 个订阅，成功 ${summaryDetails.succeeded} 个，完成 ${transferredCount} 个转存任务。`,
          linkPath: `/tasks/inspection/${runId}`,
          dedupeKey: `inspection:${runId}:succeeded`,
          metadata: { ...summaryDetails, transferred: transferredCount }
        });
      }
    } else if (finalStatus === "partial_failed") {
      await emitNotification({
        code: "inspection.partial_failed",
        title: "巡检部分失败",
        body: `本次巡检处理 ${summaryDetails.total} 个订阅，成功 ${summaryDetails.succeeded} 个，失败 ${summaryDetails.failed} 个。`,
        linkPath: `/tasks/inspection/${runId}`,
        dedupeKey: `inspection:${runId}:partial_failed`,
        metadata: { ...summaryDetails, transferred: transferredCount }
      });
    } else {
      await emitNotification({
        code: "inspection.failed",
        title: "巡检失败",
        body: `本次巡检处理 ${summaryDetails.total} 个订阅，全部失败。请查看任务日志。`,
        linkPath: `/tasks/inspection/${runId}`,
        dedupeKey: `inspection:${runId}:failed`,
        metadata: { ...summaryDetails, transferred: transferredCount }
      });
    }
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await markInspectionRunCancelled(runId).catch((cancelError) => {
        console.error(
          "Inspection cancellation state update failed",
          runId,
          errorDetails(cancelError)
        );
      });
      await logger.info("巡检已停止。", { runId });
      await emitNotification({
        code: "inspection.cancelled",
        title: "巡检已停止",
        body: `巡检任务 #${runId} 已由用户停止，已完成的文件不会回滚。`,
        linkPath: `/tasks/inspection/${runId}`,
        dedupeKey: `inspection:${runId}:cancelled`
      });
      return;
    }
    await query(
      `update inspection_run
       set status = 'failed', finished_at = now(), error_code = $2
       where id = $1 and status in ('queued', 'running')`,
      [runId, isAppError(error) ? error.code : "INTERNAL_ERROR"]
    );
    await logger.error("巡检执行异常，已终止。", errorDetails(error));
    await emitNotification({
      code: "inspection.failed",
      title: "巡检失败",
      body: `巡检任务 #${runId} 执行异常，已终止。请查看任务日志。`,
      linkPath: `/tasks/inspection/${runId}`,
      dedupeKey: `inspection:${runId}:failed`,
      metadata: errorDetails(error)
    });
    throw error;
  } finally {
    if (registered) {
      releaseTaskController("inspection", runId, controller);
    }
    if (locked) {
      await lockClient
        .query("select pg_advisory_unlock($1)", [RUN_WORKER_LOCK_BASE + runId])
        .catch(() => undefined);
    }
    lockClient.release();
  }
}

async function processTask(
  taskId: number,
  settings: AppSettings,
  signal: AbortSignal
): Promise<string> {
  if (signal.aborted) {
    return "cancelled";
  }
  const running = await queryOne<TaskRow>(
    `update inspection_task
     set status = 'running', attempts = attempts + 1
     where id = $1
       and status in ('pending', 'retry_wait')
       and (next_attempt_at is null or next_attempt_at <= now())
     returning id, run_id, subscription_id, status, attempts`,
    [taskId]
  );
  if (!running) {
    return "skipped";
  }
  const logger = createTaskLogger("inspection", running.run_id);
  try {
    throwIfTaskCancelled(signal);
    const subscription = await loadSubscription(running.subscription_id);
    throwIfTaskCancelled(signal);
    if (!subscription || subscription.status !== "active") {
      await logger.warning("巡检任务已跳过：订阅不存在或已停用。", {
        inspectionTaskId: running.id,
        subscriptionId: running.subscription_id
      });
      await updateTaskSucceeded(running.id, "skipped");
      return "skipped";
    }
    const targetLabel =
      subscription.media_type === "tv"
        ? `《${subscription.title}》第 ${subscription.season_number} 季`
        : `《${subscription.title}》`;
    await logger.info(`开始巡检${targetLabel}。`, {
      inspectionTaskId: running.id,
      attempt: running.attempts
    });
    let outcome: SubscriptionTaskOutcome | null = null;
    try {
      outcome = await processSubscriptionTask(
        taskId,
        running.run_id,
        subscription,
        settings,
        signal
      );
    } finally {
      await normalizeNewlyTransferredFiles(
        running.id,
        subscription,
        settings,
        logger,
        signal
      );
    }
    if (outcome.status === "failed") {
      throw (
        outcome.error ??
        new AppError("INTERNAL_ERROR", "巡检任务未完成。", { retryable: true })
      );
    }
    throwIfTaskCancelled(signal);
    await updateTaskSucceeded(running.id, "succeeded");
    await cleanupTaskStaging(running.id, settings.libraryRoot).catch((error) => {
      console.error("Task staging cleanup failed", running.id, errorDetails(error));
      void logger.warning("任务临时目录清理失败，已保留入库结果。", errorDetails(error));
    });
    await logger.info(`${targetLabel}巡检任务完成。`, {
      inspectionTaskId: running.id,
      attempt: running.attempts
    });
    return "succeeded";
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await query(
        `update inspection_task
         set status = 'cancelled', next_attempt_at = null,
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status = 'running'`,
        [running.id]
      );
      await cleanupTaskStaging(running.id, settings.libraryRoot, "cancelled").catch(
        (cleanupError) => {
          console.error(
            "Cancelled task staging cleanup failed",
            running.id,
            errorDetails(cleanupError)
          );
          void logger.warning("已停止任务临时目录清理失败。", errorDetails(cleanupError));
        }
      );
      await logger.info("巡检子任务已停止。", {
        inspectionTaskId: running.id,
        attempt: running.attempts
      });
      return "cancelled";
    }
    const appError = isAppError(error)
      ? error
      : new AppError("INTERNAL_ERROR", "巡检任务执行失败。", { cause: error });
    const maxAttempts = Math.max(1, settings.retryDelaysSeconds.length) + 1;
    const retryable = appError.retryable && running.attempts < maxAttempts;
    const delay =
      appError.retryAfterSeconds ??
      settings.retryDelaysSeconds[
        Math.min(running.attempts - 1, settings.retryDelaysSeconds.length - 1)
      ] ??
      300;
    const nextAttemptAt = retryable ? new Date(Date.now() + delay * 1000) : null;
    await query(
      `update inspection_task
       set status = $2, error_code = $3, error_message = $4, next_attempt_at = $5
       where id = $1 and status = 'running'`,
      [
        running.id,
        retryable ? "retry_wait" : "failed",
        appError.code,
        appError.message,
        nextAttemptAt
      ]
    );
    const failureDetails = {
      inspectionTaskId: running.id,
      attempt: running.attempts,
      maxAttempts,
      retryable,
      nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
      error: errorDetails(error)
    };
    if (retryable) {
      await logger.warning(`巡检任务失败，将在 ${Math.round(delay / 60)} 分钟后重试。`, failureDetails);
    } else {
      await logger.error("巡检任务失败，已停止重试。", failureDetails);
    }
    if (!retryable) {
      await cleanupTaskStaging(running.id, settings.libraryRoot).catch((cleanupError) => {
        console.error(
          "Failed task staging cleanup failed",
          running.id,
          errorDetails(cleanupError)
        );
        void logger.warning("失败任务临时目录清理失败。", errorDetails(cleanupError));
      });
    }
    return retryable ? "retry_wait" : "failed";
  }
}

async function generateStrmForAccountFiles(
  accountId: number,
  remoteFileIds: string[],
  settings: AppSettings,
  logger: Logger
): Promise<void> {
  if (!settings.strmEnabled || remoteFileIds.length === 0) {
    return;
  }
  const rows = await query<{ id: number }>(
    `select id from cloud_file
     where cloud_account_id = $1 and remote_file_id = any($2::text[])`,
    [accountId, remoteFileIds]
  );
  await generateStrmForCloudFiles(
    rows.rows.map((row) => row.id),
    { settings, logger }
  );
}

export async function generateStrmForMediaAccount(
  mediaItemId: number,
  accountId: number,
  settings: AppSettings,
  logger: Logger
): Promise<void> {
  if (!settings.strmEnabled) {
    return;
  }
  const rows = await query<{ id: number }>(
    `select id from cloud_file
     where media_item_id = $1 and cloud_account_id = $2 and state = 'present'`,
    [mediaItemId, accountId]
  );
  await generateStrmForCloudFiles(
    rows.rows.map((row) => row.id),
    { settings, logger }
  );
}

export async function deleteStrmFilesQuietly(
  cloudFileIds: number[],
  logger: Logger
): Promise<void> {
  if (cloudFileIds.length === 0) {
    return;
  }
  try {
    await deleteStrmForCloudFiles(cloudFileIds);
  } catch (error) {
    await logger.warning("失效 STRM 文件清理失败。", {
      cloudFileIds,
      error: errorDetails(error)
    });
  }
}

async function normalizeNewlyTransferredFiles(
  inspectionTaskId: number,
  subscription: SubscriptionRow,
  settings: AppSettings,
  logger: Logger,
  signal: AbortSignal
): Promise<void> {
  try {
    if (signal.aborted) {
      return;
    }
    const transferred = await query<{
      cloud_account_id: number;
      transferred_file_ids: string[];
    }>(
      `select cloud_account_id, transferred_file_ids
       from transfer_task
       where inspection_task_id = $1
         and status in ('succeeded', 'failed', 'retry_wait')
         and cardinality(transferred_file_ids) > 0`,
      [inspectionTaskId]
    );
    if (transferred.rows.length === 0) {
      return;
    }
    const fileIdsByAccount = new Map<number, Set<string>>();
    for (const row of transferred.rows) {
      const fileIds = fileIdsByAccount.get(row.cloud_account_id) ?? new Set<string>();
      for (const fileId of row.transferred_file_ids) {
        fileIds.add(fileId);
      }
      fileIdsByAccount.set(row.cloud_account_id, fileIds);
    }
    await normalizeSubscriptionNames(
      subscription,
      settings,
      logger,
      signal,
      fileIdsByAccount
    );
    if (settings.strmEnabled) {
      for (const [accountId, fileIds] of fileIdsByAccount) {
        try {
          await generateStrmForAccountFiles(
            accountId,
            [...fileIds],
            settings,
            logger
          );
        } catch (error) {
          await logger.warning("STRM 文件生成失败，已保留入库结果。", {
            accountId,
            error: errorDetails(error)
          });
        }
      }
    }
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      return;
    }
    console.error("Library rename pass failed", subscription.id, errorDetails(error));
    await logger.warning(
      `《${subscription.title}》统一改名失败，已保留入库结果。`,
      errorDetails(error)
    );
  }
}

function stageSuccess<T>(value: T): InspectionStageResult<T> {
  return { status: "succeeded", value, error: null };
}

function stageSkipped<T>(value: T): InspectionStageResult<T> {
  return { status: "skipped", value, error: null };
}

function stageFailure<T>(
  error: unknown,
  value: T | null = null
): InspectionStageResult<T> {
  return {
    status: "failed",
    value,
    error: isAppError(error)
      ? error
      : new AppError("INTERNAL_ERROR", "巡检阶段执行失败。", { cause: error })
  };
}

function throwIfStageCancelled(signal: AbortSignal, error: unknown): void {
  if (signal.aborted || isTaskCancelledError(error)) {
    throw taskCancelledError();
  }
}

async function loadStoredMetadata(
  subscription: SubscriptionRow
): Promise<{ media: MediaItemRecord | null; episodes: EpisodeDbRow[] }> {
  const media = await queryOne<MediaItemRecord>(
    `select mi.id, mi.metadata_source, mi.external_id,
            mi.media_type, mi.title, mi.original_title, mi.year,
            coalesce(mi.custom_directory_path, '未分类') as custom_directory_path,
            mi.original_language, mi.country_codes, mi.certifications,
            mi.is_restricted, mi.poster_path, mi.backdrop_path, mi.overview,
            mi.genres, mi.status, mi.metadata_status,
            mi.release_date::text as release_date, mi.runtime, mi.vote_average
     from media_item mi
     where mi.metadata_source = $1 and mi.external_id = $2
       and mi.media_type = $3`,
    [
      subscription.metadata_source,
      subscription.external_id,
      subscription.media_type
    ]
  );
  const episodes = await query<EpisodeDbRow>(
    `select season_number, episode_number, title, air_date, runtime
     from episode
     where metadata_source = $1 and external_id = $2
     order by season_number, episode_number`,
    [subscription.metadata_source, subscription.external_id]
  );
  return { media, episodes: episodes.rows };
}

async function prepareMetadataStage(
  subscription: SubscriptionRow,
  settings: AppSettings,
  logger: Logger,
  signal: AbortSignal
): Promise<InspectionStageResult<PreparedMetadata>> {
  throwIfTaskCancelled(signal);
  let detail: MetadataMediaDetail | null = null;
  let seasonEpisodes: MetadataEpisode[] = [];
  let source: PreparedMetadata["source"] = "database";
  let warning: unknown = null;
  let syncedMedia: MediaItemRecord | null = null;
  let directoryPath = "";

  let stored: Awaited<ReturnType<typeof loadStoredMetadata>>;
  try {
    stored = await loadStoredMetadata(subscription);
  } catch (error) {
    throwIfStageCancelled(signal, error);
    return stageFailure(error);
  }

  try {
    const detailResult = await getCachedMetadataDetail(
      settings,
      subscription.media_type,
      subscription.external_id,
      { source: subscription.metadata_source }
    );
    const fetchedDetail = detailResult.data;
    detail = fetchedDetail;
    source = detailResult.source;
    if (detailResult.source === "stale-cache") {
      await logger.warning("元数据详情刷新失败，已使用过期缓存继续巡检。");
    }
    if (subscription.media_type === "tv") {
      const seasonResult = await getCachedMetadataSeason(
        settings,
        subscription.external_id,
        subscription.season_number,
        {
          source: subscription.metadata_source,
          force: detailResult.source === "provider"
        }
      );
      seasonEpisodes = seasonResult.data;
      if (seasonResult.source === "stale-cache") {
        await logger.warning("元数据剧集列表刷新失败，已使用过期缓存继续巡检。");
      }
    }
    await withTransaction(async (client) => {
      if (stored.media) {
        syncedMedia = await syncMediaDetail(client, fetchedDetail);
      } else {
        directoryPath = await resolveMediaDirectoryPath(
          client,
          fetchedDetail
        );
      }
      if (seasonEpisodes.length > 0) {
        await syncEpisodes(
          client,
          {
            source: subscription.metadata_source,
            externalId: subscription.external_id
          },
          seasonEpisodes,
          syncedMedia?.id ?? stored.media?.id ?? null
        );
      }
    });
    stored = await loadStoredMetadata(subscription);
  } catch (error) {
    throwIfStageCancelled(signal, error);
    warning = error;
    source = "database";
    await logger.warning(
      "元数据刷新失败，尝试使用本地元数据继续巡检。",
      errorDetails(error)
    );
  }

  const media = syncedMedia ?? stored.media;
  const resolvedDirectoryPath =
    media?.custom_directory_path || directoryPath.trim();
  if (!detail && !media) {
    return stageFailure(
      warning ??
        new AppError("METADATA_UPSTREAM_ERROR", "没有可用的元数据或本地数据。")
    );
  }
  if (!resolvedDirectoryPath) {
    return stageFailure(
      warning ??
        new AppError("CATEGORY_UNRESOLVED", "自定义目录规则没有生成有效路径。")
    );
  }

  subscription.media_item_id = media?.id ?? null;
  subscription.custom_directory_path = resolvedDirectoryPath;
  subscription.original_title = media?.original_title ?? detail?.originalTitle ?? null;
  subscription.metadata_status = media?.metadata_status ?? detail?.status ?? "";
  subscription.release_date = media?.release_date ?? detail?.releaseDate ?? null;
  const maxSeasonNumber = stored.episodes.reduce(
    (max, episode) => Math.max(max, episode.season_number),
    0
  );
  const numberOfSeasons =
    detail?.numberOfSeasons ||
    maxSeasonNumber ||
    (subscription.media_type === "tv" ? subscription.season_number : 0);

  await logger.info("元数据准备完成。", {
    metadataSource: subscription.metadata_source,
    externalId: subscription.external_id,
    mediaType: subscription.media_type,
    source,
    numberOfSeasons,
    episodes: stored.episodes.length,
    usedFallback: warning !== null
  });
  return stageSuccess({
    detail,
    seasonEpisodes,
    episodes: stored.episodes,
    numberOfSeasons,
    source,
    warning
  });
}

async function determineCoverageStage(
  subscription: SubscriptionRow,
  metadata: PreparedMetadata,
  logger: Logger
): Promise<InspectionStageResult<CoveragePlan>> {
  try {
    if (subscription.media_type === "movie") {
      const covered = await queryOne<{ id: number }>(
        `select id from coverage_record
         where metadata_source = $1 and external_id = $2
           and media_type = 'movie'
           and season_number = 0 and episode_number = 0`,
        [subscription.metadata_source, subscription.external_id]
      );
      if (covered) {
        await logger.info("电影已在库中，本次无需转存。");
        if (subscription.media_item_id !== null) {
          await markMediaAvailable(subscription.media_item_id);
        }
        if (isMovieReleased(subscription.release_date)) {
          await completeSubscription(subscription.id);
        }
        return stageSuccess({
          action: "complete",
          missingEpisodes: [],
          aheadEpisodes: [],
          episodes: [],
          seasonEpisodes: []
        });
      }
      if (!isMovieReleased(subscription.release_date)) {
        await logger.info("电影尚未上映，本次跳过转存。", {
          releaseDate: subscription.release_date
        });
        return stageSuccess({
          action: "waiting-release",
          missingEpisodes: [],
          aheadEpisodes: [],
          episodes: [],
          seasonEpisodes: []
        });
      }
      return stageSuccess({
        action: "search",
        missingEpisodes: [],
        aheadEpisodes: [],
        episodes: [],
        seasonEpisodes: []
      });
    }

    const seasonEpisodes = metadata.episodes.filter(
      (episode) => episode.season_number === subscription.season_number
    );
    if (seasonEpisodes.length === 0) {
      return stageFailure(
        new AppError(
          "METADATA_UPSTREAM_ERROR",
          "没有可用的剧集列表，无法判定缺集。"
        )
      );
    }
    const coverage = await loadCoverage(
      {
        metadataSource: subscription.metadata_source,
        externalId: subscription.external_id
      },
      subscription.media_type
    );
    const coverageResult = computeEpisodeCoverage({
      episodes: seasonEpisodes.map((episode) => ({
        seasonNumber: episode.season_number,
        episodeNumber: episode.episode_number,
        airDate: episode.air_date
      })),
      coverage
    });
    if (coverageResult.missing.length === 0) {
      await logger.info("已播剧集均已入库，本次无需转存。");
      await maybeCompleteSeries(subscription, metadata.episodes, coverage);
      return stageSuccess({
        action: "complete",
        missingEpisodes: [],
        aheadEpisodes: [],
        episodes: metadata.episodes,
        seasonEpisodes
      });
    }
    const coveredKeys = new Set(
      coverage.map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`)
    );
    const aheadEpisodes = seasonEpisodes
      .filter(
        (episode) =>
          !isAired(episode.air_date) &&
          !coveredKeys.has(`${episode.season_number}:${episode.episode_number}`)
      )
      .map((episode) => ({
        seasonNumber: episode.season_number,
        episodeNumber: episode.episode_number,
        airDate: episode.air_date
      }));
    await logger.info(
      `发现 ${coverageResult.missing.length} 个已播缺集，开始搜索资源。`,
      {
        missingEpisodes: coverageResult.missing.map(
          (episode) => episode.episodeNumber
        ),
        aheadEpisodes: aheadEpisodes.map((episode) => episode.episodeNumber)
      }
    );
    return stageSuccess({
      action: "search",
      missingEpisodes: coverageResult.missing,
      aheadEpisodes,
      episodes: metadata.episodes,
      seasonEpisodes
    });
  } catch (error) {
    if (isTaskCancelledError(error)) {
      throw error;
    }
    return stageFailure(error);
  }
}

async function planResourcesStage(
  subscription: SubscriptionRow,
  logger: Logger,
  signal: AbortSignal
): Promise<InspectionStageResult<ResourcePlan>> {
  try {
    throwIfTaskCancelled(signal);
    const accounts = (await loadAccounts()).filter(
      (account) => account.client_enabled
    );
    if (accounts.length === 0) {
      return stageFailure(
        new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有已连接的网盘账号。")
      );
    }
    const driveAccounts = accounts.map(toDriveOrderAccount);
    const globalDriveOrder = await readGlobalDriveOrder(driveAccounts);
    const driveOrder =
      parseSubscriptionDriveOrder(subscription.drive_order, driveAccounts) ??
      globalDriveOrder;
    let cloudClientIds: CloudClientId[];
    if (subscription.target_cloud_account_id !== null) {
      const targetAccount = accounts.find(
        (account) => account.id === subscription.target_cloud_account_id
      );
      if (!targetAccount) {
        return stageFailure(
          new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "目标网盘账号不存在或不可用。")
        );
      }
      cloudClientIds = [targetAccount.cloudClientId];
    } else {
      cloudClientIds = orderSearchCloudClients(
        accounts.map((account) => account.cloudClientId),
        driveOrder
      );
    }
    if (cloudClientIds.length === 0) {
      return stageFailure(
        new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有可用的兼容网盘账号。")
      );
    }
    await logger.info(
      `按客户端顺序搜索资源：${cloudClientIds.map(cloudClientLabel).join(" → ")}。`,
      {
        cloudClientIds,
        cloudClientOrder: driveOrder.cloudClientOrder,
        accountOrder: driveOrder.accountOrder,
        targetAccountId: subscription.target_cloud_account_id
      }
    );
    return stageSuccess({
      accounts,
      driveOrder,
      cloudClientIds,
      canFallbackToNextCloudClient: subscription.target_cloud_account_id === null,
      supplementalSearchBudget: createSupplementalSearchBudget()
    });
  } catch (error) {
    throwIfStageCancelled(signal, error);
    return stageFailure(error);
  }
}

async function usableCloudAccounts(
  plan: CloudClientSearchPlan
): Promise<AccountRow[]> {
  return plan.accounts.filter(
    (account) =>
      account.cloudClientId === plan.cloudClientId &&
      !plan.failedAccountIds.has(account.id) &&
      (plan.subscription.target_cloud_account_id === null ||
        account.id === plan.subscription.target_cloud_account_id)
  );
}

async function hasActiveCloudAccount(
  plan: CloudClientSearchPlan
): Promise<boolean> {
  return (await usableCloudAccounts(plan)).length > 0;
}

function cloudClientUnavailableError(plan: CloudClientSearchPlan): AppError {
  return (
    plan.lastAccountFailure.error ??
    new AppError(
      "NO_COMPATIBLE_CLOUD_ACCOUNT",
      `${cloudClientLabel(plan.cloudClientId)}已无可用账号。`
    )
  );
}

async function coverageSatisfiedForPlan(
  plan: CloudClientSearchPlan
): Promise<boolean> {
  const coverage = await loadCoverage(
    {
      metadataSource: plan.subscription.metadata_source,
      externalId: plan.subscription.external_id
    },
    plan.subscription.media_type
  );
  const covered = new Set(
    coverage.map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`)
  );
  if (plan.isMovie) {
    return covered.has("0:0");
  }
  return plan.missingEpisodes.every((episode) =>
    covered.has(`${episode.seasonNumber}:${episode.episodeNumber}`)
  );
}

async function currentMissingEpisodesForPlan(
  plan: CloudClientSearchPlan
): Promise<AiredEpisode[]> {
  if (plan.isMovie) {
    return [];
  }
  const coverage = await loadCoverage(
    {
      metadataSource: plan.subscription.metadata_source,
      externalId: plan.subscription.external_id
    },
    plan.subscription.media_type
  );
  const covered = new Set(
    coverage.map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`)
  );
  return plan.missingEpisodes.filter(
    (episode) =>
      !covered.has(`${episode.seasonNumber}:${episode.episodeNumber}`)
  );
}

async function cloudClientTransferOutcome(
  plan: CloudClientSearchPlan,
  recorded: number,
  recordedAired: number
): Promise<CloudClientTransferOutcome> {
  const coverage = await loadCoverage(
    {
      metadataSource: plan.subscription.metadata_source,
      externalId: plan.subscription.external_id
    },
    plan.subscription.media_type
  );
  const covered = new Set(
    coverage.map((entry) => `${entry.seasonNumber}:${entry.episodeNumber}`)
  );
  const remainingEpisodes = plan.isMovie
    ? []
    : plan.missingEpisodes.filter(
        (episode) =>
          !covered.has(`${episode.seasonNumber}:${episode.episodeNumber}`)
      );
  return {
    remainingEpisodes,
    covered: plan.isMovie
      ? covered.has("0:0")
      : remainingEpisodes.length === 0,
    recorded,
    recordedAired
  };
}

async function searchAndPlanCloudClientStage(input: {
  resourcePlan: ResourcePlan;
  coverage: CoveragePlan;
  taskId: number;
  subscription: SubscriptionRow;
  mediaDetail: MetadataMediaDetail | null;
  settings: AppSettings;
  cloudClientId: CloudClientId;
  numberOfSeasons: number;
  logger: Logger;
  signal: AbortSignal;
}): Promise<InspectionStageResult<CloudClientSearchPlan>> {
  const { logger, signal, cloudClientId, subscription } = input;
  try {
    throwIfTaskCancelled(signal);
    const accounts = input.resourcePlan.accounts;
    throwIfTaskCancelled(signal);
    if (accounts.length === 0) {
      return stageFailure(
        new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有已连接的网盘账号。")
      );
    }
    const targetAccount =
      subscription.target_cloud_account_id !== null
        ? accounts.find(
            (account) =>
              account.id === subscription.target_cloud_account_id
          ) ?? null
        : null;
    if (
      subscription.target_cloud_account_id !== null &&
      !targetAccount
    ) {
      return stageFailure(
        new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "目标网盘账号不存在或不可用。")
      );
    }
    const compatibleAccounts = targetAccount
      ? [targetAccount]
      : orderAccountsByDriveOrder(
          accounts
            .filter((account) => account.cloudClientId === cloudClientId)
            .map((account) => ({
              ...toDriveOrderAccount(account),
              account
            })),
          input.resourcePlan.driveOrder
        ).map((item) => item.account);
    if (compatibleAccounts.length === 0) {
      return stageFailure(
        new AppError(
          "NO_COMPATIBLE_CLOUD_ACCOUNT",
          `${cloudClientLabel(cloudClientId)}没有可用账号。`
        )
      );
    }
    const plan: CloudClientSearchPlan = {
      taskId: input.taskId,
      subscription,
      mediaDetail: input.mediaDetail,
      settings: input.settings,
      cloudClientId,
      driveOrder: input.resourcePlan.driveOrder,
      supplementalSearchBudget: input.resourcePlan.supplementalSearchBudget,
      isMovie: subscription.media_type === "movie",
      numberOfSeasons: input.numberOfSeasons,
      missingEpisodes: input.coverage.missingEpisodes,
      aheadEpisodes: input.coverage.aheadEpisodes,
      accounts,
      compatibleAccounts,
      candidates: [],
      compatibleCloudClients: new Set<CloudClientId>([cloudClientId]),
      failedAccountIds: new Set<number>(),
      lastAccountFailure: { error: null },
      logger,
      signal
    };
    await logger.info(
      `${cloudClientLabel(cloudClientId)}可用账号 ${compatibleAccounts.length} 个。`,
      {
        cloudClientIds: [cloudClientId],
        accounts: compatibleAccounts.map((account) => ({
          accountId: account.id,
          cloudClientId: account.cloudClientId
        }))
      }
    );
    let candidates = await searchCandidates(
      input.taskId,
      subscription,
      input.settings,
      logger,
      {
        operation: "presearch",
        cloudClientIds: [cloudClientId],
        numberOfSeasons: input.numberOfSeasons,
        missingEpisodes: input.coverage.missingEpisodes.map(
          (episode) => episode.episodeNumber
        ),
        signal
      }
    );
    throwIfTaskCancelled(signal);
    const incompatibleCount = candidates.filter(
      (candidate) => candidate.cloudClientId !== cloudClientId
    ).length;
    candidates = candidates.filter(
      (candidate) => candidate.cloudClientId === cloudClientId
    );
    if (incompatibleCount > 0) {
      await logger.warning(
        `已过滤 ${incompatibleCount} 个与目标账号不兼容的候选。`,
        {
          targetAccountId: subscription.target_cloud_account_id,
          compatibleCloudClients: [cloudClientId]
        }
      );
    }
    plan.candidates = candidates;
    await logger.debug(
      `候选与网盘账号已匹配：${formatCloudClientCounts(
        countCandidatesByCloudClient(candidates)
      )}。`,
      {
        candidates: candidates.length,
        cloudClientIds: countCandidatesByCloudClient(candidates),
        accounts: accounts.length,
        accountCloudClients: formatAccountCloudClients(compatibleAccounts),
        targetAccountId: subscription.target_cloud_account_id
      }
    );
    if (candidates.length === 0) {
      await logger.warning(`${cloudClientLabel(cloudClientId)}没有找到可用资源。`, {
        cloudClientId,
        targetAccountId: subscription.target_cloud_account_id
      });
      return stageSkipped(plan);
    }
    return stageSuccess(plan);
  } catch (error) {
    throwIfStageCancelled(signal, error);
    return stageFailure(error);
  }
}

async function transferAndVerifyStage(
  plan: CloudClientSearchPlan,
  modelState: ModelRuntimeState
): Promise<InspectionStageResult<CloudClientTransferOutcome>> {
  const { logger, signal } = plan;
  let remaining = [...plan.missingEpisodes];
  const attemptedIds = new Set<number>();
  let lastTransfer:
    | { stagedFiles: number; targetFiles: number; verified: boolean }
    | null = null;
  let fatalTransferError: unknown = null;
  let recorded = 0;
  let recordedAired = 0;
  const seasonNumber = plan.isMovie ? 0 : plan.subscription.season_number;

  try {
    throwIfTaskCancelled(signal);
    const modelConfig = modelState.disabled
      ? null
      : activeModelConfig(plan.settings);
    if (modelState.disabled) {
      await logger.debug(
        "模型候选流程已在本轮巡检中禁用，直接使用固定候选顺序。",
        { cloudClientId: plan.cloudClientId }
      );
    }
    if (modelConfig) {
      const agentTarget = {
        title: plan.subscription.title,
        aliases: [
          plan.subscription.title,
          plan.subscription.original_title
        ].filter(
          (title): title is string => Boolean(title && title.trim())
        ),
        mediaType: plan.subscription.media_type,
        seasonNumber: plan.subscription.season_number,
        numberOfSeasons: plan.numberOfSeasons,
        missingEpisodes: plan.missingEpisodes.map(
          (episode) => episode.episodeNumber
        )
      };
      try {
        const agentResult = await runAgentCandidateLoop(
          {
            target: agentTarget,
            listCandidates: () =>
              plan.candidates
                .filter((candidate) =>
                  plan.compatibleCloudClients.has(candidate.cloudClientId)
                )
                .map(toAgentCandidateView),
            searchCandidates: async (query) => {
              throwIfTaskCancelled(signal);
              const activeAccounts = await usableCloudAccounts(plan);
              if (activeAccounts.length === 0) {
                throw new AppError(
                  "NO_COMPATIBLE_CLOUD_ACCOUNT",
                  "当前没有可用网盘账号。"
                );
              }
              const cloudClientIds = [plan.cloudClientId];
              plan.compatibleCloudClients = new Set(cloudClientIds);
              const found = await searchCandidates(
                plan.taskId,
                plan.subscription,
                plan.settings,
                logger,
                {
                  operation: "supplemental",
                  queries: [query],
                  maxQueries: 1,
                  cloudClientIds,
                  numberOfSeasons: plan.numberOfSeasons,
                  missingEpisodes: remaining.map(
                    (episode) => episode.episodeNumber
                  ),
                  signal
                }
              );
              throwIfTaskCancelled(signal);
              const known = new Set(
                plan.candidates.map((candidate) => candidate.id)
              );
              const compatible = found.filter((candidate) =>
                plan.compatibleCloudClients.has(candidate.cloudClientId)
              );
              for (const candidate of compatible) {
                if (!known.has(candidate.id)) {
                  plan.candidates = [...plan.candidates, candidate];
                  known.add(candidate.id);
                }
              }
              return compatible.map(toAgentCandidateView);
            },
            transferCandidate: async (candidateId) => {
              throwIfTaskCancelled(signal);
              if (fatalTransferError) {
                return {
                  ok: false,
                  message: "上一次转存发生致命错误，已停止继续尝试。",
                  obtained: 0,
                  remainingEpisodes: remaining.map(
                    (episode) => episode.episodeNumber
                  ),
                  stagedFiles: 0,
                  targetFiles: 0
                };
              }
              if (!(await hasActiveCloudAccount(plan))) {
                return {
                  ok: false,
                  message: `${cloudClientLabel(plan.cloudClientId)}已无可用账号，停止使用该网盘。`,
                  obtained: 0,
                  remainingEpisodes: remaining.map(
                    (episode) => episode.episodeNumber
                  ),
                  stagedFiles: 0,
                  targetFiles: 0
                };
              }
              const candidate = plan.candidates.find(
                (item) => item.id === candidateId
              );
              if (!candidate) {
                return {
                  ok: false,
                  message: "候选不存在或不属于本次任务。",
                  obtained: 0,
                  remainingEpisodes: remaining.map(
                    (episode) => episode.episodeNumber
                  ),
                  stagedFiles: 0,
                  targetFiles: 0
                };
              }
              if (
                !plan.isMovie &&
                !episodeRangeMatches(
                  candidate.episode_range,
                  remaining.map((episode) => episode.episodeNumber),
                  seasonNumber
                )
              ) {
                attemptedIds.add(candidate.id);
                return {
                  ok: false,
                  message: "候选集数范围与待补集不匹配。",
                  obtained: 0,
                  remainingEpisodes: remaining.map(
                    (episode) => episode.episodeNumber
                  ),
                  stagedFiles: 0,
                  targetFiles: 0
                };
              }
              attemptedIds.add(candidate.id);
              try {
                const transferred = await transferCandidate({
                  taskId: plan.taskId,
                  subscription: plan.subscription,
                  mediaDetail: plan.mediaDetail,
                  candidate,
                  missingEpisodes: remaining,
                  aheadEpisodes: plan.aheadEpisodes,
                  isMovie: plan.isMovie,
                  settings: plan.settings,
                  logger,
                  failedAccountIds: plan.failedAccountIds,
                  accountFailureRef: plan.lastAccountFailure,
                  driveOrder: plan.driveOrder,
                  signal
                });
                throwIfTaskCancelled(signal);
                recorded += transferred.recorded;
                recordedAired += transferred.recordedAired;
                lastTransfer = {
                  stagedFiles: transferred.stagedFiles,
                  targetFiles: transferred.targetFiles,
                  verified: transferred.targetFiles > 0
                };
                if (transferred.recordedAired === 0) {
                  await query(
                    "update candidate set status = 'rejected' where id = $1",
                    [candidate.id]
                  );
                }
                remaining = await currentMissingEpisodesForPlan(plan);
                agentTarget.missingEpisodes = remaining.map(
                  (episode) => episode.episodeNumber
                );
                return {
                  ok: transferred.recorded > 0,
                  message:
                    transferred.recorded > 0
                      ? `已验证 ${transferred.recorded} 个文件入库。`
                      : "候选未产生可验证的入库文件。",
                  obtained: transferred.recordedAired,
                  remainingEpisodes: remaining.map(
                    (episode) => episode.episodeNumber
                  ),
                  stagedFiles: transferred.stagedFiles,
                  targetFiles: transferred.targetFiles
                };
              } catch (error) {
                if (isAppError(error) && error.code === "SHARE_INVALID") {
                  attemptedIds.add(candidate.id);
                  await markCandidateFailed(candidate, true, logger);
                  return {
                    ok: false,
                    message: "分享已失效，已记录死链。",
                    obtained: 0,
                    remainingEpisodes: remaining.map(
                      (episode) => episode.episodeNumber
                    ),
                    stagedFiles: 0,
                    targetFiles: 0
                  };
                }
                if (
                  isAppError(error) &&
                  error.code === "CANDIDATE_REJECTED"
                ) {
                  attemptedIds.add(candidate.id);
                  await markCandidateFailed(candidate, false, logger);
                  return {
                    ok: false,
                    message: error.message,
                    obtained: 0,
                    remainingEpisodes: remaining.map(
                      (episode) => episode.episodeNumber
                    ),
                    stagedFiles: 0,
                    targetFiles: 0
                  };
                }
                if (
                  isAppError(error) &&
                  (error.code === "NO_COMPATIBLE_CLOUD_ACCOUNT" ||
                    error.code === "CLOUD_CLIENT_NOT_SUPPORTED")
                ) {
                  attemptedIds.add(candidate.id);
                  await logger.warning(
                    `${cloudClientLabel(
                      candidate.cloudClientId
                    )}本次巡检已无可用账号（账号可能因限流或失效被跳过），已跳过该候选。`,
                    {
                      candidateId: candidate.id,
                      cloudClientId: candidate.cloudClientId,
                      failedAccountIds: [...plan.failedAccountIds],
                      cloudAccounts: plan.accounts
                        .filter(
                          (account) =>
                            account.cloudClientId === candidate.cloudClientId
                        )
                        .map((account) => ({
                          accountId: account.id,
                          displayName: account.display_name,
                          status: account.status,
                          skipped: plan.failedAccountIds.has(account.id)
                        })),
                      error: errorDetails(error)
                    }
                  );
                  await markCandidateFailed(candidate, false, logger);
                  return {
                    ok: false,
                    message: error.message,
                    obtained: 0,
                    remainingEpisodes: remaining.map(
                      (episode) => episode.episodeNumber
                    ),
                    stagedFiles: 0,
                    targetFiles: 0
                  };
                }
                fatalTransferError = error;
                throw error;
              }
            },
            inspectLastTransfer: () => lastTransfer,
            coverageSatisfied: async () => {
              throwIfTaskCancelled(signal);
              return coverageSatisfiedForPlan(plan);
            }
          },
          {
            baseUrl: modelConfig.baseUrl,
            apiKey: modelConfig.apiKey,
            model: modelConfig.modelId
          },
          plan.supplementalSearchBudget,
          signal,
          async (step) => {
            await logger.info("模型候选步骤完成。", {
              cloudClientId: plan.cloudClientId,
              stepNumber: step.stepNumber,
              finishReason: step.finishReason,
              text: step.text,
              toolCalls: step.toolCalls,
              toolResults: step.toolResults
            });
          }
        );
        throwIfTaskCancelled(signal);
        if (fatalTransferError) {
          throw fatalTransferError;
        }
        await logger.info("模型候选流程结束。", {
          cloudClientId: plan.cloudClientId,
          outcome: agentResult.outcome,
          message: agentResult.message ?? null,
          attemptedCandidateIds: agentResult.attemptedCandidateIds,
          recorded,
          recordedAired
        });
        if (agentResult.outcome === "covered") {
          return stageSuccess(
            await cloudClientTransferOutcome(plan, recorded, recordedAired)
          );
        }
        if (
          agentResult.outcome === "error" ||
          agentResult.outcome === "stopped"
        ) {
          modelState.disabled = true;
          await logger.warning(
            "模型候选流程未完成，继续使用固定候选顺序。",
            {
              cloudClientId: plan.cloudClientId,
              outcome: agentResult.outcome,
              message: agentResult.message ?? null,
              attemptedCandidateIds: agentResult.attemptedCandidateIds
            }
          );
        }
        for (const id of agentResult.attemptedCandidateIds) {
          attemptedIds.add(id);
        }
      } catch (error) {
        throwIfStageCancelled(signal, error);
        if (fatalTransferError) {
          return stageFailure(
            fatalTransferError,
            await cloudClientTransferOutcome(plan, recorded, recordedAired)
          );
        }
        console.error(
          "Agent candidate loop failed; falling back to deterministic flow",
          errorDetails(error)
        );
        modelState.disabled = true;
        await logger.warning(
          "模型候选流程失败，已回退到固定规则继续处理。",
          errorDetails(error)
        );
        remaining = await currentMissingEpisodesForPlan(plan);
      }
      if (await coverageSatisfiedForPlan(plan)) {
        return stageSuccess(
          await cloudClientTransferOutcome(plan, recorded, recordedAired)
        );
      }
    }

    if (!(await hasActiveCloudAccount(plan))) {
      await logger.warning(
        `${cloudClientLabel(plan.cloudClientId)}账号已无可用，停止使用该网盘。`
      );
      return stageFailure(
        cloudClientUnavailableError(plan),
        await cloudClientTransferOutcome(plan, recorded, recordedAired)
      );
    }
    for (const candidate of plan.candidates) {
      throwIfTaskCancelled(signal);
      if (!(await hasActiveCloudAccount(plan))) {
        await logger.warning(
          `${cloudClientLabel(plan.cloudClientId)}账号已无可用，停止使用该网盘。`,
          { cloudClientId: plan.cloudClientId }
        );
        return stageFailure(
          cloudClientUnavailableError(plan),
          await cloudClientTransferOutcome(plan, recorded, recordedAired)
        );
      }
      if (attemptedIds.has(candidate.id)) {
        continue;
      }
      if (await coverageSatisfiedForPlan(plan)) {
        return stageSuccess(
          await cloudClientTransferOutcome(plan, recorded, recordedAired)
        );
      }
      if (
        !plan.isMovie &&
        !episodeRangeMatches(
          candidate.episode_range,
          remaining.map((episode) => episode.episodeNumber),
          seasonNumber
        )
      ) {
        continue;
      }
      try {
        const transferred = await transferCandidate({
          taskId: plan.taskId,
          subscription: plan.subscription,
          mediaDetail: plan.mediaDetail,
          candidate,
          missingEpisodes: remaining,
          aheadEpisodes: plan.aheadEpisodes,
          isMovie: plan.isMovie,
          settings: plan.settings,
          logger,
          failedAccountIds: plan.failedAccountIds,
          accountFailureRef: plan.lastAccountFailure,
          driveOrder: plan.driveOrder,
          signal
        });
        throwIfTaskCancelled(signal);
        recorded += transferred.recorded;
        recordedAired += transferred.recordedAired;
        const obtained = transferred.recordedAired;
        attemptedIds.add(candidate.id);
        if (obtained > 0 && (await coverageSatisfiedForPlan(plan))) {
          return stageSuccess(
            await cloudClientTransferOutcome(plan, recorded, recordedAired)
          );
        }
        if (obtained === 0) {
          await query(
            "update candidate set status = 'rejected' where id = $1",
            [candidate.id]
          );
        }
        remaining = await currentMissingEpisodesForPlan(plan);
        if (await coverageSatisfiedForPlan(plan)) {
          return stageSuccess(
            await cloudClientTransferOutcome(plan, recorded, recordedAired)
          );
        }
      } catch (error) {
        throwIfStageCancelled(signal, error);
        if (isAppError(error) && error.code === "SHARE_INVALID") {
          await markCandidateFailed(candidate, true, logger);
          continue;
        }
        if (isAppError(error) && error.code === "CANDIDATE_REJECTED") {
          await markCandidateFailed(candidate, false, logger);
          continue;
        }
        if (
          isAppError(error) &&
          (error.code === "NO_COMPATIBLE_CLOUD_ACCOUNT" ||
            error.code === "CLOUD_CLIENT_NOT_SUPPORTED")
        ) {
          await logger.warning(
            `${cloudClientLabel(
              candidate.cloudClientId
            )}本次巡检已无可用账号（账号可能因限流或失效被跳过），已跳过该候选。`,
            {
              candidateId: candidate.id,
              cloudClientId: candidate.cloudClientId,
              failedAccountIds: [...plan.failedAccountIds],
              cloudAccounts: plan.accounts
                .filter(
                  (account) => account.cloudClientId === candidate.cloudClientId
                )
                .map((account) => ({
                  accountId: account.id,
                  displayName: account.display_name,
                  status: account.status,
                  skipped: plan.failedAccountIds.has(account.id)
                })),
              error: errorDetails(error)
            }
          );
          await markCandidateFailed(candidate, false, logger);
          if (!(await hasActiveCloudAccount(plan))) {
            await logger.warning(
              `${cloudClientLabel(plan.cloudClientId)}账号已无可用，停止使用该网盘。`,
              { cloudClientId: plan.cloudClientId }
            );
            return stageFailure(
              cloudClientUnavailableError(plan),
              await cloudClientTransferOutcome(plan, recorded, recordedAired)
            );
          }
          continue;
        }
        return stageFailure(
          error,
          await cloudClientTransferOutcome(plan, recorded, recordedAired)
        );
      }
    }
    await logger.info(
      plan.isMovie
        ? `${cloudClientLabel(plan.cloudClientId)}候选已处理完，电影仍未入库。`
        : `${cloudClientLabel(plan.cloudClientId)}候选已处理完，本次未补齐全部缺集。`,
      {
        cloudClientId: plan.cloudClientId,
        remainingEpisodes: remaining.map(
          (episode) => episode.episodeNumber
        )
      }
    );
    return stageSuccess(
      await cloudClientTransferOutcome(plan, recorded, recordedAired)
    );
  } catch (error) {
    throwIfStageCancelled(signal, error);
    return stageFailure(error);
  }
}

async function runSearchAndTransferStages(input: {
  resourcePlan: ResourcePlan;
  coverage: CoveragePlan;
  taskId: number;
  subscription: SubscriptionRow;
  mediaDetail: MetadataMediaDetail | null;
  settings: AppSettings;
  numberOfSeasons: number;
  logger: Logger;
  signal: AbortSignal;
}): Promise<InspectionStageResult<CloudClientTransferOutcome>> {
  let lastFailure: AppError | null = null;
  let currentCoverage = input.coverage;
  let lastOutcome: CloudClientTransferOutcome | null = null;
  let recorded = 0;
  let recordedAired = 0;
  const modelState: ModelRuntimeState = { disabled: false };
  const mergeOutcome = (
    outcome: CloudClientTransferOutcome
  ): CloudClientTransferOutcome => {
    recorded += outcome.recorded;
    recordedAired += outcome.recordedAired;
    currentCoverage = {
      ...currentCoverage,
      missingEpisodes: outcome.remainingEpisodes
    };
    lastOutcome = {
      ...outcome,
      recorded,
      recordedAired
    };
    return lastOutcome;
  };
  const finalFailure = (): AppError =>
    lastFailure ??
    new AppError(
      "SEARCH_NO_RESULT",
      input.subscription.media_type === "movie"
        ? "已按可用网盘搜索，但电影仍未入库。"
        : "已按可用网盘搜索，仍未补齐缺集。"
    );
  const partialOutcome = (): CloudClientTransferOutcome =>
    lastOutcome ?? {
      remainingEpisodes: currentCoverage.missingEpisodes,
      covered: false,
      recorded,
      recordedAired
    };
  for (const [index, cloudClientId] of input.resourcePlan.cloudClientIds.entries()) {
    throwIfTaskCancelled(input.signal);
    const search = await searchAndPlanCloudClientStage({
      resourcePlan: input.resourcePlan,
      coverage: currentCoverage,
      taskId: input.taskId,
      subscription: input.subscription,
      mediaDetail: input.mediaDetail,
      settings: input.settings,
      cloudClientId,
      numberOfSeasons: input.numberOfSeasons,
      logger: input.logger,
      signal: input.signal
    });
    if (search.status === "failed") {
      lastFailure = search.error;
      await input.logger.warning(
        `${cloudClientLabel(cloudClientId)}搜索与账号规划失败（${
          search.error?.code ?? "INTERNAL_ERROR"
        }）。`,
        search.error
          ? errorDetails(search.error)
          : undefined
      );
      if (
        !input.resourcePlan.canFallbackToNextCloudClient ||
        !isCloudClientCascadeError(search.error)
      ) {
        break;
      }
      continue;
    }
    if (search.status === "skipped" || !search.value) {
      lastFailure =
        lastFailure ??
        new AppError("SEARCH_NO_RESULT", `${cloudClientLabel(cloudClientId)}没有找到可用资源。`);
      continue;
    }
    const transfer = await transferAndVerifyStage(search.value, modelState);
    if (transfer.status === "failed") {
      if (transfer.value) {
        mergeOutcome(transfer.value);
      }
      lastFailure = transfer.error;
      await input.logger.warning(
        `${cloudClientLabel(cloudClientId)}转存与入库验证失败（${
          transfer.error?.code ?? "INTERNAL_ERROR"
        }）。`,
        {
          ...(transfer.error ? errorDetails(transfer.error) : {}),
          recorded: transfer.value?.recorded ?? 0,
          recordedAired: transfer.value?.recordedAired ?? 0,
          remainingEpisodes:
            transfer.value?.remainingEpisodes.map(
              (episode) => episode.episodeNumber
            ) ?? []
        }
      );
      if (
        !input.resourcePlan.canFallbackToNextCloudClient ||
        !isCloudClientCascadeError(transfer.error)
      ) {
        break;
      }
      continue;
    }
    if (!transfer.value) {
      lastFailure =
        lastFailure ??
        new AppError(
          "SEARCH_NO_RESULT",
          `${cloudClientLabel(cloudClientId)}没有完成转存验证。`
        );
      continue;
    }
    lastFailure = null;
    const merged = mergeOutcome(transfer.value);
    if (merged.covered) {
      await input.logger.info(
        `${cloudClientLabel(cloudClientId)}已完成本次补缺。`,
        {
          cloudClientId,
          recorded: merged.recorded,
          recordedAired: merged.recordedAired
        }
      );
      return stageSuccess(merged);
    }
    const nextCloudClient = input.resourcePlan.cloudClientIds[index + 1];
    const remaining = merged.remainingEpisodes;
    if (nextCloudClient) {
      await input.logger.info(
        `${cloudClientLabel(cloudClientId)}未补齐，切换到${cloudClientLabel(
          nextCloudClient
        )}继续搜索。`,
        {
          fromCloudClient: cloudClientId,
          toCloudClient: nextCloudClient,
          remainingEpisodes: remaining.map(
            (episode) => episode.episodeNumber
          )
        }
      );
    } else {
      await input.logger.warning(
        `${cloudClientLabel(cloudClientId)}未补齐，已没有下一个可用网盘。`,
        {
          cloudClientId,
          remainingEpisodes: remaining.map(
            (episode) => episode.episodeNumber
          )
        }
      );
    }
  }
  if (recorded > 0) {
    await input.logger.warning(
      "搜索与转存阶段结束，仍有缺集；已写入的文件将进入整理流程。",
      {
        recorded,
        recordedAired,
        remainingEpisodes: currentCoverage.missingEpisodes.map(
          (episode) => episode.episodeNumber
        )
      }
    );
  }
  return stageFailure(finalFailure(), partialOutcome());
}

function stageFailureFor<T>(
  result: InspectionStageResult<T>,
  fallback: AppError
): AppError {
  return result.error ?? fallback;
}

async function verifyCoverageStage(
  subscription: SubscriptionRow,
  metadata: PreparedMetadata,
  logger: Logger,
  signal: AbortSignal
): Promise<InspectionStageResult<CoveragePlan>> {
  try {
    throwIfTaskCancelled(signal);
    const coverage = await loadCoverage(
      {
        metadataSource: subscription.metadata_source,
        externalId: subscription.external_id
      },
      subscription.media_type
    );
    if (subscription.media_type === "movie") {
      const covered = coverage.some(
        (entry) =>
          entry.seasonNumber === 0 && entry.episodeNumber === 0
      );
      if (!covered) {
        await logger.warning("候选资源已处理完，电影仍未入库。");
        return stageFailure(
          new AppError("SEARCH_NO_RESULT", "已搜索资源，但电影仍未入库。"),
          {
            action: "search",
            missingEpisodes: [],
            aheadEpisodes: [],
            episodes: [],
            seasonEpisodes: []
          }
        );
      }
      await logger.info("电影已入库，巡检完成。");
      if (subscription.media_item_id !== null) {
        await markMediaAvailable(subscription.media_item_id);
      }
      await completeSubscription(subscription.id);
      return stageSuccess({
        action: "complete",
        missingEpisodes: [],
        aheadEpisodes: [],
        episodes: [],
        seasonEpisodes: []
      });
    }

    const seasonEpisodes = metadata.episodes.filter(
      (episode) => episode.season_number === subscription.season_number
    );
    if (seasonEpisodes.length === 0) {
      return stageFailure(
        new AppError("METADATA_UPSTREAM_ERROR", "没有可用的剧集列表，无法核对入库覆盖。")
      );
    }
    const result = computeEpisodeCoverage({
      episodes: seasonEpisodes.map((episode) => ({
        seasonNumber: episode.season_number,
        episodeNumber: episode.episode_number,
        airDate: episode.air_date
      })),
      coverage
    });
    if (result.missing.length > 0) {
      await logger.warning(
        `候选资源已处理完，仍有 ${result.missing.length} 集未入库。`,
        {
          missingEpisodes: result.missing.map(
            (episode) => episode.episodeNumber
          )
        }
      );
      return stageFailure(
        new AppError(
          "SEARCH_NO_RESULT",
          `候选资源已处理完，仍有 ${result.missing.length} 集未入库。`
        ),
        {
          action: "search",
          missingEpisodes: result.missing,
          aheadEpisodes: [],
          episodes: metadata.episodes,
          seasonEpisodes
        }
      );
    }
    await logger.info("已播剧集均已入库，开始收尾。");
    await maybeCompleteSeries(subscription, metadata.episodes, coverage);
    return stageSuccess({
      action: "complete",
      missingEpisodes: [],
      aheadEpisodes: [],
      episodes: metadata.episodes,
      seasonEpisodes
    });
  } catch (error) {
    throwIfStageCancelled(signal, error);
    return stageFailure(error);
  }
}

async function processSubscriptionTask(
  taskId: number,
  runId: number,
  subscription: SubscriptionRow,
  settings: AppSettings,
  signal: AbortSignal
): Promise<SubscriptionTaskOutcome> {
  throwIfTaskCancelled(signal);
  const logger = createTaskLogger("inspection", runId);
  const metadataResult = await prepareMetadataStage(
    subscription,
    settings,
    logger,
    signal
  );
  if (metadataResult.status === "failed" || !metadataResult.value) {
    return {
      status: "failed",
      error: stageFailureFor(
        metadataResult,
        new AppError("METADATA_UPSTREAM_ERROR", "元数据准备失败。")
      )
    };
  }
  const metadata = metadataResult.value;
  const coverageResult = await determineCoverageStage(
    subscription,
    metadata,
    logger
  );
  if (coverageResult.status === "failed" || !coverageResult.value) {
    await logger.warning("缺集判定失败，已停止后续搜索。");
    return {
      status: "failed",
      error: stageFailureFor(
        coverageResult,
        new AppError("METADATA_UPSTREAM_ERROR", "缺集判定失败。")
      )
    };
  }
  const coverage = coverageResult.value;
  if (coverage.action !== "search") {
    return { status: "succeeded", error: null };
  }

  const resourceResult = await planResourcesStage(
    subscription,
    logger,
    signal
  );
  if (resourceResult.status === "failed" || !resourceResult.value) {
    await logger.warning("搜索与账号规划失败，已停止转存阶段。");
    return {
      status: "failed",
      error: stageFailureFor(
        resourceResult,
        new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "搜索与账号规划失败。")
      )
    };
  }
  const transferResult = await runSearchAndTransferStages({
    resourcePlan: resourceResult.value,
    coverage,
    taskId,
    subscription,
    mediaDetail: metadata.detail,
    settings,
    numberOfSeasons: metadata.numberOfSeasons,
    logger,
    signal
  });
  if (transferResult.value && transferResult.value.recorded > 0) {
    await logger.info("转存阶段已写入部分文件，进入覆盖核对与整理。", {
      recorded: transferResult.value.recorded,
      recordedAired: transferResult.value.recordedAired,
      remainingEpisodes: transferResult.value.remainingEpisodes.map(
        (episode) => episode.episodeNumber
      )
    });
  }
  if (transferResult.status === "failed") {
    await logger.warning(
      `转存与入库验证阶段未完成（${
        transferResult.error?.code ?? "INTERNAL_ERROR"
      }），先核对实际入库结果。`,
      transferResult.error ? errorDetails(transferResult.error) : undefined
    );
  }
  const finalResult = await verifyCoverageStage(
    subscription,
    metadata,
    logger,
    signal
  );
  if (finalResult.status === "failed") {
    const transferError =
      transferResult.status === "failed" ? transferResult.error : null;
    return {
      status: "failed",
      error:
        transferError && transferError.code !== "SEARCH_NO_RESULT"
          ? transferError
          : stageFailureFor(
              finalResult,
              new AppError("SEARCH_NO_RESULT", "本次巡检未补齐全部缺集。")
            )
    };
  }
  if (transferResult.status === "failed") {
    await logger.info("转存阶段曾报错，但最终核对已补齐，本次巡检按成功处理。");
  }
  return { status: "succeeded", error: null };
}

async function searchCandidates(
  taskId: number,
  subscription: SubscriptionRow,
  settings: AppSettings,
  logger: Logger,
  options: {
    queries?: string[];
    maxQueries?: number;
    operation?: "presearch" | "supplemental";
    cloudClientIds?: CloudClientId[];
    numberOfSeasons?: number;
    missingEpisodes?: number[];
    signal?: AbortSignal;
  } = {}
): Promise<CandidateRow[]> {
  throwIfTaskCancelled(options.signal);
  const requestedCloudClients = options.cloudClientIds
    ? [...new Set(options.cloudClientIds)]
    : undefined;
  const cloudClientSuffix = requestedCloudClients
    ? `（${requestedCloudClients.map(cloudClientLabel).join("、")}）`
    : "";
  if (requestedCloudClients && requestedCloudClients.length === 0) {
    await logger.warning("当前没有可用网盘，已跳过资源搜索。");
    return [];
  }
  const titles = [subscription.title, subscription.original_title].filter(
    (title): title is string => Boolean(title && title.trim())
  );
  const queries =
    options.queries ??
    buildMediaSearchQueries({
      title: subscription.title,
      originalTitle: subscription.original_title,
      mediaType: subscription.media_type,
      seasonNumber: subscription.season_number,
      numberOfSeasons: options.numberOfSeasons ?? 0,
      year: subscription.year,
      missingEpisodes: options.missingEpisodes
    });
  const queryLimit =
    options.maxQueries === undefined
      ? PRESEARCH_KEYWORD_LIMIT
      : Math.max(1, Math.min(options.maxQueries, PRESEARCH_KEYWORD_LIMIT));
  const effectiveQueries = unique(queries).slice(0, queryLimit);
  const seasonNumber =
    subscription.media_type === "tv" ? subscription.season_number : 0;
  const operationLabel =
    options.operation === "supplemental" ? "补搜" : "预搜索";
  const jyingApiKey = settings.jyingApiKey.trim();
  const panSouEnabled = settings.panSouEnabled;
  const jyingEnabled = settings.jyingEnabled && Boolean(jyingApiKey);
  const enabledSourceLabels = [
    panSouEnabled ? "PanSou" : "",
    jyingEnabled ? "聚影" : ""
  ].filter(Boolean);
  const sourceCounts = { pansou: 0, jying: 0 };
  const all: NormalizedSearchCandidate[] = [];
  const sourceErrors: Array<{
    source: "pansou" | "jying";
    error: unknown;
  }> = [];
  if (enabledSourceLabels.length === 0) {
    await logger.warning(
      settings.jyingEnabled && !jyingApiKey
        ? "聚影缺少 API Key 且 PanSou 未启用，已跳过资源搜索。"
        : "PanSou 与聚影均未启用，已跳过资源搜索。"
    );
    return [];
  }
  await logger.debug(
    `准备执行${operationLabel}，关键词数量上限 ${queryLimit}，可用网盘：${
      requestedCloudClients?.map(cloudClientLabel).join("、") ?? "全部"
    }，资源源：${enabledSourceLabels.join("、")}。`,
    {
      queries: effectiveQueries,
      keywordLimit: queryLimit,
      seasonNumber,
      cloudClientIds: requestedCloudClients ?? null,
      panSouEnabled,
      jyingEnabled
    }
  );
  if (!panSouEnabled) {
    await logger.debug("PanSou 已关闭，本次跳过 PanSou。");
  }
  if (settings.jyingEnabled && !jyingApiKey) {
    await logger.warning("聚影已启用但未配置 API Key，本次跳过聚影。");
  }
  for (const queryText of effectiveQueries) {
    throwIfTaskCancelled(options.signal);
    if (!candidateTitleMatches(queryText, titles)) {
      await logger.debug("资源搜索关键词与目标片名不匹配，已跳过。", {
        query: queryText
      });
      continue;
    }
    const sources = [
      ...(panSouEnabled
        ? [
            {
              kind: "pansou" as const,
              promise: getPanSouClient(settings.panSouBaseUrl).search(queryText, {
                refresh: false,
                maxPolls: 4,
                cloudTypes: requestedCloudClients,
                signal: options.signal
              })
            }
          ]
        : []),
      ...(jyingEnabled
        ? [
            {
              kind: "jying" as const,
              promise: getJyingClient(jyingApiKey).search(queryText, {
                mediaType: subscription.media_type,
                titles,
                year: subscription.year,
                cloudClientIds: requestedCloudClients,
                signal: options.signal
              })
            }
          ]
        : [])
    ];
    const settled = await Promise.allSettled(
      sources.map((source) => source.promise)
    );
    throwIfTaskCancelled(options.signal);
    for (const [index, source] of sources.entries()) {
      const result = settled[index];
      const sourceLabel = source.kind === "pansou" ? "PanSou" : "聚影";
      if (!result || result.status === "rejected") {
        const error = result?.status === "rejected" ? result.reason : null;
        if (options.signal?.aborted || isTaskCancelledError(error)) {
          throw taskCancelledError();
        }
        sourceErrors.push({ source: source.kind, error });
        await logger.warning(
          `${sourceLabel}「${queryText}」${cloudClientSuffix}失败，继续尝试其他关键词。`,
          {
            query: queryText,
            source: source.kind,
            error: errorDetails(error)
          }
        );
        continue;
      }
      const compatible = requestedCloudClients
        ? result.value.filter((candidate) =>
            requestedCloudClients.includes(candidate.cloudClientId)
          )
        : result.value;
      all.push(...compatible);
      sourceCounts[source.kind] += compatible.length;
      const cloudClientCounts = countCandidatesByCloudClient(compatible);
      await logger.info(
        `${sourceLabel}「${queryText}」${cloudClientSuffix}返回 ${
          compatible.length
        } 条结果（${formatCloudClientCounts(cloudClientCounts)}）。`,
        {
          query: queryText,
          source: source.kind,
          results: compatible.length,
          cloudClientIds: cloudClientCounts
        }
      );
    }
    if (all.length >= 16) {
      await logger.debug("资源搜索结果已达到单次处理上限，停止继续搜索。", {
        results: all.length
      });
      break;
    }
  }
  throwIfTaskCancelled(options.signal);
  if (all.length === 0) {
    const firstSourceError = sourceErrors[0]?.error;
    if (firstSourceError) {
      throw firstSourceError;
    }
    await logger.warning("资源搜索没有返回任何结果。", {
      queries: effectiveQueries,
      sources: enabledSourceLabels
    });
    return [];
  }
  const deadRows = await query<{ cloudClientId: CloudClientId; url_hash: string }>(
    "select cloud_client_id as \"cloudClientId\", url_hash from dead_link where status = 'dead' and url_hash = any($1::text[])",
    [[...new Set(all.map((candidate) => candidate.shareUrlHash))]]
  );
  const dead = new Set(
    deadRows.rows.map((row) => `${row.cloudClientId}:${row.url_hash}`)
  );
  if (dead.size > 0) {
    await logger.warning(`有 ${dead.size} 个资源搜索结果属于已失效分享，已过滤。`, {
      deadLinks: dead.size
    });
  }
  const pool = selectCandidatePool({
    candidates: all,
    titles,
    deadHashes: dead,
    sourcePreferences: settings.sourcePreferences,
    seasonNumber,
    limit: 12
  });
  if (pool.length === 0) {
    await logger.warning("资源搜索有结果，但过滤后没有可用候选。", {
      rawResults: all.length,
      filteredResults: 0
    });
    return [];
  }
  for (const candidate of pool) {
    await query(
      `insert into candidate (
         inspection_task_id, cloud_client_id, share_url_encrypted, share_url_hash,
         password_encrypted, title, size, episode_range, raw_json, status
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'found')
       on conflict (inspection_task_id, share_url_hash) do nothing`,
      [
        taskId,
        candidate.cloudClientId,
        encryptSecret(candidate.shareUrl, getEncryptionKey()),
        candidate.shareUrlHash,
        candidate.password
          ? encryptSecret(candidate.password, getEncryptionKey())
          : null,
        candidate.title,
        candidate.sizeBytes,
        candidate.episodeRange,
        JSON.stringify({
          title: candidate.title,
          sizeBytes: candidate.sizeBytes,
          episodeRange: candidate.episodeRange,
          publishedAt: candidate.publishedAt,
          source: candidate.source
        })
      ]
    );
  }
  const stored = await query<CandidateRow>(
    `select id, cloud_client_id as "cloudClientId", title, size, episode_range, share_url_encrypted, password_encrypted
     from candidate
     where inspection_task_id = $1 and status in ('found', 'selected')
     order by id`,
    [taskId]
  );
  const storedRows = requestedCloudClients
    ? stored.rows.filter((candidate) =>
        requestedCloudClients.includes(candidate.cloudClientId)
      )
    : stored.rows;
  await logger.info(
    `资源搜索完成：原始 ${all.length} 条（${enabledSourceLabels
      .map((label) =>
        label === "PanSou"
          ? `PanSou ${sourceCounts.pansou} 条`
          : `聚影 ${sourceCounts.jying} 条`
      )
      .join("，")}），最终保留 ${storedRows.length} 条候选。`,
    {
      rawResults: all.length,
      sourceResults: {
        ...sourceCounts,
        ...(jyingEnabled ? {} : { jying: undefined }),
        ...(panSouEnabled ? {} : { pansou: undefined })
      },
      filteredResults: storedRows.length,
      cloudClientIds: countCandidatesByCloudClient(storedRows),
      queries: effectiveQueries,
      seasonNumber
    }
  );
  return storedRows;
}

async function transferCandidate(input: {
  taskId: number;
  subscription: SubscriptionRow;
  mediaDetail: MetadataMediaDetail | null;
  candidate: CandidateRow;
  missingEpisodes: Array<{ seasonNumber: number; episodeNumber: number; airDate: string | null }>;
  aheadEpisodes: Array<{ seasonNumber: number; episodeNumber: number; airDate: string | null }>;
  isMovie: boolean;
  settings: AppSettings;
  logger: Logger;
  failedAccountIds?: Set<number>;
  accountFailureRef?: { error: AppError | null };
  driveOrder: DriveOrder;
  signal: AbortSignal;
}): Promise<TransferResult> {
  throwIfTaskCancelled(input.signal);
  if (
    !input.isMovie &&
    !candidateMatchesSeason(
      {
        title: input.candidate.title,
        episodeRange: input.candidate.episode_range
      },
      input.subscription.season_number
    )
  ) {
    throw new AppError(
      "CANDIDATE_REJECTED",
      `候选资源不属于第 ${input.subscription.season_number} 季，已跳过。`
    );
  }
  const accounts = await loadAccounts();
  const singleUnit =
    input.isMovie ||
    input.aheadEpisodes.length > 0 ||
    isMultiEpisodeRange(input.candidate.episode_range) ||
    /全\s*\d+\s*集|合集|季全|Complete/i.test(input.candidate.title);
  const units: TransferUnit[] = singleUnit
    ? [{ key: "candidate", sizeBytes: input.candidate.size }]
    : input.missingEpisodes.map((episode) => ({
        key: `episode:${episode.episodeNumber}`,
        sizeBytes:
          input.candidate.size && input.missingEpisodes.length > 0
            ? Math.ceil(input.candidate.size / input.missingEpisodes.length)
            : null
      }));
  const result: TransferResult = {
    recordedAired: 0,
    recorded: 0,
    stagedFiles: 0,
    targetFiles: 0
  };
  await input.logger.info(
    `开始转存候选《${input.candidate.title}》（${cloudClientLabel(
      input.candidate.cloudClientId
    )}）。`,
    {
      candidateId: input.candidate.id,
      cloudClientId: input.candidate.cloudClientId,
      episodeRange: input.candidate.episode_range,
      targetAccountId: input.subscription.target_cloud_account_id
    }
  );
  if (input.subscription.target_cloud_account_id !== null) {
    const target = accounts.find(
      (item) => item.id === input.subscription.target_cloud_account_id
    );
    if (target && target.cloudClientId !== input.candidate.cloudClientId) {
      await input.logger.warning("候选品牌与目标账号不兼容，已跳过。", {
        candidateId: input.candidate.id,
        candidateCloudClient: input.candidate.cloudClientId,
        targetAccountId: target.id,
        targetCloudClient: target.cloudClientId
      });
      throw new AppError(
        "CANDIDATE_REJECTED",
        "资源品牌与目标账号不兼容，已跳过该候选。"
      );
    }
    const assignment = planAccountAssignments({
      accounts: accounts.map(toSnapshot),
      targetAccountId: input.subscription.target_cloud_account_id,
      cloudClientId: input.candidate.cloudClientId,
      accountOrder: input.driveOrder.accountOrder,
      units
    })[0];
    if (!assignment) {
      throw new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "指定账号不可用。");
    }
    throwIfTaskCancelled(input.signal);
    const account = accounts.find((item) => item.id === assignment.accountId);
    if (!account) {
      throw new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "目标账号不存在。");
    }
    mergeTransferResult(
      result,
      await transferAssignment({
      assignment,
      account,
      input
      })
    );
  } else {
    let remainingUnits: TransferUnit[] = [...units];
    const excluded = new Set<number>(input.failedAccountIds ?? []);
    while (remainingUnits.length > 0) {
      if (input.signal.aborted) {
        break;
      }
      const eligible = accounts.filter(
        (account) =>
          account.cloudClientId === input.candidate.cloudClientId &&
          !excluded.has(account.id)
      );
      if (eligible.length === 0) {
        if (result.recorded > 0) {
          return result;
        }
        throw new AppError(
          "NO_COMPATIBLE_CLOUD_ACCOUNT",
          "本网盘账号均已在本次巡检中被跳过。"
        );
      }
      let assignments: ReturnType<typeof planAccountAssignments>;
      try {
        assignments = planAccountAssignments({
          accounts: eligible.map(toSnapshot),
          targetAccountId: null,
          cloudClientId: input.candidate.cloudClientId,
          accountOrder: input.driveOrder.accountOrder,
          units: remainingUnits
        });
      } catch (error) {
        if (isAppError(error) && error.code === "QUOTA_EXCEEDED") {
          return result;
        }
        throw error;
      }
      let accountFailure = false;
      for (const assignment of assignments) {
        throwIfTaskCancelled(input.signal);
        const account = accounts.find((item) => item.id === assignment.accountId);
        if (!account) {
          continue;
        }
        try {
          const moved = await transferAssignment({ assignment, account, input });
          mergeTransferResult(result, moved);
          const assignedKeys = new Set(assignment.units.map((unit) => unit.key));
          remainingUnits = remainingUnits.filter((unit) => !assignedKeys.has(unit.key));
        } catch (error) {
          if (isAccountFailoverError(error)) {
            excluded.add(account.id);
            input.failedAccountIds?.add(account.id);
            accountFailure = true;
            const appError = error as AppError;
            if (input.accountFailureRef) {
              input.accountFailureRef.error = appError;
            }
            if (appError.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
              account.status = "expired";
              await markCloudAccountExpired(account.id);
            }
            const remainingAccounts = accounts.filter(
              (item) => !excluded.has(item.id)
            );
            const hasSameCloudClientAccount = remainingAccounts.some(
              (item) => item.cloudClientId === account.cloudClientId
            );
            const remainingCloudClients = [
              ...new Set(remainingAccounts.map((item) => item.cloudClientId))
            ];
            const nextStep = hasSameCloudClientAccount
              ? "已切换到该网盘的其他账号。"
              : remainingCloudClients.length > 0
                ? `该网盘本次巡检已无可用账号；其他已连接网盘：${remainingCloudClients
                    .map(cloudClientLabel)
                    .join("、")}。`
                : "该网盘本次巡检已无可用账号，且没有其他已连接网盘。";
            await input.logger.warning(
              `${cloudClientLabel(account.cloudClientId)}账号「${
                account.display_name
              }」转存失败${
                appError.code === "CLOUD_CLIENT_AUTH_EXPIRED"
                  ? "，已标记为失效"
                  : ""
              }（${appError.code}）；${nextStep}`,
              {
                accountId: account.id,
                displayName: account.display_name,
                cloudClientId: account.cloudClientId,
                candidateId: input.candidate.id,
                remainingAccountIds: remainingAccounts.map((item) => item.id),
                failedAccountIds: [...excluded],
                error: errorDetails(error)
              }
            );
            continue;
          }
          throw error;
        }
      }
      if (!accountFailure) {
        break;
      }
    }
  }
  if (result.recorded > 0) {
    await query("update candidate set status = 'transferred' where id = $1", [input.candidate.id]);
    await input.logger.info(`候选转存完成，已验证 ${result.recorded} 个文件入库。`, {
      candidateId: input.candidate.id,
      recorded: result.recorded,
      recordedAired: result.recordedAired,
      stagedFiles: result.stagedFiles,
      targetFiles: result.targetFiles
    });
  } else {
    await input.logger.warning("候选未产生可验证的入库文件。", {
      candidateId: input.candidate.id,
      stagedFiles: result.stagedFiles,
      targetFiles: result.targetFiles
    });
  }
  return result;
}

async function listAllFilesWithRetry(
  client: CloudDriveAdapter,
  folderId: string
): Promise<CloudFile[]> {
  return retryAsync(() => client.listAllFiles(folderId), {
    attempts: 4,
    delayMs: 1_000,
    maxDelayMs: 4_000,
    shouldRetry: (error) => isAppError(error) && error.retryable
  });
}

async function inspectTargetSeasonFolder(input: {
  client: CloudDriveAdapter;
  targetFolderId: string;
  seasonNumber: number;
}): Promise<{ files: CloudFile[]; episodeNumbers: Set<number> }> {
  const files = await listAllFilesWithRetry(input.client, input.targetFolderId);
  return {
    files,
    episodeNumbers: new Set(
      episodeNumbersFromVideoFiles(files, input.seasonNumber)
    )
  };
}

async function ensureTransferMediaItem(input: {
  subscription: SubscriptionRow;
  mediaDetail: MetadataMediaDetail | null;
  logger: Logger;
  requireDetail: boolean;
}): Promise<number | null> {
  if (input.subscription.media_item_id !== null) {
    return input.subscription.media_item_id;
  }
  const mediaDetail = input.mediaDetail;
  if (!mediaDetail) {
    if (input.requireDetail) {
      throw new AppError("INTERNAL_ERROR", "缺少媒体元数据，无法创建媒体库条目。");
    }
    return null;
  }
  const media = await withTransaction((transaction) =>
    syncMediaDetail(transaction, mediaDetail, {
      directoryPath: input.subscription.custom_directory_path,
      status: "available"
    })
  );
  input.subscription.media_item_id = media.id;
  await input.logger.info("已创建媒体库条目。", {
    mediaItemId: media.id,
    metadataSource: media.metadata_source,
    externalId: media.external_id,
    mediaType: media.media_type
  });
  return media.id;
}

async function adoptTargetVideos(input: {
  accountId: number;
  mediaItemId: number;
  subscription: SubscriptionRow;
  targetPath: string;
  files: CloudFile[];
  episodeNumbers: number[];
  airedEpisodeNumbers: number[];
  skipFileIds?: Set<string>;
  logger: Logger;
}): Promise<{ files: number; episodes: number }> {
  if (
    input.subscription.media_type !== "tv" ||
    input.episodeNumbers.length === 0
  ) {
    return { files: 0, episodes: 0 };
  }
  const allowedEpisodes = new Set(input.episodeNumbers);
  const airedEpisodes = new Set(input.airedEpisodeNumbers);
  const skipFileIds = input.skipFileIds ?? new Set<string>();
  const seasonNumber = input.subscription.season_number;
  let adoptedFiles = 0;
  let adoptedEpisodes = 0;

  for (const file of input.files) {
    if (
      file.isDirectory ||
      skipFileIds.has(file.fid) ||
      !isVideoFile(file.name)
    ) {
      continue;
    }
    const parsed = parseEpisodeFromFileName(file.name);
    if (!parsed || !allowedEpisodes.has(parsed.episodeNumber)) {
      continue;
    }
    if (!fileMatchesSeason(file, seasonNumber)) {
      continue;
    }

    const cloudFile = await queryOne<{ id: number }>(
      `insert into cloud_file (
         cloud_account_id, remote_file_id, remote_path, media_item_id,
         season_number, episode_number, size, state
       ) values ($1, $2, $3, $4, $5, $6, $7, 'present')
       on conflict (cloud_account_id, remote_file_id) do update set
         remote_path = excluded.remote_path,
         media_item_id = excluded.media_item_id,
         season_number = excluded.season_number,
         episode_number = excluded.episode_number,
         size = excluded.size,
         state = 'present'
       returning id`,
      [
        input.accountId,
        file.fid,
        `${input.targetPath}/${file.path ?? file.name}`,
        input.mediaItemId,
        seasonNumber,
        parsed.episodeNumber,
        file.size
      ]
    );
    if (!cloudFile) {
      continue;
    }
    adoptedFiles += 1;
    const coverage = await queryOne<{ id: number }>(
      `insert into coverage_record (
         metadata_source, external_id, media_item_id,
         media_type, season_number, episode_number,
         cloud_account_id, cloud_file_id, state, verified_at
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       on conflict (metadata_source, media_type, external_id, season_number, episode_number)
       do nothing
       returning id`,
      [
        input.subscription.metadata_source,
        input.subscription.external_id,
        input.mediaItemId,
        input.subscription.media_type,
        seasonNumber,
        parsed.episodeNumber,
        input.accountId,
        cloudFile.id,
        airedEpisodes.has(parsed.episodeNumber) ? "ingested" : "ahead"
      ]
    );
    if (coverage) {
      adoptedEpisodes += 1;
    }
  }

  if (adoptedFiles > 0) {
    await input.logger.info("目标目录已有视频已补登记。", {
      accountId: input.accountId,
      files: adoptedFiles,
      newCoverage: adoptedEpisodes
    });
  }
  return { files: adoptedFiles, episodes: adoptedEpisodes };
}

async function listAllFilesStable(
  client: CloudDriveAdapter,
  folderId: string,
  attempts = 10,
  intervalMs = 2_000
): Promise<CloudFile[]> {
  let files = await listAllFilesWithRetry(client, folderId);
  const signature = (items: CloudFile[]) => {
    const nonFolders = items.filter((file) => !file.isDirectory);
    return `${nonFolders.length}:${nonFolders.reduce((sum, file) => sum + file.size, 0)}`;
  };
  let lastSignature = signature(files);
  let stablePolls = 0;
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    await sleep(intervalMs);
    files = await listAllFilesWithRetry(client, folderId);
    const currentSignature = signature(files);
    if (currentSignature !== "0:0" && currentSignature === lastSignature) {
      stablePolls += 1;
      if (stablePolls >= 3) {
        return files;
      }
    } else {
      stablePolls = 0;
    }
    lastSignature = currentSignature;
  }
  return files;
}

async function listAllFilesEventually(
  client: CloudDriveAdapter,
  folderId: string,
  expected: MediaFile[],
  attempts = 10
): Promise<CloudFile[]> {
  let files = await listAllFilesWithRetry(client, folderId);
  for (let attempt = 1; attempt < attempts; attempt += 1) {
    const matched = expected.every((item) =>
      files.some(
        (file) =>
          file.fid === item.fid ||
          (file.name === item.name && file.size === item.size)
      )
    );
    if (matched) {
      return files;
    }
    await sleep(Math.min(1_500 * attempt, 8_000));
    files = await listAllFilesWithRetry(client, folderId);
  }
  return files;
}

async function transferAssignment(input: {
  assignment: { accountId: number; units: TransferUnit[] };
  account: AccountRow;
  input: {
    taskId: number;
    subscription: SubscriptionRow;
    mediaDetail: MetadataMediaDetail | null;
    candidate: CandidateRow;
    missingEpisodes: Array<{
      seasonNumber: number;
      episodeNumber: number;
      airDate: string | null;
    }>;
    aheadEpisodes: Array<{
      seasonNumber: number;
      episodeNumber: number;
      airDate: string | null;
    }>;
    isMovie: boolean;
    settings: AppSettings;
    logger: Logger;
    signal: AbortSignal;
  };
}): Promise<TransferResult> {
  const assignedEpisodeKeys = new Set(
    input.assignment.units
      .filter((unit) => unit.key.startsWith("episode:"))
      .map((unit) => Number(unit.key.replace("episode:", "")))
      .filter((number) => Number.isInteger(number))
  );
  const episodes = input.input.isMovie
    ? []
    : input.assignment.units.some((unit) => unit.key === "candidate")
      ? uniqueNumbers([
          ...input.input.missingEpisodes.map((episode) => episode.episodeNumber),
          ...input.input.aheadEpisodes.map((episode) => episode.episodeNumber)
        ])
      : [...assignedEpisodeKeys];
  return transferCandidateToAccount({
    taskId: input.input.taskId,
    subscription: input.input.subscription,
    mediaDetail: input.input.mediaDetail,
    candidate: input.input.candidate,
    account: input.account,
    episodeNumbers: episodes,
    airedEpisodeNumbers: input.input.missingEpisodes.map(
      (episode) => episode.episodeNumber
    ),
    isMovie: input.input.isMovie,
    settings: input.input.settings,
    requiredBytes: input.assignment.units.reduce(
      (sum, unit) => sum + (unit.sizeBytes ?? 0),
      0
    ),
    logger: input.input.logger,
    signal: input.input.signal
  });
}

async function transferCandidateToAccount(input: {
  taskId: number;
  subscription: SubscriptionRow;
  mediaDetail: MetadataMediaDetail | null;
  candidate: CandidateRow;
  account: AccountRow;
  episodeNumbers: number[];
  airedEpisodeNumbers: number[];
  isMovie: boolean;
  settings: AppSettings;
  requiredBytes: number;
  logger: Logger;
  signal: AbortSignal;
}): Promise<TransferResult> {
  return withAccountLock(input.account.id, async () => {
    throwIfTaskCancelled(input.signal);
    const client = createAccountClient(input.account);
    let quota = null;
    try {
      quota = await client.getQuota();
      await query(
        `update cloud_account
         set quota_total = coalesce($2, quota_total), quota_used = coalesce($3, quota_used),
             last_checked_at = now(), status = 'connected'
         where id = $1`,
        [input.account.id, quota.total, quota.used]
      );
    } catch {
      quota = null;
      await input.logger.warning(
        `读取${cloudClientLabel(input.account.cloudClientId)}账号「${
          input.account.display_name
        }」空间失败，已跳过空间预检。`,
        {
        accountId: input.account.id,
        cloudClientId: input.account.cloudClientId
        }
      );
    }
    if (quota?.free !== null && quota?.free !== undefined && input.requiredBytes > 0) {
      if (quota.free < input.requiredBytes) {
        throw new AppError("QUOTA_EXCEEDED", "网盘账号空间不足。", {
          details: { requiredBytes: input.requiredBytes, freeBytes: quota.free }
        });
      }
    }
    throwIfTaskCancelled(input.signal);

    const shareUrl = decryptSecret(input.candidate.share_url_encrypted, getEncryptionKey());
    const password = input.candidate.password_encrypted
      ? decryptSecret(input.candidate.password_encrypted, getEncryptionKey())
      : null;
    throwIfTaskCancelled(input.signal);
    let share: Awaited<ReturnType<CloudDriveAdapter["getShareInfo"]>>;
    try {
      share = await client.getShareInfo(shareUrl, password);
    } catch (error) {
      if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
        await markCloudAccountExpired(input.account.id);
      }
      throw error;
    }
    throwIfTaskCancelled(input.signal);
    if (!input.isMovie) {
      const targetSeason = input.subscription.season_number;
      const shareSeasonScope = parseSeasonScope(share.title);
      if (!seasonScopeAllows(shareSeasonScope, targetSeason)) {
        throw new AppError(
          "CANDIDATE_REJECTED",
          `分享标题标注的季与目标第 ${targetSeason} 季不一致，已跳过。`
        );
      }
    }
    const stagingPath = buildStagingPath({
      libraryRoot: input.settings.libraryRoot,
      inspectionTaskId: input.taskId,
      title: input.subscription.title,
      discriminator: `candidate${input.candidate.id}-account${input.account.id}`
    });
    const targetPath = buildMediaPath({
      libraryRoot: input.settings.libraryRoot,
      directoryPath: input.subscription.custom_directory_path,
      title: input.subscription.title,
      year: input.subscription.year,
      metadataSource: input.subscription.metadata_source,
      externalId: input.subscription.external_id,
      mediaType: input.subscription.media_type,
      seasonNumber: input.subscription.media_type === "tv" ? input.subscription.season_number : null
    });
    const transfer = await queryOne<{ id: number }>(
      `insert into transfer_task (
         inspection_task_id, candidate_id, cloud_account_id, staging_path, target_path,
         status, attempts
       ) values ($1, $2, $3, $4, $5, 'transferring', 1)
       on conflict (inspection_task_id, candidate_id, cloud_account_id) do update set
         staging_path = excluded.staging_path,
         target_path = excluded.target_path,
         status = 'transferring',
         attempts = transfer_task.attempts + 1,
         transferred_file_ids = '{}'::text[],
         error_code = null,
         error_message = null
       returning id`,
      [
        input.taskId,
        input.candidate.id,
        input.account.id,
        stagingPath,
        targetPath
      ]
    );
    if (!transfer) {
      throw new AppError("INTERNAL_ERROR", "转存任务写入失败。");
    }

    let stagingWriteAttempted = false;
    try {
      throwIfTaskCancelled(input.signal);
      await discardStagingPath(client, stagingPath, input.settings.libraryRoot).catch(
        (error) => {
          console.error(
            "Staging reset failed",
            input.account.id,
            stagingPath,
            errorDetails(error)
          );
        }
      );
      const stagingFolderId = await client.ensureFolderPath(stagingPath);
      throwIfTaskCancelled(input.signal);
      const targetFolderId = await client.ensureFolderPath(targetPath);
      throwIfTaskCancelled(input.signal);
      const targetSeason = input.isMovie
        ? null
        : await inspectTargetSeasonFolder({
            client,
            targetFolderId,
            seasonNumber: input.subscription.season_number
          });
      const targetEpisodeNumbers = targetSeason?.episodeNumbers ?? new Set<number>();
      const episodesToTransfer = input.isMovie
        ? input.episodeNumbers
        : input.episodeNumbers.filter(
            (episode) => !targetEpisodeNumbers.has(episode)
          );
      if (!input.isMovie && targetSeason && episodesToTransfer.length === 0) {
        const mediaItemId = await ensureTransferMediaItem({
          subscription: input.subscription,
          mediaDetail: input.mediaDetail,
          logger: input.logger,
          requireDetail: false
        });
        if (mediaItemId !== null) {
          await adoptTargetVideos({
            accountId: input.account.id,
            mediaItemId,
            subscription: input.subscription,
            targetPath,
            files: targetSeason.files,
            episodeNumbers: input.episodeNumbers,
            airedEpisodeNumbers: input.airedEpisodeNumbers,
            logger: input.logger
          });
        }
        await query(
          `update transfer_task
           set status = 'succeeded', transferred_file_ids = '{}'::text[]
           where id = $1`,
          [transfer.id]
        );
        await input.logger.info("目标目录已包含全部待补集，跳过本次转存。", {
          accountId: input.account.id,
          candidateId: input.candidate.id,
          targetEpisodes: targetEpisodeNumbers.size
        });
        return {
          recordedAired: 0,
          recorded: 0,
          stagedFiles: 0,
          targetFiles: targetSeason.files.length
        };
      }
      if (
        !input.isMovie &&
        episodesToTransfer.length < input.episodeNumbers.length
      ) {
        await input.logger.info(
          `目标目录已有 ${
            input.episodeNumbers.length - episodesToTransfer.length
          } 集，本次只转存 ${episodesToTransfer.length} 集。`,
          {
            accountId: input.account.id,
            candidateId: input.candidate.id,
            targetEpisodes: targetEpisodeNumbers.size
          }
        );
      }
      const shareFiles = selectShareFilesForTransfer(share.files, {
        episodeNumbers: episodesToTransfer,
        seasonNumber: input.subscription.season_number,
        isMovie: input.isMovie,
        subtitleLanguages: input.settings.subtitleLanguages
      });
      if (shareFiles.length === 0) {
        throw new AppError(
          "CANDIDATE_REJECTED",
          "分享内容没有符合字幕语言设置的可转存文件。"
        );
      }
      stagingWriteAttempted = true;
      const saved = await client.saveShare({
        share,
        targetFolderId: stagingFolderId,
        files: shareFiles
      });
      throwIfTaskCancelled(input.signal);
      await input.logger.debug("分享文件已保存到临时目录，开始列盘验证。", {
        accountId: input.account.id,
        savedTaskId: saved.taskId,
        requestedFiles: shareFiles.length
      });
      await query("update transfer_task set status = 'verifying' where id = $1", [transfer.id]);
      const stagedFiles = await listAllFilesStable(client, stagingFolderId);
      const files = stagedFiles.filter((file) => !file.isDirectory);
      const videos = files.filter((file) => isVideoFile(file.name));
      const subtitles = files.filter((file) => isSubtitleFile(file.name));
      const moves: Array<{
        episodeNumber: number;
        video: (typeof videos)[number];
        subtitles: Array<(typeof subtitles)[number]>;
      }> = [];
      if (input.isMovie) {
        const video = pickLargestVideo(videos.map((file) => toMediaFile(file)));
        const source = video ? videos.find((file) => file.fid === video.fid) : null;
        if (source) {
          moves.push({
            episodeNumber: 0,
            video: source,
            subtitles: matchSubtitlesForVideo(
              subtitles.map((file) => toMediaFile(file)),
              toMediaFile(source),
              { languages: input.settings.subtitleLanguages }
            )
              .map((subtitle) => subtitles.find((file) => file.fid === subtitle.fid))
              .filter((file): file is (typeof subtitles)[number] => Boolean(file))
          });
        }
      } else {
        const matched = matchVideoFilesToEpisodes(
          videos.map((file) => toMediaFile(file)),
          episodesToTransfer,
          input.subscription.season_number
        );
        for (const [episodeNumber, file] of matched) {
          const source = videos.find((item) => item.fid === file.fid);
          if (source) {
            moves.push({
              episodeNumber,
              video: source,
              subtitles: matchSubtitlesForVideo(
                subtitles.map((item) => toMediaFile(item)),
                toMediaFile(source),
                { languages: input.settings.subtitleLanguages }
              )
                .map((subtitle) => subtitles.find((item) => item.fid === subtitle.fid))
                .filter((file): file is (typeof subtitles)[number] => Boolean(file))
            });
          }
        }
      }
      if (moves.length === 0) {
        throw new AppError(
          "CANDIDATE_REJECTED",
          "分享内容没有匹配到目标电影或剧集。"
        );
      }

      for (const move of moves) {
        await client.moveFiles(
          [move.video.fid, ...move.subtitles.map((file) => file.fid)],
          targetFolderId
        );
      }
      await input.logger.info(
        `${cloudClientLabel(input.account.cloudClientId)}账号「${
          input.account.display_name
        }」已移动 ${moves.length} 个视频到正式目录，开始验证。`,
        {
          accountId: input.account.id,
          videos: moves.length,
          subtitles: moves.reduce((sum, move) => sum + move.subtitles.length, 0)
        }
      );

      const targetFiles = await listAllFilesEventually(
        client,
        targetFolderId,
        moves.map((move) => toMediaFile(move.video))
      );

      const hasVerifiedVideo = moves.some((move) =>
        Boolean(
          targetFiles.find((file) => file.fid === move.video.fid) ??
            targetFiles.find(
              (file) => file.name === move.video.name && file.size === move.video.size
            )
        )
      );
      if (hasVerifiedVideo) {
        await ensureTransferMediaItem({
          subscription: input.subscription,
          mediaDetail: input.mediaDetail,
          logger: input.logger,
          requireDetail: true
        });
      }

      const airedEpisodeNumbers = new Set(input.airedEpisodeNumbers);
      let recorded = 0;
      let recordedAired = 0;
      const transferredFileIds = new Set<string>();
      for (const move of moves) {
        const actual =
          targetFiles.find((file) => file.fid === move.video.fid) ??
          targetFiles.find(
            (file) => file.name === move.video.name && file.size === move.video.size
          );
        if (!actual) {
          continue;
        }
        const mediaItemId = input.subscription.media_item_id;
        if (mediaItemId === null) {
          continue;
        }
        transferredFileIds.add(actual.fid);
        for (const subtitle of move.subtitles) {
          const actualSubtitle =
            targetFiles.find(
              (file) => !file.isDirectory && file.fid === subtitle.fid
            ) ??
            targetFiles.find(
              (file) =>
                !file.isDirectory &&
                file.name === subtitle.name &&
                file.size === subtitle.size
            );
          if (actualSubtitle) {
            transferredFileIds.add(actualSubtitle.fid);
          }
        }
        await query(
          `update transfer_task
           set transferred_file_ids = $2
           where id = $1`,
          [transfer.id, [...transferredFileIds]]
        );
        const cloudFile = await queryOne<{ id: number }>(
          `insert into cloud_file (
             cloud_account_id, remote_file_id, remote_path, media_item_id,
             season_number, episode_number, size, state
           ) values ($1, $2, $3, $4, $5, $6, $7, 'present')
           on conflict (cloud_account_id, remote_file_id) do update set
             remote_path = excluded.remote_path,
             media_item_id = excluded.media_item_id,
             season_number = excluded.season_number,
             episode_number = excluded.episode_number,
             size = excluded.size,
             state = 'present'
           returning id`,
          [
            input.account.id,
            actual.fid,
            `${targetPath}/${actual.name}`,
            mediaItemId,
            input.isMovie ? 0 : input.subscription.season_number,
            input.isMovie ? 0 : move.episodeNumber,
            actual.size
          ]
        );
        if (!cloudFile) {
          continue;
        }
        const coverageState =
          input.isMovie || airedEpisodeNumbers.has(move.episodeNumber)
            ? "ingested"
            : "ahead";
        const coverage = await queryOne<{ id: number }>(
          `insert into coverage_record (
             metadata_source, external_id, media_item_id,
             media_type, season_number, episode_number,
             cloud_account_id, cloud_file_id, state, verified_at
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
           on conflict (metadata_source, media_type, external_id, season_number, episode_number)
           do update set
             cloud_account_id = excluded.cloud_account_id,
             cloud_file_id = excluded.cloud_file_id,
             state = excluded.state,
             verified_at = now()
           where not (
             coverage_record.state = 'ingested' and excluded.state = 'ahead'
           )
           returning id`,
          [
            input.subscription.metadata_source,
            input.subscription.external_id,
            mediaItemId,
            input.subscription.media_type,
            input.isMovie ? 0 : input.subscription.season_number,
            input.isMovie ? 0 : move.episodeNumber,
            input.account.id,
            cloudFile.id,
            coverageState
          ]
        );
        recorded += 1;
        if (!coverage && coverageState === "ahead") {
          continue;
        }
        if (input.isMovie || airedEpisodeNumbers.has(move.episodeNumber)) {
          recordedAired += 1;
        }
      }
      if (recorded === 0) {
        throw new AppError("CLOUD_CLIENT_UPSTREAM_ERROR", "文件已移动，但目标目录验证失败。");
      }
      if (!input.isMovie && input.subscription.media_item_id !== null) {
        await adoptTargetVideos({
          accountId: input.account.id,
          mediaItemId: input.subscription.media_item_id,
          subscription: input.subscription,
          targetPath,
          files: targetFiles,
          episodeNumbers: input.episodeNumbers,
          airedEpisodeNumbers: input.airedEpisodeNumbers,
          skipFileIds: transferredFileIds,
          logger: input.logger
        });
      }
      await query(
        `update transfer_task
         set status = 'succeeded', remote_task_id = $2, transferred_file_ids = $3
         where id = $1`,
        [transfer.id, saved.taskId, [...transferredFileIds]]
      );
      if (stagingPath !== targetPath) {
        await discardStagingPath(client, stagingPath, input.settings.libraryRoot).catch(
          () => undefined
        );
      }
      await input.logger.info(
        `${cloudClientLabel(input.account.cloudClientId)}账号「${
          input.account.display_name
        }」转存验证完成，写入 ${recorded} 个文件，其中 ${recordedAired} 个已播内容。`,
        {
          accountId: input.account.id,
          recorded,
          recordedAired,
          stagedFiles: files.length,
          targetFiles: targetFiles.length
        }
      );
      return {
        recordedAired,
        recorded,
        stagedFiles: files.length,
        targetFiles: targetFiles.length
      };
    } catch (error) {
      if (input.signal.aborted || isTaskCancelledError(error)) {
        await query(
          `update transfer_task
           set status = 'cancelled', error_code = 'TASK_CANCELLED',
               error_message = '任务已由用户停止。'
           where id = $1 and status in ('pending', 'transferring', 'verifying', 'retry_wait')`,
          [transfer.id]
        ).catch(() => undefined);
        await discardStagingPath(client, stagingPath, input.settings.libraryRoot).catch(
          () => undefined
        );
        await input.logger.info("转存已停止，临时文件已清理。", {
          accountId: input.account.id,
          candidateId: input.candidate.id
        });
        throw taskCancelledError();
      }
      const appError = isAppError(error)
        ? error
        : new AppError(
            "CLOUD_CLIENT_UPSTREAM_ERROR",
            `${cloudClientLabel(input.account.cloudClientId)}转存失败。`,
            { cause: error }
          );
      await query(
        `update transfer_task
         set status = $2, error_code = $3, error_message = $4
         where id = $1`,
        [transfer.id, appError.retryable ? "retry_wait" : "failed", appError.code, appError.message]
      );
      if (appError.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
        await markCloudAccountExpired(input.account.id);
      }
      const preserveStaging =
        stagingWriteAttempted &&
        appError.retryable &&
        appError.code !== "CANDIDATE_REJECTED" &&
        appError.code !== "SHARE_INVALID";
      if (preserveStaging) {
        await input.logger.warning(
          "转存结果未确认，已保留临时目录，等待重试核对。",
          {
            accountId: input.account.id,
            candidateId: input.candidate.id,
            stagingPath
          }
        );
      } else {
        await discardStagingPath(client, stagingPath, input.settings.libraryRoot).catch(
          () => undefined
        );
      }
      if (
        appError.code === "CANDIDATE_REJECTED" ||
        appError.code === "SHARE_INVALID" ||
        appError.code === "QUOTA_EXCEEDED" ||
        appError.code === "NO_COMPATIBLE_CLOUD_ACCOUNT" ||
        appError.code === "CLOUD_CLIENT_NOT_SUPPORTED" ||
        isAccountFailoverError(appError)
      ) {
        await input.logger.warning(
          `${cloudClientLabel(input.account.cloudClientId)}账号「${
            input.account.display_name
          }」本次转存未成功（${appError.code}），已回退并继续处理其他候选。`,
          {
            accountId: input.account.id,
            candidateId: input.candidate.id,
            error: errorDetails(appError)
          }
        );
      } else {
        await input.logger.error(
          `${cloudClientLabel(input.account.cloudClientId)}账号「${
            input.account.display_name
          }」转存过程中发生无法处理的错误。`,
          {
            accountId: input.account.id,
            candidateId: input.candidate.id,
            error: errorDetails(appError)
          }
        );
      }
      throw appError;
    }
  });
}

async function markCandidateFailed(
  candidate: CandidateRow,
  deadLink: boolean,
  logger?: Logger
): Promise<void> {
  await query("update candidate set status = $2 where id = $1", [
    candidate.id,
    deadLink ? "expired" : "rejected"
  ]);
  if (!deadLink) {
    return;
  }
  const hash = hashValue(decryptSecret(candidate.share_url_encrypted, getEncryptionKey()));
  await query(
    `insert into dead_link (cloud_client_id, url_hash, first_seen, last_seen, fail_count, status)
     values ($1, $2, now(), now(), 1, 'dead')
     on conflict (cloud_client_id, url_hash) do update set
       last_seen = now(),
       fail_count = dead_link.fail_count + 1,
       status = 'dead'`,
    [candidate.cloudClientId, hash]
  );
  await logger?.warning("检测到分享已失效，已记录死链并跳过该候选。", {
    candidateId: candidate.id,
    cloudClientId: candidate.cloudClientId
  });
}

async function loadSubscription(subscriptionId: number): Promise<SubscriptionRow | null> {
  return queryOne<SubscriptionRow>(
    `select s.id, s.metadata_source, s.external_id,
            s.media_type, s.season_number, s.title, s.year, s.status,
            s.target_cloud_account_id, s.drive_order,
            mi.id as media_item_id, mi.original_title,
            mi.metadata_status, mi.release_date::text as release_date,
            coalesce(mi.custom_directory_path, '') as custom_directory_path
     from subscription s
     left join media_item mi
       on mi.metadata_source = s.metadata_source
      and mi.external_id = s.external_id
      and mi.media_type = s.media_type
     where s.id = $1`,
    [subscriptionId]
  );
}

export async function loadAccounts(): Promise<AccountRow[]> {
  const result = await query<AccountRow>(
    `select ca.id, ca.cloud_client_id as "cloudClientId",
            coalesce(pi.enabled, false) as client_enabled,
            ca.credential_type, ca.display_name, ca.status,
            ca.quota_total, ca.quota_used, ca.credential_encrypted
     from cloud_account ca
     left join plugin_installation pi on pi.plugin_id = ca.cloud_client_id
     where ca.status in ('connected', 'expired')
     order by ca.created_at, ca.id`
  );
  return result.rows.filter((account) => account.status === "connected");
}

export function createAccountClient(
  account: Pick<AccountRow, "id" | "cloudClientId">
): CloudDriveAdapter {
  return createWebCloudDriveClient({
    capabilityId: account.cloudClientId,
    accountId: account.id
  });
}

interface ReconcileSeasonFilesResult {
  folderFound: boolean;
  presentFiles: number;
  removedFiles: number;
  touched: Set<string>;
}

interface ReconcileLibraryCoreResult {
  accountsScanned: number;
  foldersScanned: number;
  missingFolders: number;
  presentFiles: number;
  removedFiles: number;
  coverageUpdated: number;
  coverageRemoved: number;
  failed: number;
}

export interface ReconcileLibraryResult extends ReconcileLibraryCoreResult {
  taskId: number;
}

export async function reconcileLibraryMedia(
  identity: MediaIdentity
): Promise<ReconcileLibraryResult> {
  await loadCloudClientDefinitions();
  const media = await queryOne<LibraryMediaRow>(
    `select mi.id, mi.metadata_source, mi.external_id,
            mi.media_type, mi.title, mi.original_title, mi.year,
            coalesce(mi.custom_directory_path, '未分类') as custom_directory_path
     from media_item mi
     where mi.metadata_source = $1 and mi.external_id = $2
       and mi.media_type = $3`,
    [identity.metadataSource, identity.externalId, identity.mediaType]
  );
  if (!media) {
    throw new AppError("MEDIA_NOT_FOUND", "媒体库中没有该作品。");
  }
  const task = await queryOne<{ id: number }>(
    `insert into reconcile_task (
       media_item_id, metadata_source, external_id,
       media_type, title, status, started_at
     ) values ($1, $2, $3, $4, $5, 'running', now())
     returning id`,
    [
      media.id,
      media.metadata_source,
      media.external_id,
      media.media_type,
      media.title
    ]
  );
  if (!task) {
    throw new AppError("INTERNAL_ERROR", "核对任务创建失败。");
  }
  const controller = new AbortController();
  const signal = controller.signal;
  registerTaskController("reconcile", task.id, controller);
  const logger = createTaskLogger("reconcile", task.id);
  try {
    const result = await reconcileLibraryMediaCore(
      media,
      logger,
      signal
    );
    const status =
      result.failed === 0
        ? "succeeded"
        : result.accountsScanned > 0
          ? "partial_failed"
          : "failed";
    if (!(await finishReconcileTask(task.id, status, result))) {
      throw taskCancelledError();
    }
    const details = { ...result };
    if (status === "succeeded") {
      await logger.info("核对任务完成。", details);
    } else if (status === "partial_failed") {
      await logger.warning("核对任务完成，但部分网盘账号失败。", details);
    } else {
      await logger.error("核对任务失败，没有成功核对任何网盘账号。", details);
    }
    return { taskId: task.id, ...result };
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await query(
        `update reconcile_task
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status = 'running'`,
        [task.id]
      ).catch((updateError) => {
        console.error(
          "Reconcile cancellation state update failed",
          task.id,
          errorDetails(updateError)
        );
      });
      await logger.info("核对任务已停止。");
      throw taskCancelledError();
    }
    try {
      await query(
        `update reconcile_task
         set status = 'failed', finished_at = now(), error_code = $2, error_message = $3
         where id = $1 and status = 'running'`,
        [
          task.id,
          isAppError(error) ? error.code : "INTERNAL_ERROR",
          isAppError(error) ? error.message : "核对任务执行失败。"
        ]
      );
    } catch (updateError) {
      console.error(
        "Reconcile task failure state update failed",
        task.id,
        errorDetails(updateError)
      );
    }
    const failure = errorDetails(error);
    if (isAppError(error) && error.code !== "INTERNAL_ERROR") {
      await logger.warning("核对任务失败。", failure);
    } else {
      await logger.error("核对任务发生无法处理的错误。", failure);
    }
    throw error;
  } finally {
    releaseTaskController("reconcile", task.id, controller);
  }
}

async function reconcileLibraryMediaCore(
  media: LibraryMediaRow,
  logger: Logger,
  signal: AbortSignal
): Promise<ReconcileLibraryCoreResult> {
  throwIfTaskCancelled(signal);
  const [settings, allAccounts] = await Promise.all([
    getSettings(),
    loadAccounts()
  ]);
  const accounts = allAccounts.filter((account) => account.client_enabled);
  if (accounts.length === 0) {
    throw new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有已连接的网盘账号。");
  }
  const mediaType = media.media_type;
  const seasonNumbers =
    mediaType === "movie" ? [0] : await loadReorganizeSeasonNumbers(media);
  const episodes =
    mediaType === "tv"
      ? (
          await query<EpisodeDbRow>(
            `select season_number, episode_number, title, air_date, runtime
             from episode
             where metadata_source = $1 and external_id = $2
             order by season_number, episode_number`,
            [media.metadata_source, media.external_id]
          )
        ).rows
      : [];
  const episodesBySeason = new Map<number, EpisodeDbRow[]>();
  for (const episode of episodes) {
    const list = episodesBySeason.get(episode.season_number) ?? [];
    list.push(episode);
    episodesBySeason.set(episode.season_number, list);
  }
  await logger.info(`开始核对《${media.title}》的网盘实际文件。`, {
    mediaType: media.media_type,
    accounts: accounts.length,
    seasons: seasonNumbers
  });
  throwIfTaskCancelled(signal);
  if (seasonNumbers.length === 0) {
    await logger.warning("没有找到可核对的季目录。");
    return {
      accountsScanned: 0,
      foldersScanned: 0,
      missingFolders: 0,
      presentFiles: 0,
      removedFiles: 0,
      coverageUpdated: 0,
      coverageRemoved: 0,
      failed: 0
    };
  }

  return withMediaReorganizeLock(media.id, async () => {
    throwIfTaskCancelled(signal);
    const result: ReconcileLibraryCoreResult = {
      accountsScanned: 0,
      foldersScanned: 0,
      missingFolders: 0,
      presentFiles: 0,
      removedFiles: 0,
      coverageUpdated: 0,
      coverageRemoved: 0,
      failed: 0
    };
    const touched = new Set<string>();

    for (const account of accounts) {
      throwIfTaskCancelled(signal);
      let client: CloudDriveAdapter;
      try {
        client = createAccountClient(account);
      } catch (error) {
        result.failed += 1;
        console.error(
          "Reconcile credential could not be decrypted",
          account.id,
          errorDetails(error)
        );
        await logger.warning("网盘账号凭据无法解密，已跳过该账号。", {
          accountId: account.id,
          cloudClientId: account.cloudClientId,
          error: errorDetails(error)
        });
        continue;
      }

      try {
        await withAccountLock(account.id, async () => {
          throwIfTaskCancelled(signal);
          result.accountsScanned += 1;
          await logger.info(
            `开始核对${cloudClientLabel(account.cloudClientId)}账号「${account.display_name}」。`,
            {
              accountId: account.id,
              seasons: seasonNumbers
            }
          );
          for (const seasonNumber of seasonNumbers) {
            throwIfTaskCancelled(signal);
            const subscription = createLibrarySubscription(media, seasonNumber);
            const targetPath = mediaPathForSubscription(
              subscription,
              settings.libraryRoot
            );
            const seasonEpisodes = episodesBySeason.get(seasonNumber) ?? [];
            const seasonResult = await reconcileSeasonFiles({
              client,
              account,
              subscription,
              seasonEpisodes,
              targetPath,
              logger,
              signal
            });
            if (!seasonResult.folderFound) {
              result.missingFolders += 1;
              result.removedFiles += seasonResult.removedFiles;
              await logger.warning("未找到目标季目录，已删除该目录下失效的文件记录。", {
                accountId: account.id,
                seasonNumber,
                targetPath,
                removedFiles: seasonResult.removedFiles
              });
              for (const key of seasonResult.touched) {
                touched.add(key);
              }
              continue;
            }
            result.foldersScanned += 1;
            result.presentFiles += seasonResult.presentFiles;
            result.removedFiles += seasonResult.removedFiles;
            for (const key of seasonResult.touched) {
              touched.add(key);
            }
            await logger.info(`第 ${seasonNumber} 季核对完成。`, {
              accountId: account.id,
              targetPath,
              presentFiles: seasonResult.presentFiles,
              removedFiles: seasonResult.removedFiles
            });
          }
        });
        if (settings.strmEnabled) {
          try {
            await generateStrmForMediaAccount(
              media.id,
              account.id,
              settings,
              logger
            );
          } catch (error) {
            await logger.warning("STRM 文件更新失败，已保留核对结果。", {
              accountId: account.id,
              error: errorDetails(error)
            });
          }
        }
      } catch (error) {
        if (signal.aborted || isTaskCancelledError(error)) {
          throw taskCancelledError();
        }
        result.failed += 1;
        if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
          await markCloudAccountExpired(account.id);
        }
        console.error(
          "Library reconcile account failed",
          media.id,
          account.id,
          errorDetails(error)
        );
        await logger.warning("该网盘账号核对失败，已继续处理其他账号。", {
          accountId: account.id,
          cloudClientId: account.cloudClientId,
          error: errorDetails(error)
        });
      }
    }

    throwIfTaskCancelled(signal);
    let anyPresent = false;
    for (const key of touched) {
      throwIfTaskCancelled(signal);
      const [seasonNumber, episodeNumber] = key.split(":").map(Number);
      if (
        seasonNumber === undefined ||
        episodeNumber === undefined ||
        !Number.isInteger(seasonNumber) ||
        !Number.isInteger(episodeNumber)
      ) {
        continue;
      }
      const present = await queryOne<{ id: number; cloud_account_id: number }>(
        `select id, cloud_account_id from cloud_file
         where media_item_id = $1 and season_number = $2 and episode_number = $3
           and state = 'present'
         order by id
         limit 1`,
        [media.id, seasonNumber, episodeNumber]
      );
      if (!present) {
        const deleted = await query(
          `delete from coverage_record
           where metadata_source = $1 and external_id = $2
             and media_type = $3
             and season_number = $4 and episode_number = $5`,
          [
            media.metadata_source,
            media.external_id,
            media.media_type,
            seasonNumber,
            episodeNumber
          ]
        );
        if (deleted.rowCount) {
          result.coverageRemoved += 1;
        }
        continue;
      }
      anyPresent = true;
      const episode = episodesBySeason
        .get(seasonNumber)
        ?.find((item) => item.episode_number === episodeNumber);
      const state =
        media.media_type === "movie" || isAired(episode?.air_date ?? null)
          ? "ingested"
          : "ahead";
      await query(
        `insert into coverage_record (
           metadata_source, external_id, media_item_id,
           media_type, season_number, episode_number,
           cloud_account_id, cloud_file_id, state, verified_at
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         on conflict (metadata_source, media_type, external_id, season_number, episode_number)
         do update set
           cloud_account_id = excluded.cloud_account_id,
           cloud_file_id = excluded.cloud_file_id,
           state = excluded.state,
           verified_at = now()`,
        [
          media.metadata_source,
          media.external_id,
          media.id,
          media.media_type,
          seasonNumber,
          episodeNumber,
          present.cloud_account_id,
          present.id,
          state
        ]
      );
      result.coverageUpdated += 1;
    }
    if (anyPresent) {
      await markMediaAvailable(media.id);
    }
    await logger.info("媒体库扫描与覆盖校正完成。", result);
    return result;
  });
}

async function finishReconcileTask(
  taskId: number,
  status: "succeeded" | "partial_failed" | "failed",
  result: ReconcileLibraryCoreResult
): Promise<boolean> {
  const updated = await query(
    `update reconcile_task
     set status = $2, accounts_scanned = $3, folders_scanned = $4,
         missing_folders = $5, present_files = $6, coverage_updated = $7,
         coverage_removed = $8, failed_count = $9, removed_files = $10,
         finished_at = now(),
         error_code = case when $2 = 'failed' then 'RECONCILE_FAILED' else null end,
         error_message = case when $2 = 'failed'
           then '核对任务没有成功扫描任何网盘账号。' else null end
     where id = $1 and status = 'running'`,
    [
      taskId,
      status,
      result.accountsScanned,
      result.foldersScanned,
      result.missingFolders,
      result.presentFiles,
      result.coverageUpdated,
      result.coverageRemoved,
      result.failed,
      result.removedFiles
    ]
  );
  if (!updated.rowCount) {
    return false;
  }
  const task = await queryOne<{ title: string }>(
    "select title from reconcile_task where id = $1",
    [taskId]
  );
  const severity =
    status === "succeeded"
      ? "info"
      : status === "partial_failed"
        ? "warning"
        : "error";
  const title =
    status === "succeeded"
      ? "核对任务完成"
      : status === "partial_failed"
        ? "核对任务部分失败"
        : "核对任务失败";
  await emitNotification({
    code: "reconcile.finished",
    severity,
    title,
    body: `《${task?.title ?? "媒体作品"}》核对 ${result.accountsScanned} 个账号，发现 ${result.presentFiles} 个视频，删除 ${result.removedFiles} 条失效记录，更新 ${result.coverageUpdated} 条覆盖${result.failed > 0 ? `，${result.failed} 个账号失败` : ""}。`,
    linkPath: `/tasks/reconcile/${taskId}`,
    dedupeKey: `reconcile:${taskId}:${status}`,
    metadata: { ...result, status }
  });
  return true;
}

export function createLibrarySubscription(
  media: LibraryMediaRow,
  seasonNumber: number
): SubscriptionRow {
  return {
    id: 0,
    metadata_source: media.metadata_source,
    external_id: media.external_id,
    media_type: media.media_type,
    season_number: seasonNumber,
    title: media.title,
    year: media.year,
    status: "active",
    target_cloud_account_id: null,
    drive_order: null,
    original_title: media.original_title,
    metadata_status: "",
    release_date: null,
    media_item_id: media.id,
    custom_directory_path: media.custom_directory_path
  };
}

async function reconcileSeasonFiles(input: {
  client: CloudDriveAdapter;
  account: AccountRow;
  subscription: SubscriptionRow;
  seasonEpisodes: EpisodeDbRow[];
  targetPath: string;
  logger: Logger;
  signal?: AbortSignal;
}): Promise<ReconcileSeasonFilesResult> {
  throwIfTaskCancelled(input.signal);
  const seasonNumber =
    input.subscription.media_type === "movie" ? 0 : input.subscription.season_number;
  const touched = new Set<string>();
  const folderId = await input.client.resolveFolderPath(input.targetPath);
  throwIfTaskCancelled(input.signal);

  if (!folderId) {
    const removedIds = await query<{ id: number }>(
      `select id from cloud_file
       where cloud_account_id = $1 and media_item_id = $2
         and season_number = $3`,
      [input.account.id, input.subscription.media_item_id, seasonNumber]
    );
    await deleteStrmFilesQuietly(
      removedIds.rows.map((row) => row.id),
      input.logger
    );
    const removed = await withTransaction(async (client) => {
      const params = [
        input.account.id,
        input.subscription.media_item_id,
        seasonNumber
      ];
      await client.query(
        `delete from coverage_record
         where cloud_file_id in (
           select id from cloud_file
           where cloud_account_id = $1 and media_item_id = $2
             and season_number = $3
         )`,
        params
      );
      return client.query<{ episode_number: number }>(
        `delete from cloud_file
         where cloud_account_id = $1 and media_item_id = $2
           and season_number = $3
         returning episode_number`,
        params
      );
    });
    for (const row of removed.rows) {
      touched.add(`${seasonNumber}:${row.episode_number}`);
    }
    return {
      folderFound: false,
      presentFiles: 0,
      removedFiles: removed.rowCount ?? 0,
      touched
    };
  }

  const files = (await input.client.listAllFiles(folderId)).filter(
    (file) => !file.isDirectory
  );
  throwIfTaskCancelled(input.signal);
  const videos = files.filter((file) => isVideoFile(file.name));
  const knownEpisodes = new Map(
    input.seasonEpisodes.map((episode) => [episode.episode_number, episode])
  );
  const selected: Array<{ file: CloudFile; episodeNumber: number }> = [];
  if (input.subscription.media_type === "movie") {
    const largest = pickLargestVideo(videos.map((file) => toMediaFile(file)));
    const file = largest ? videos.find((item) => item.fid === largest.fid) : null;
    if (file) {
      selected.push({ file, episodeNumber: 0 });
    }
  } else {
    for (const file of videos) {
      const parsed = parseEpisodeFromFileName(file.name);
      if (!parsed) {
        continue;
      }
      if (!fileMatchesSeason(file, input.subscription.season_number)) {
        continue;
      }
      if (!knownEpisodes.has(parsed.episodeNumber)) {
        continue;
      }
      selected.push({ file, episodeNumber: parsed.episodeNumber });
    }
  }

  const existingFileIds = files.map((file) => file.fid);
  for (const item of selected) {
    throwIfTaskCancelled(input.signal);
    await query(
      `insert into cloud_file (
         cloud_account_id, remote_file_id, remote_path, media_item_id,
         season_number, episode_number, size, state
       ) values ($1, $2, $3, $4, $5, $6, $7, 'present')
       on conflict (cloud_account_id, remote_file_id) do update set
         remote_path = excluded.remote_path,
         media_item_id = excluded.media_item_id,
         season_number = excluded.season_number,
         episode_number = excluded.episode_number,
         size = excluded.size,
         state = 'present'`,
      [
        input.account.id,
        item.file.fid,
        `${input.targetPath}/${item.file.path ?? item.file.name}`,
        input.subscription.media_item_id,
        seasonNumber,
        item.episodeNumber,
        item.file.size
      ]
    );
    touched.add(`${seasonNumber}:${item.episodeNumber}`);
  }

  throwIfTaskCancelled(input.signal);
  const removedIds = (
    await query<{ id: number }>(
      `select id from cloud_file
       where cloud_account_id = $1 and media_item_id = $2
         and season_number = $3
         and not (remote_file_id = any($4::text[]))`,
      [
        input.account.id,
        input.subscription.media_item_id,
        seasonNumber,
        existingFileIds
      ]
    )
  ).rows;
  await deleteStrmFilesQuietly(
    removedIds.map((row) => row.id),
    input.logger
  );
  const removed = await withTransaction(async (client) => {
    const params = [
      input.account.id,
      input.subscription.media_item_id,
      seasonNumber,
      existingFileIds
    ];
    await client.query(
      `delete from coverage_record
       where cloud_file_id in (
         select id from cloud_file
         where cloud_account_id = $1 and media_item_id = $2
           and season_number = $3
           and not (remote_file_id = any($4::text[]))
       )`,
      params
    );
    return client.query<{ episode_number: number }>(
      `delete from cloud_file
       where cloud_account_id = $1 and media_item_id = $2
         and season_number = $3
         and not (remote_file_id = any($4::text[]))
       returning episode_number`,
      params
    );
  });
  for (const row of removed.rows) {
    touched.add(`${seasonNumber}:${row.episode_number}`);
  }
  return {
    folderFound: true,
    presentFiles: selected.length,
    removedFiles: removed.rowCount ?? 0,
    touched
  };
}

export interface RenamePassResult {
  renamedVideos: number;
  renamedSubtitles: number;
  failed: number;
}

async function normalizeSubscriptionNames(
  subscription: SubscriptionRow,
  settings: AppSettings,
  logger: Logger,
  signal: AbortSignal,
  fileIdsByAccount: Map<number, Set<string>>
): Promise<void> {
  throwIfTaskCancelled(signal);
  const accounts = await loadAccounts();
  if (accounts.length === 0 || fileIdsByAccount.size === 0) {
    return;
  }
  const targetPath = mediaPathForSubscription(subscription, settings.libraryRoot);
  for (const account of accounts) {
    throwIfTaskCancelled(signal);
    const fileIds = fileIdsByAccount.get(account.id);
    if (!fileIds || fileIds.size === 0) {
      continue;
    }
    try {
      await withAccountLock(account.id, async () => {
        throwIfTaskCancelled(signal);
        const client = createAccountClient(account);
        const targetFolderId = await client.resolveFolderPath(targetPath);
        if (!targetFolderId) {
          return;
        }
        const result = await normalizeTargetDirectoryNames({
          client,
          accountId: account.id,
          subscription,
          targetPath,
          targetFolderId,
          settings,
          logger,
          signal,
          fileIds
        });
        if (result.failed > 0) {
          console.warn("Library rename pass had failures", account.id, targetPath, result);
          await logger.warning("统一改名存在失败项，已保留成功改名结果。", {
            accountId: account.id,
            targetPath,
            ...result
          });
        }
      });
    } catch (error) {
      if (signal?.aborted || isTaskCancelledError(error)) {
        throw taskCancelledError();
      }
      if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
        await markCloudAccountExpired(account.id);
      }
      console.error("Library rename pass skipped for account", account.id, errorDetails(error));
      await logger.warning("某个网盘账号的统一改名已跳过。", {
        accountId: account.id,
        error: errorDetails(error)
      });
    }
  }
}

export async function normalizeTargetDirectoryNames(input: {
  client: CloudDriveAdapter;
  accountId: number;
  subscription: SubscriptionRow;
  targetPath: string;
  targetFolderId: string;
  settings: AppSettings;
  logger?: Logger;
  signal?: AbortSignal;
  fileIds?: Set<string>;
  allMovies?: boolean;
}): Promise<RenamePassResult> {
  throwIfTaskCancelled(input.signal);
  const allFiles = (await input.client.listFiles(input.targetFolderId)).filter(
    (file) => !file.isDirectory
  );
  const scopedFileIds = input.fileIds;
  const files = scopedFileIds
    ? allFiles.filter((file) => scopedFileIds.has(file.fid))
    : allFiles;
  throwIfTaskCancelled(input.signal);
  const videos = files.filter((file) => isVideoFile(file.name));
  const subtitles = files.filter((file) => isSubtitleFile(file.name));
  const result: RenamePassResult = {
    renamedVideos: 0,
    renamedSubtitles: 0,
    failed: 0
  };
  if (videos.length === 0) {
    return result;
  }

  const knownEpisodes =
    input.subscription.media_type === "movie"
      ? null
      : await loadKnownEpisodeNumbers(input.subscription);
  const candidates: Array<{ video: CloudFile; episodeNumber: number }> = [];
  if (input.subscription.media_type === "movie") {
    if (input.allMovies) {
      for (const video of videos) {
        candidates.push({ video, episodeNumber: 0 });
      }
    } else {
      const largest = pickLargestVideo(videos.map((file) => toMediaFile(file)));
      const video = largest ? videos.find((file) => file.fid === largest.fid) : null;
      if (video) {
        candidates.push({ video, episodeNumber: 0 });
      }
    }
  } else {
    for (const video of videos) {
      const parsed = parseEpisodeFromFileName(video.name);
      if (!parsed) {
        continue;
      }
      if (!fileMatchesSeason(video, input.subscription.season_number)) {
        continue;
      }
      if (knownEpisodes && !knownEpisodes.has(parsed.episodeNumber)) {
        continue;
      }
      candidates.push({ video, episodeNumber: parsed.episodeNumber });
    }
  }

  const usedNames = new Set(allFiles.map((file) => file.name));
  const finalVideoNames = new Map<string, string>();
  for (const candidate of candidates) {
    throwIfTaskCancelled(input.signal);
    const desiredName = desiredVideoFileName({
      settings: input.settings,
      subscription: input.subscription,
      file: candidate.video,
      episodeNumber: candidate.episodeNumber,
      isMovie: input.subscription.media_type === "movie"
    });
    if (!desiredName) {
      finalVideoNames.set(candidate.video.fid, candidate.video.name);
      continue;
    }
    const namesWithoutSelf = new Set(usedNames);
    namesWithoutSelf.delete(candidate.video.name);
    const targetName = uniqueFileName(desiredName, namesWithoutSelf);
    if (targetName === candidate.video.name) {
      finalVideoNames.set(candidate.video.fid, candidate.video.name);
      continue;
    }
    try {
      await input.client.renameFile(candidate.video.fid, targetName);
    } catch (error) {
      if (input.signal?.aborted || isTaskCancelledError(error)) {
        throw taskCancelledError();
      }
      result.failed += 1;
      finalVideoNames.set(candidate.video.fid, candidate.video.name);
      console.error(
        "Video rename failed",
        input.accountId,
        candidate.video.fid,
        errorDetails(error)
      );
      await input.logger?.warning("视频改名失败，已继续处理其他文件。", {
        accountId: input.accountId,
        fileId: candidate.video.fid,
        error: errorDetails(error)
      });
      continue;
    }
    usedNames.delete(candidate.video.name);
    usedNames.add(targetName);
    finalVideoNames.set(candidate.video.fid, targetName);
    result.renamedVideos += 1;
    await query(
      `update cloud_file
       set remote_path = $3
       where cloud_account_id = $1 and remote_file_id = $2`,
      [input.accountId, candidate.video.fid, `${input.targetPath}/${targetName}`]
    ).catch((error) => {
      console.error(
        "Renamed file path update failed",
        input.accountId,
        candidate.video.fid,
        errorDetails(error)
      );
      void input.logger?.warning("视频已改名，但本地文件路径更新失败。", {
        accountId: input.accountId,
        fileId: candidate.video.fid,
        error: errorDetails(error)
      });
    });
  }

  const renamedSubtitleIds = new Set<string>();
  for (const candidate of candidates) {
    throwIfTaskCancelled(input.signal);
    const finalVideoName = finalVideoNames.get(candidate.video.fid);
    if (!finalVideoName) {
      continue;
    }
    const matched = matchSubtitlesForVideo(
      subtitles.map((file) => toMediaFile(file)),
      toMediaFile(candidate.video),
      { languages: input.settings.subtitleLanguages }
    );
    for (const subtitle of matched) {
      throwIfTaskCancelled(input.signal);
      if (renamedSubtitleIds.has(subtitle.fid)) {
        continue;
      }
      const actual = subtitles.find((file) => file.fid === subtitle.fid);
      if (!actual) {
        continue;
      }
      const language = detectSubtitleLanguage(actual.name);
      const subtitleExtension = actual.name.slice(actual.name.lastIndexOf("."));
      const videoDot = finalVideoName.lastIndexOf(".");
      const videoStem = videoDot > 0 ? finalVideoName.slice(0, videoDot) : finalVideoName;
      const desiredName = replaceFileExtension(
        `${videoStem}.${language ?? "und"}`,
        subtitleExtension
      );
      const namesWithoutSelf = new Set(usedNames);
      namesWithoutSelf.delete(actual.name);
      const targetName = uniqueFileName(desiredName, namesWithoutSelf);
      if (targetName === actual.name) {
        renamedSubtitleIds.add(actual.fid);
        continue;
      }
      try {
        await input.client.renameFile(actual.fid, targetName);
      } catch (error) {
        if (input.signal?.aborted || isTaskCancelledError(error)) {
          throw taskCancelledError();
        }
        result.failed += 1;
        console.error(
          "Subtitle rename failed",
          input.accountId,
          actual.fid,
          errorDetails(error)
        );
        await input.logger?.warning("字幕改名失败，已继续处理其他文件。", {
          accountId: input.accountId,
          fileId: actual.fid,
          error: errorDetails(error)
        });
        continue;
      }
      usedNames.delete(actual.name);
      usedNames.add(targetName);
      renamedSubtitleIds.add(actual.fid);
      result.renamedSubtitles += 1;
    }
  }
  return result;
}

export interface LibraryMediaRow {
  id: number;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  title: string;
  original_title: string | null;
  year: number | null;
  custom_directory_path: string;
}

export interface ReorganizeLibraryResult {
  taskId: number;
  accountsScanned: number;
  foldersScanned: number;
  missingFolders: number;
  renamedVideos: number;
  renamedSubtitles: number;
  failed: number;
}

interface SingleMediaFileRow {
  id: number;
  cloud_account_id: number;
  remote_file_id: string;
  remote_path: string;
  media_item_id: number;
  season_number: number;
  episode_number: number;
  state: "present" | "missing" | "deleted";
  cloudClientId: CloudClientId;
  account_status: "connected" | "expired" | "disabled";
  credential_encrypted: string;
  metadata_source: string;
  external_id: string;
  media_type: MediaType;
  title: string;
  original_title: string | null;
  year: number | null;
  custom_directory_path: string;
}

export interface ReorganizeMediaFileResult extends ReorganizeLibraryResult {
  previousName: string;
  fileName: string;
  renamed: boolean;
}

export async function reorganizeMediaFile(
  cloudFileId: number
): Promise<ReorganizeMediaFileResult> {
  await loadCloudClientDefinitions();
  if (!Number.isInteger(cloudFileId) || cloudFileId <= 0) {
    throw new AppError("VALIDATION_ERROR", "媒体文件编号不合法。");
  }
  const file = await queryOne<SingleMediaFileRow>(
    `select pf.id, pf.cloud_account_id, pf.remote_file_id, pf.remote_path,
            pf.media_item_id, pf.season_number, pf.episode_number, pf.state,
            pa.cloud_client_id as "cloudClientId", pa.status as account_status, pa.credential_encrypted,
            mi.metadata_source, mi.external_id, mi.media_type, mi.title,
            mi.original_title, mi.year,
            coalesce(mi.custom_directory_path, '未分类') as custom_directory_path
     from cloud_file pf
     join cloud_account pa on pa.id = pf.cloud_account_id
     join media_item mi on mi.id = pf.media_item_id
     where pf.id = $1`,
    [cloudFileId]
  );
  if (!file) {
    throw new AppError("MEDIA_FILE_NOT_FOUND", "媒体整理记录不存在。");
  }
  if (file.state !== "present") {
    throw new AppError("MEDIA_FILE_MISSING", "该文件当前不是可用状态，无法整理。");
  }
  if (file.account_status !== "connected") {
    throw new AppError("CLOUD_CLIENT_AUTH_EXPIRED", "网盘账号未连接，请先重新登录。");
  }
  if (!(await isCloudClientEnabled(file.cloudClientId))) {
    throw new AppError("CLOUD_CLIENT_DISABLED", "该网盘客户端已禁用。");
  }
  if (file.media_type === "tv" && file.episode_number <= 0) {
    throw new AppError("VALIDATION_ERROR", "该文件缺少集数信息，无法整理。");
  }

  const task = await queryOne<{ id: number }>(
    `insert into organize_task (
       media_item_id, metadata_source, external_id,
       media_type, title, status, started_at
     ) values ($1, $2, $3, $4, $5, 'running', now())
     returning id`,
    [
      file.media_item_id,
      file.metadata_source,
      file.external_id,
      file.media_type,
      file.title
    ]
  );
  if (!task) {
    throw new AppError("INTERNAL_ERROR", "整理任务创建失败。");
  }

  const controller = new AbortController();
  const signal = controller.signal;
  registerTaskController("organize", task.id, controller);
  const logger = createTaskLogger("organize", task.id);
  try {
    await assertOrganizeTaskActive(task.id, signal);
    await logger.info(`开始整理《${file.title}》的单个文件。`, {
      cloudFileId: file.id,
      accountId: file.cloud_account_id,
      remotePath: file.remote_path
    });
    const settings = await getSettings();
    const client = createAccountClient({
      id: file.cloud_account_id,
      cloudClientId: file.cloudClientId
    });
    const subscription: SubscriptionRow = {
      id: 0,
      metadata_source: file.metadata_source,
      external_id: file.external_id,
      media_type: file.media_type,
      season_number: file.season_number,
      title: file.title,
      year: file.year,
      status: "active",
      target_cloud_account_id: null,
      drive_order: null,
      original_title: file.original_title,
      metadata_status: "",
      release_date: null,
      media_item_id: file.media_item_id,
      custom_directory_path: file.custom_directory_path
    };

    return await withMediaReorganizeLock(file.media_item_id, async () =>
      withAccountLock(file.cloud_account_id, async () => {
        await assertOrganizeTaskActive(task.id, signal);
        const parentPath = remoteParentPath(file.remote_path);
        const folderId = await client.resolveFolderPath(parentPath);
        if (!folderId) {
          await query("update cloud_file set state = 'missing' where id = $1", [
            file.id
          ]);
          throw new AppError("MEDIA_FILE_MISSING", "网盘目录不存在，无法整理该文件。");
        }
        const siblings = (await client.listFiles(folderId)).filter(
          (item) => !item.isDirectory
        );
        const current = siblings.find((item) => item.fid === file.remote_file_id);
        if (!current) {
          await query("update cloud_file set state = 'missing' where id = $1", [
            file.id
          ]);
          throw new AppError("MEDIA_FILE_MISSING", "网盘中找不到该文件。");
        }

        const desiredName = desiredVideoFileName({
          settings,
          subscription,
          file: current,
          episodeNumber: file.media_type === "movie" ? 0 : file.episode_number,
          isMovie: file.media_type === "movie"
        });
        if (!desiredName) {
          throw new AppError("VALIDATION_ERROR", "当前命名规则没有生成有效文件名。");
        }
        const usedNames = new Set(
          siblings
            .filter((item) => item.fid !== current.fid)
            .map((item) => item.name)
        );
        const targetName = uniqueFileName(desiredName, usedNames);
        const renamed = targetName !== current.name;
        if (renamed) {
          await client.renameFile(current.fid, targetName);
        }
        await query(
          `update cloud_file
           set remote_path = $2, size = $3, state = 'present'
           where id = $1`,
          [file.id, joinRemotePath(parentPath, targetName), current.size]
        );

        if (settings.strmEnabled) {
          try {
            await generateStrmForCloudFiles([file.id], {
              settings,
              logger,
              signal
            });
          } catch (error) {
            await logger.warning("STRM 文件更新失败，已保留改名结果。", {
              cloudFileId: file.id,
              error: errorDetails(error)
            });
          }
        }

        const result: ReorganizeMediaFileResult = {
          taskId: task.id,
          accountsScanned: 1,
          foldersScanned: 1,
          missingFolders: 0,
          renamedVideos: renamed ? 1 : 0,
          renamedSubtitles: 0,
          failed: 0,
          previousName: current.name,
          fileName: targetName,
          renamed
        };
        if (!(await finishOrganizeTask(task.id, "succeeded", result))) {
          throw taskCancelledError();
        }
        await logger.info("单文件整理完成。", {
          cloudFileId: file.id,
          previousName: current.name,
          fileName: targetName,
          renamed
        });
        return result;
      })
    );
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await query(
        `update organize_task
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status = 'running'`,
        [task.id]
      ).catch((updateError) => {
        console.error(
          "Organize cancellation state update failed",
          task.id,
          errorDetails(updateError)
        );
      });
      await logger.info("整理任务已停止。");
      throw taskCancelledError();
    }
    await query(
      `update organize_task
       set status = 'failed', finished_at = now(), error_code = $2, error_message = $3
       where id = $1 and status = 'running'`,
      [
        task.id,
        isAppError(error) ? error.code : "INTERNAL_ERROR",
        isAppError(error) ? error.message : "单文件整理失败。"
      ]
    ).catch((updateError) => {
      console.error(
        "Organize task failure state update failed",
        task.id,
        errorDetails(updateError)
      );
    });
    const failure = errorDetails(error);
    if (isAppError(error) && error.code !== "INTERNAL_ERROR") {
      await logger.warning("单文件整理失败。", failure);
    } else {
      await logger.error("单文件整理发生无法处理的错误。", failure);
    }
    throw error;
  } finally {
    releaseTaskController("organize", task.id, controller);
  }
}

export async function reorganizeLibraryMedia(
  identity: MediaIdentity
): Promise<ReorganizeLibraryResult> {
  await loadCloudClientDefinitions();
  if (identity.mediaType !== "tv") {
    throw new AppError("VALIDATION_ERROR", "仅剧集支持重新整理。");
  }
  const media = await queryOne<LibraryMediaRow>(
    `select mi.id, mi.metadata_source, mi.external_id,
            mi.media_type, mi.title, mi.original_title, mi.year,
            coalesce(mi.custom_directory_path, '未分类') as custom_directory_path
     from media_item mi
     where mi.metadata_source = $1 and mi.external_id = $2
       and mi.media_type = $3`,
    [identity.metadataSource, identity.externalId, identity.mediaType]
  );
  if (!media) {
    throw new AppError("MEDIA_NOT_FOUND", "媒体库中没有该作品。");
  }
  const task = await queryOne<{ id: number }>(
    `insert into organize_task (
       media_item_id, metadata_source, external_id,
       media_type, title, status, started_at
     ) values ($1, $2, $3, $4, $5, 'running', now())
     returning id`,
    [
      media.id,
      media.metadata_source,
      media.external_id,
      media.media_type,
      media.title
    ]
  );
  if (!task) {
    throw new AppError("INTERNAL_ERROR", "整理任务创建失败。");
  }
  const controller = new AbortController();
  const signal = controller.signal;
  registerTaskController("organize", task.id, controller);
  const logger = createTaskLogger("organize", task.id);
  const emptyResult = (): ReorganizeLibraryResult => ({
    taskId: task.id,
    accountsScanned: 0,
    foldersScanned: 0,
    missingFolders: 0,
    renamedVideos: 0,
    renamedSubtitles: 0,
    failed: 0
  });
  try {
    await assertOrganizeTaskActive(task.id, signal);
    await logger.info(`开始整理《${media.title}》。`, {
      metadataSource: media.metadata_source,
      externalId: media.external_id,
      mediaType: media.media_type
    });
    const [settings, seasonNumbers] = await Promise.all([
      getSettings(),
      loadReorganizeSeasonNumbers(media)
    ]);
    throwIfTaskCancelled(signal);
    if (seasonNumbers.length === 0) {
      const result = emptyResult();
      if (!(await finishOrganizeTask(task.id, "succeeded", result))) {
        throw taskCancelledError();
      }
      await logger.warning("没有找到可整理的季目录，未执行改名。");
      return result;
    }
    const accounts = (await loadAccounts()).filter(
      (account) => account.client_enabled
    );
    if (accounts.length === 0) {
      throw new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有已连接的网盘账号。");
    }
    await logger.info(
      `将扫描 ${accounts.length} 个网盘账号、${seasonNumbers.length} 个季目录。`,
      {
        accounts: accounts.map((account) => ({
          id: account.id,
          cloudClientId: account.cloudClientId,
          displayName: account.display_name
        })),
        seasons: seasonNumbers
      }
    );
    throwIfTaskCancelled(signal);
    return await withMediaReorganizeLock(media.id, async () => {
      const result: ReorganizeLibraryResult = {
        taskId: task.id,
      accountsScanned: 0,
      foldersScanned: 0,
      missingFolders: 0,
      renamedVideos: 0,
      renamedSubtitles: 0,
      failed: 0
    };

      for (const account of accounts) {
        throwIfTaskCancelled(signal);
        let client: CloudDriveAdapter;
        try {
          client = createAccountClient(account);
        } catch (error) {
          result.failed += 1;
          console.error(
            "Reorganize credential could not be decrypted",
            account.id,
            errorDetails(error)
          );
          await logger.warning("网盘账号凭据无法解密，已跳过该账号。", {
            accountId: account.id,
            cloudClientId: account.cloudClientId,
            error: errorDetails(error)
          });
          continue;
        }

        try {
          await withAccountLock(account.id, async () => {
            throwIfTaskCancelled(signal);
            result.accountsScanned += 1;
            await logger.info(`开始扫描${cloudClientLabel(account.cloudClientId)}账号「${account.display_name}」。`, {
              accountId: account.id,
              seasons: seasonNumbers
            });
            for (const seasonNumber of seasonNumbers) {
              throwIfTaskCancelled(signal);
              const subscription: SubscriptionRow = {
                id: 0,
                metadata_source: media.metadata_source,
                external_id: media.external_id,
                media_type: media.media_type,
                season_number: seasonNumber,
                title: media.title,
                year: media.year,
                status: "active",
                target_cloud_account_id: null,
                drive_order: null,
                original_title: media.original_title,
                metadata_status: "",
                release_date: null,
                media_item_id: media.id,
                custom_directory_path: media.custom_directory_path
              };
              const targetPath = mediaPathForSubscription(
                subscription,
                settings.libraryRoot
              );
              const targetFolderId = await client.resolveFolderPath(targetPath);
              if (!targetFolderId) {
                result.missingFolders += 1;
                await logger.warning("未找到目标季目录，已跳过。", {
                  accountId: account.id,
                  seasonNumber,
                  targetPath
                });
                continue;
              }
              result.foldersScanned += 1;
              const pass = await normalizeTargetDirectoryNames({
                client,
                accountId: account.id,
                subscription,
                targetPath,
                targetFolderId,
                settings,
                logger,
                signal
              });
              result.renamedVideos += pass.renamedVideos;
              result.renamedSubtitles += pass.renamedSubtitles;
              result.failed += pass.failed;
              await logger.info(`第 ${seasonNumber} 季整理完成。`, {
                accountId: account.id,
                targetPath,
                ...pass
              });
            }
            if (settings.strmEnabled) {
              try {
                await generateStrmForMediaAccount(
                  media.id,
                  account.id,
                  settings,
                  logger
                );
              } catch (error) {
                await logger.warning("STRM 文件更新失败，已保留改名结果。", {
                  accountId: account.id,
                  error: errorDetails(error)
                });
              }
            }
          });
        } catch (error) {
          if (signal.aborted || isTaskCancelledError(error)) {
            throw taskCancelledError();
          }
          result.failed += 1;
          if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
            await markCloudAccountExpired(account.id);
          }
          console.error(
            "Reorganize media account failed",
            media.id,
            account.id,
            errorDetails(error)
          );
          await logger.warning("该网盘账号整理失败，已继续处理其他账号。", {
            accountId: account.id,
            cloudClientId: account.cloudClientId,
            error: errorDetails(error)
          });
        }
      }

      throwIfTaskCancelled(signal);
      const finalStatus =
        result.failed === 0
          ? "succeeded"
          : result.foldersScanned > 0
            ? "partial_failed"
            : "failed";
      if (!(await finishOrganizeTask(task.id, finalStatus, result))) {
        throw taskCancelledError();
      }
      const details = {
        accountsScanned: result.accountsScanned,
        foldersScanned: result.foldersScanned,
        missingFolders: result.missingFolders,
        renamedVideos: result.renamedVideos,
        renamedSubtitles: result.renamedSubtitles,
        failed: result.failed
      };
      if (finalStatus === "succeeded") {
        await logger.info("整理任务完成。", details);
      } else if (finalStatus === "partial_failed") {
        await logger.warning("整理任务完成，但部分目录或文件失败。", details);
      } else {
        await logger.error("整理任务失败，没有完成任何目录整理。", details);
      }
      return result;
    });
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await query(
        `update organize_task
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where id = $1 and status = 'running'`,
        [task.id]
      ).catch((updateError) => {
        console.error(
          "Organize cancellation state update failed",
          task.id,
          errorDetails(updateError)
        );
      });
      await logger.info("整理任务已停止。");
      throw taskCancelledError();
    }
    try {
      await query(
        `update organize_task
         set status = 'failed', finished_at = now(), error_code = $2, error_message = $3
         where id = $1 and status = 'running'`,
        [
          task.id,
          isAppError(error) ? error.code : "INTERNAL_ERROR",
          isAppError(error) ? error.message : "整理任务执行失败。"
        ]
      );
    } catch (updateError) {
      console.error(
        "Organize task failure state update failed",
        task.id,
        errorDetails(updateError)
      );
    }
    const failure = errorDetails(error);
    if (isAppError(error) && error.code !== "INTERNAL_ERROR") {
      await logger.warning("整理任务失败。", failure);
    } else {
      await logger.error("整理任务发生无法处理的错误。", failure);
    }
    throw error;
  } finally {
    releaseTaskController("organize", task.id, controller);
  }
}

async function finishOrganizeTask(
  taskId: number,
  status: "succeeded" | "partial_failed" | "failed",
  result: Omit<ReorganizeLibraryResult, "taskId">
): Promise<boolean> {
  const updated = await query(
    `update organize_task
     set status = $2, accounts_scanned = $3, folders_scanned = $4,
         missing_folders = $5, renamed_videos = $6, renamed_subtitles = $7,
         failed_count = $8, finished_at = now(),
         error_code = case when $2 = 'failed' then 'PARTIAL_FAILURE' else null end,
         error_message = case when $2 = 'failed' then '整理任务未能完成任何目录。' else null end
     where id = $1 and status = 'running'`,
    [
      taskId,
      status,
      result.accountsScanned,
      result.foldersScanned,
      result.missingFolders,
      result.renamedVideos,
      result.renamedSubtitles,
      result.failed
    ]
  );
  if (!updated.rowCount) {
    return false;
  }
  const task = await queryOne<{ title: string }>(
    "select title from organize_task where id = $1",
    [taskId]
  );
  const renamed = result.renamedVideos + result.renamedSubtitles;
  const severity =
    status === "succeeded"
      ? "info"
      : status === "partial_failed"
        ? "warning"
        : "error";
  const title =
    status === "succeeded"
      ? "整理任务完成"
      : status === "partial_failed"
        ? "整理任务部分失败"
        : "整理任务失败";
  await emitNotification({
    code: "organize.finished",
    severity,
    title,
    body: `《${task?.title ?? "媒体作品"}》整理 ${result.foldersScanned} 个目录，改名 ${renamed} 项${result.failed > 0 ? `，${result.failed} 项失败` : ""}。`,
    linkPath: `/tasks/organize/${taskId}`,
    dedupeKey: `organize:${taskId}:${status}`,
    metadata: { ...result, status }
  });
  return true;
}

function remoteParentPath(remotePath: string): string {
  const normalized = remotePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const separator = normalized.lastIndexOf("/");
  return separator >= 0 ? normalized.slice(0, separator) : "";
}

function joinRemotePath(parentPath: string, fileName: string): string {
  return parentPath ? `${parentPath}/${fileName}` : fileName;
}

export async function loadReorganizeSeasonNumbers(
  media: Pick<
    LibraryMediaRow,
    "id" | "metadata_source" | "external_id" | "media_type"
  >
): Promise<number[]> {
  const rows = await query<{ season_number: number }>(
    `select season_number
     from (
       select season_number from episode
       where metadata_source = $1 and external_id = $2 and season_number > 0
       union
       select season_number from coverage_record
       where metadata_source = $1 and external_id = $2
         and media_type = 'tv' and season_number > 0
       union
       select season_number from subscription
       where metadata_source = $1 and external_id = $2
         and media_type = 'tv' and season_number > 0
       union
       select season_number from cloud_file
       where media_item_id = $3 and season_number > 0
     ) seasons
     order by season_number`,
    [media.metadata_source, media.external_id, media.id]
  );
  return rows.rows.map((row) => row.season_number);
}

export async function loadKnownEpisodeNumbers(
  subscription: SubscriptionRow
): Promise<Set<number>> {
  const rows = await query<{ episode_number: number }>(
    `select episode_number from episode
     where metadata_source = $1 and external_id = $2 and season_number = $3
     union
     select episode_number from coverage_record
     where metadata_source = $1 and external_id = $2
       and media_type = $4 and season_number = $3
     union
     select episode_number from cloud_file
     where media_item_id = $5 and season_number = $3`,
    [
      subscription.metadata_source,
      subscription.external_id,
      subscription.season_number,
      subscription.media_type,
      subscription.media_item_id
    ]
  );
  return new Set(rows.rows.map((row) => row.episode_number));
}

export function mediaPathForSubscription(
  subscription: SubscriptionRow,
  libraryRoot: string
): string {
  return buildMediaPath({
    libraryRoot,
    directoryPath: subscription.custom_directory_path,
    title: subscription.title,
    year: subscription.year,
    metadataSource: subscription.metadata_source,
    externalId: subscription.external_id,
    mediaType: subscription.media_type,
    seasonNumber:
      subscription.media_type === "tv" ? subscription.season_number : null
  });
}

async function loadCoverage(
  identity: Pick<MediaIdentity, "metadataSource" | "externalId">,
  mediaType: MediaType
): Promise<CoverageEntry[]> {
  const result = await query<CoverageRow>(
    `select season_number, episode_number, state
     from coverage_record
     where metadata_source = $1 and external_id = $2 and media_type = $3`,
    [identity.metadataSource, identity.externalId, mediaType]
  );
  return result.rows.map((row) => ({
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
    state: row.state
  }));
}

async function maybeCompleteSeries(
  subscription: SubscriptionRow,
  allEpisodes: EpisodeDbRow[],
  coverage: CoverageEntry[]
): Promise<void> {
  if (
    subscriptionShouldComplete({
      mediaType: "tv",
      releaseDate: subscription.release_date,
      metadataStatus: subscription.metadata_status,
      episodes: allEpisodes.map((episode) => ({
        seasonNumber: episode.season_number,
        episodeNumber: episode.episode_number,
        airDate: episode.air_date
      })),
      coverage,
      seasonNumber: subscription.season_number
    })
  ) {
    await completeSubscription(subscription.id);
  }
}

async function completeSubscription(subscriptionId: number): Promise<void> {
  const subscription =
    await canonicalSubscriptionService.completeSubscription(subscriptionId);
  if (!subscription) {
    return;
  }
  const scope =
    subscription.mediaType === "tv"
      ? `第 ${subscription.seasonNumber} 季`
      : "";
  await emitNotification({
    code: "subscription.completed",
    title: "订阅完成",
    body: `《${subscription.title}》${scope}已全部入库，订阅已完成。`,
    linkPath: "/subscriptions",
    dedupeKey: `subscription:${subscriptionId}:completed`,
    metadata: {
      subscriptionId,
      mediaType: subscription.mediaType,
      seasonNumber: subscription.seasonNumber
    }
  });
}

export async function markMediaAvailable(mediaItemId: number): Promise<void> {
  await query("update media_item set status = 'available' where id = $1", [mediaItemId]);
}

async function updateTaskSucceeded(taskId: number, status: "succeeded" | "skipped"): Promise<void> {
  await query(
    `update inspection_task
     set status = $2, next_attempt_at = null, error_code = null, error_message = null
     where id = $1 and status = 'running'`,
    [taskId, status]
  );
}

function toSnapshot(account: AccountRow): CloudAccountSnapshot {
  return {
    id: account.id,
    cloudClientId: account.cloudClientId,
    displayName: account.display_name,
    status: account.status,
    quotaTotal: account.quota_total,
    quotaUsed: account.quota_used
  };
}

function toDriveOrderAccount(account: AccountRow) {
  return {
    id: account.id,
    cloudClientId: account.cloudClientId,
    displayName: account.display_name
  };
}

type CloudClientCounts = Partial<Record<CloudClientId, number>>;

const ACCOUNT_FAILOVER_CODES = new Set([
  "CLOUD_CLIENT_AUTH_EXPIRED",
  "CLOUD_CLIENT_UPSTREAM_ERROR",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED"
]);

const CLOUD_CLIENT_CASCADE_CODES = new Set([
  ...ACCOUNT_FAILOVER_CODES,
  "NO_COMPATIBLE_CLOUD_ACCOUNT",
  "CLOUD_CLIENT_NOT_SUPPORTED",
  "SEARCH_TIMEOUT",
  "SEARCH_UPSTREAM_ERROR",
  "SEARCH_INVALID_RESPONSE"
]);

function isAccountFailoverError(error: unknown): boolean {
  return isAppError(error) && ACCOUNT_FAILOVER_CODES.has(error.code);
}

function isCloudClientCascadeError(error: unknown): error is AppError {
  return isAppError(error) && CLOUD_CLIENT_CASCADE_CODES.has(error.code);
}

function countCandidatesByCloudClient(
  candidates: Array<{ cloudClientId: CloudClientId }>
): CloudClientCounts {
  const counts: CloudClientCounts = {};
  for (const candidate of candidates) {
    counts[candidate.cloudClientId] = (counts[candidate.cloudClientId] ?? 0) + 1;
  }
  return counts;
}

function formatCloudClientCounts(counts: CloudClientCounts): string {
  const entries = (Object.entries(counts) as Array<[CloudClientId, number]>)
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1]);
  return entries.length > 0
    ? entries.map(([cloudClientId, count]) => `${cloudClientLabel(cloudClientId)} ${count}`).join("、")
    : "无";
}

function formatAccountCloudClients(accounts: AccountRow[]): string {
  const groups = new Map<CloudClientId, number>();
  for (const account of accounts) {
    groups.set(account.cloudClientId, (groups.get(account.cloudClientId) ?? 0) + 1);
  }
  return [...groups.entries()]
    .map(([cloudClientId, count]) => `${cloudClientLabel(cloudClientId)} ${count} 个账号`)
    .join("、");
}

function toMediaFile(file: {
  fid: string;
  name: string;
  size: number;
  path?: string;
}): MediaFile {
  return { fid: file.fid, name: file.name, size: file.size, path: file.path };
}

function toAgentCandidateView(candidate: CandidateRow): AgentCandidateView {
  return {
    id: candidate.id,
    title: candidate.title,
    sizeBytes: candidate.size,
    episodeRange: candidate.episode_range
  };
}

function desiredVideoFileName(input: {
  settings: AppSettings;
  subscription: SubscriptionRow;
  file: CloudFile;
  episodeNumber: number;
  isMovie: boolean;
}): string | null {
  const dot = input.file.name.lastIndexOf(".");
  const extension = dot >= 0 ? input.file.name.slice(dot).toLowerCase() : "";
  const metadata = parseVideoNameMetadata(input.file.name);
  const titleEn =
    input.subscription.original_title &&
    input.subscription.original_title.trim() !== input.subscription.title.trim()
      ? input.subscription.original_title
      : null;
  const namingParts = input.isMovie
    ? input.settings.movieNamingParts
    : input.settings.namingParts;
  const rendered = buildNamingStem(
    namingParts,
    {
      titleZh: input.subscription.title,
      titleEn,
      year: input.subscription.year,
      seasonNumber: input.isMovie ? null : input.subscription.season_number,
      episodeNumber: input.isMovie ? null : input.episodeNumber,
      episodePadding: input.settings.episodePadding,
      episodePaddingFields: input.settings.episodePaddingFields,
      resolution: metadata.resolution,
      source: metadata.source,
      videoCodec: metadata.videoCodec,
      audioCodec: metadata.audioCodec
    }
  );
  if (!rendered) {
    return null;
  }
  return `${sanitizePathName(rendered)}${extension}`;
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values.filter((value) => Number.isInteger(value)))].sort(
    (left, right) => left - right
  );
}

function mergeTransferResult(target: TransferResult, source: TransferResult): void {
  target.recordedAired += source.recordedAired;
  target.recorded += source.recorded;
  target.stagedFiles += source.stagedFiles;
  target.targetFiles += source.targetFiles;
}

async function cleanupOrphanStaging(settings: AppSettings): Promise<void> {
  const accounts = (await loadAccounts()).filter(
    (account) => account.client_enabled
  );
  if (accounts.length === 0) {
    return;
  }
  const stagingRoot = buildDrivevisionRootPath(settings.libraryRoot);
  const retentionMs = 24 * 60 * 60 * 1000;
  for (const account of accounts) {
    try {
      await withAccountLock(account.id, async () => {
        const client = createAccountClient(account);
        const baseId = await client.resolveFolderPath(stagingRoot);
        if (!baseId) {
          return;
        }
        const active = await query<{ staging_path: string }>(
          `select t.staging_path from transfer_task t
           join inspection_task it on it.id = t.inspection_task_id
           where t.cloud_account_id = $1
             and t.status in ('pending', 'transferring', 'verifying', 'retry_wait')
             and it.status in ('pending', 'running', 'retry_wait')
             and t.staging_path like $2`,
          [account.id, `${stagingRoot}/%`]
        );
        const activePaths = active.rows.map((row) => row.staging_path);
        const folders = (await client.listFiles(baseId)).filter(
          (file) => file.isDirectory
        );
        for (const folder of folders.slice(0, 50)) {
          if (folder.name.startsWith("staging-")) {
            await cleanupOrphanStagingFolder({
              client,
              folder,
              folderPath: `${stagingRoot}/${folder.name}`,
              activePaths,
              retentionMs
            });
          }
        }
        await cleanupEmptyDrivevisionRoot(client, settings.libraryRoot);
      });
    } catch (error) {
      if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
        await markCloudAccountExpired(account.id);
      }
      console.error("Staging cleanup skipped for account", account.id, errorDetails(error));
    }
  }
}

async function cleanupOrphanStagingFolder(input: {
  client: CloudDriveAdapter;
  folder: CloudFile;
  folderPath: string;
  activePaths: string[];
  retentionMs: number;
}): Promise<void> {
  if (
    input.activePaths.some(
      (path) =>
        path === input.folderPath || path.startsWith(`${input.folderPath}/`)
    )
  ) {
    return;
  }
  const updatedAtMs =
    input.folder.updatedAt > 10_000_000_000
      ? input.folder.updatedAt
      : input.folder.updatedAt * 1000;
  if (!updatedAtMs || Date.now() - updatedAtMs < input.retentionMs) {
    return;
  }
  await deleteQuarkFolder(input.client, input.folder.fid);
}

async function cleanupTaskStaging(
  taskId: number,
  libraryRoot: string,
  transferStatus: "failed" | "cancelled" = "failed"
): Promise<void> {
  const rows = await query<{
    cloud_account_id: number;
    cloudClientId: CloudClientId;
    credential_type: "cookie" | "token" | "sson";
    staging_path: string;
    credential_encrypted: string;
  }>(
    `select distinct t.cloud_account_id, a.cloud_client_id as "cloudClientId", a.credential_type,
            t.staging_path, a.credential_encrypted
     from transfer_task t
     join cloud_account a on a.id = t.cloud_account_id
     where t.inspection_task_id = $1`,
    [taskId]
  );
  const byAccount = new Map<
    number,
    { row: (typeof rows.rows)[number]; paths: string[] }
  >();
  for (const row of rows.rows) {
    const group = byAccount.get(row.cloud_account_id) ?? {
      row,
      paths: []
    };
    group.paths.push(row.staging_path);
    byAccount.set(row.cloud_account_id, group);
  }
  for (const group of byAccount.values()) {
    try {
      await withAccountLock(group.row.cloud_account_id, async () => {
        const client = createAccountClient({
          id: group.row.cloud_account_id,
          cloudClientId: group.row.cloudClientId
        });
        for (const stagingPath of group.paths) {
          await discardStagingPath(client, stagingPath, libraryRoot);
        }
        await cleanupEmptyDrivevisionRoot(client, libraryRoot);
      });
    } catch (error) {
      console.error(
        "Task staging cleanup failed",
        taskId,
        group.row.cloud_account_id,
        errorDetails(error)
      );
    }
  }
  await query(
    `update transfer_task
     set status = $2,
         error_message = coalesce(error_message, '任务结束时清理未完成的转存。')
     where inspection_task_id = $1
       and status in ('pending', 'transferring', 'verifying', 'retry_wait')`,
    [taskId, transferStatus]
  );
}

async function discardStagingPath(
  client: CloudDriveAdapter,
  stagingPath: string,
  libraryRoot: string
): Promise<void> {
  const stagingRoot = buildDrivevisionRootPath(libraryRoot);
  const taskStagingPath = stagingPath.endsWith(`/${STAGING_TRANSFER_FOLDER}`)
    ? stagingPath.slice(0, -(STAGING_TRANSFER_FOLDER.length + 1))
    : stagingPath;
  if (!taskStagingPath.startsWith(`${stagingRoot}/`)) {
    return;
  }
  const folderId = await client.resolveFolderPath(taskStagingPath);
  if (!folderId) {
    await cleanupEmptyDrivevisionRoot(client, libraryRoot).catch(() => undefined);
    return;
  }
  await deleteQuarkFolder(client, folderId);
  await cleanupEmptyDrivevisionRoot(client, libraryRoot).catch(() => undefined);
}

async function deleteQuarkFolder(client: CloudDriveAdapter, folderId: string): Promise<void> {
  const children = await client.listAllFiles(folderId);
  if (children.length > 0) {
    await client.deleteFiles(
      children
        .sort((left, right) => (right.path?.length ?? 0) - (left.path?.length ?? 0))
        .map((file) => file.fid),
      Object.fromEntries(
        children.map((file) => [file.fid, file.isDirectory])
      )
    );
  }
  await client.deleteFiles([folderId], { [folderId]: true });
}

async function cleanupEmptyDrivevisionRoot(
  client: CloudDriveAdapter,
  libraryRoot: string
): Promise<void> {
  const rootPath = buildDrivevisionRootPath(libraryRoot);
  const rootId = await client.resolveFolderPath(rootPath);
  if (!rootId) {
    return;
  }
  const remaining = await client.listFiles(rootId);
  if (remaining.length === 0) {
    await client.deleteFiles([rootId], { [rootId]: true });
  }
}

export async function withAccountLock<T>(accountId: number, callback: () => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  const lockId = ACCOUNT_LOCK_BASE + accountId;
  try {
    await client.query("select pg_advisory_lock($1)", [lockId]);
    return await callback();
  } finally {
    await client.query("select pg_advisory_unlock($1)", [lockId]).catch(() => undefined);
    client.release();
  }
}

export async function withMediaReorganizeLock<T>(
  mediaItemId: number,
  callback: () => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  const lockId = MEDIA_REORGANIZE_LOCK_BASE + mediaItemId;
  let locked = false;
  try {
    const result = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock($1) as locked",
      [lockId]
    );
    locked = result.rows[0]?.locked === true;
    if (!locked) {
      throw new AppError("REORGANIZE_IN_PROGRESS", "该作品正在整理或核对，请稍后重试。", {
        retryable: true
      });
    }
    return await callback();
  } finally {
    if (locked) {
      await client
        .query("select pg_advisory_unlock($1)", [lockId])
        .catch(() => undefined);
    }
    client.release();
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

async function sleepUntil(target: Date, signal?: AbortSignal): Promise<void> {
  while (true) {
    throwIfTaskCancelled(signal);
    const remaining = target.getTime() - Date.now();
    if (remaining <= 0) {
      return;
    }
    await sleep(Math.min(remaining, 30_000), signal);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(taskCancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(taskCancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
