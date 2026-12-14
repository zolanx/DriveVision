import "server-only";
import {
  AppError,
  detectSubtitleLanguage,
  isAired,
  isAppError,
  isSubtitleFile,
  isVideoFile,
  maintenanceEpisodeNumber,
  maintenanceStatusFromStats,
  maintenanceWorkStatus,
  parseEpisodeFromFileName,
  pickPreferredCandidate,
  sourcePreferenceRank,
  subtitleBelongsToVideo,
  subtitleLanguageAllowed,
  type CloudDriveAdapter,
  type CloudFile,
  type DriveOrder,
  type MediaType
} from "@drivevision/core";
import { query, queryOne, withTransaction } from "./db.server";
import { readGlobalDriveOrder } from "./drive-order.server";
import { createTaskLogger, errorDetails, type Logger } from "./logger.server";
import { loadCloudClientDefinitions } from "./cloud-client-registry.server";
import { getSettings, type AppSettings } from "./settings.server";
import { emitNotification } from "./notifications.server";
import { generateStrmForCloudFiles } from "./strm.server";
import { markCloudAccountExpired } from "./cloud-accounts.server";
import {
  createAccountClient,
  createLibrarySubscription,
  deleteStrmFilesQuietly,
  generateStrmForMediaAccount,
  isTaskCancelledError,
  loadAccounts,
  loadReorganizeSeasonNumbers,
  mediaPathForSubscription,
  normalizeTargetDirectoryNames,
  registerTaskController,
  releaseTaskController,
  taskCancelledError,
  throwIfTaskCancelled,
  withAccountLock,
  withMediaReorganizeLock,
  type AccountRow,
  type LibraryMediaRow
} from "./inspection.server";

export const MEDIA_STEP_KINDS = [
  "scan",
  "cleanup",
  "dedupe",
  "rename"
] as const;

export type MediaStepKind = (typeof MEDIA_STEP_KINDS)[number];
export type MediaTaskKind = "work" | MediaStepKind;
export type MediaTaskStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial_failed"
  | "failed"
  | "cancelled";

export interface MediaMaintenanceStats {
  accountsScanned: number;
  foldersScanned: number;
  missingFolders: number;
  failed: number;
  filesFound: number;
  filesAdded: number;
  coverageUpdated: number;
  coverageRemoved: number;
  removedFiles: number;
  groupsScanned: number;
  duplicateGroups: number;
  deletedVideos: number;
  deletedSubtitles: number;
  freedBytes: number;
  registeredFiles: number;
  renamedVideos: number;
  renamedSubtitles: number;
}

export interface MediaWorkStats {
  selectedSteps: number;
  succeededSteps: number;
  failedSteps: number;
  cancelledSteps: number;
  steps: Partial<Record<MediaStepKind, MediaMaintenanceStats>>;
}

export interface MediaStepResult {
  taskId: number;
  status: MediaTaskStatus;
  stats: MediaMaintenanceStats;
}

export interface MediaWorkStepView {
  id: number;
  kind: MediaStepKind;
  status: MediaTaskStatus;
  summary: string;
  stats: MediaMaintenanceStats;
}

export interface MediaWorkResult {
  taskId: number;
  status: MediaTaskStatus;
  stats: MediaWorkStats;
  steps: MediaWorkStepView[];
}

interface MaintenanceIdentity {
  metadataSource: string;
  externalId: string;
  mediaType: MediaType;
}

interface MaintenanceContext {
  media: LibraryMediaRow;
  settings: AppSettings;
  accounts: AccountRow[];
  logger: Logger;
  signal: AbortSignal;
}

interface MaintenanceFailureScope {
  accounts: Set<number>;
  folders: Set<string>;
}

interface StepCoreResult {
  stats: MediaMaintenanceStats;
  failureScope: MaintenanceFailureScope;
}

interface CloudFileCopyRow {
  id: number;
  cloud_account_id: number;
  remote_file_id: string;
  remote_path: string;
  season_number: number;
  episode_number: number;
  size: number | null;
}

interface MediaTaskRow {
  id: number;
  parent_id: number | null;
  kind: MediaTaskKind;
  status: MediaTaskStatus;
  title: string;
}

interface DedupeVideoCandidate {
  account: AccountRow;
  client: CloudDriveAdapter;
  file: CloudFile;
  seasonNumber: number;
  episodeNumber: number;
  parentDir: string;
  sourceRank: number;
  targetAccount: boolean;
  accountRank: number;
  size: number;
  name: string;
  fileId: string;
}

interface SubtitleCandidate {
  account: AccountRow;
  file: CloudFile;
  seasonNumber: number;
  parentDir: string;
}

interface GroupDeletion {
  kind: "video" | "subtitle";
  size: number;
}

export function emptyMediaStats(): MediaMaintenanceStats {
  return {
    accountsScanned: 0,
    foldersScanned: 0,
    missingFolders: 0,
    failed: 0,
    filesFound: 0,
    filesAdded: 0,
    coverageUpdated: 0,
    coverageRemoved: 0,
    removedFiles: 0,
    groupsScanned: 0,
    duplicateGroups: 0,
    deletedVideos: 0,
    deletedSubtitles: 0,
    freedBytes: 0,
    registeredFiles: 0,
    renamedVideos: 0,
    renamedSubtitles: 0
  };
}

export function normalizeMediaSteps(
  steps: readonly MediaStepKind[]
): MediaStepKind[] {
  const requested = new Set(steps);
  return MEDIA_STEP_KINDS.filter((step) => requested.has(step));
}

export async function runMediaStep(
  identity: MaintenanceIdentity,
  step: MediaStepKind
): Promise<MediaStepResult> {
  await loadCloudClientDefinitions();
  const media = await loadMaintenanceMedia(identity);
  const task = await createSingleTask(media, step);
  const controller = new AbortController();
  const signal = controller.signal;
  registerTaskController(step, task.id, controller);
  const logger = createTaskLogger(step, task.id);
  try {
    await logger.info(`开始${mediaStepLabel(step)}《${media.title}》。`, {
      metadataSource: media.metadata_source,
      externalId: media.external_id,
      mediaType: media.media_type
    });
    const [settings, accounts] = await Promise.all([
      getSettings(),
      loadAccounts()
    ]);
    const enabledAccounts = accounts.filter((account) => account.client_enabled);
    ensureAccounts(enabledAccounts);
    const context: MaintenanceContext = {
      media,
      settings,
      accounts: enabledAccounts,
      logger,
      signal
    };
    const result = await withMediaReorganizeLock(media.id, () =>
      runStepCore(step, context, emptyFailureScope())
    );
    const status = statusFromStats(result.stats);
    const summary = summaryForStep(step, result.stats);
    if (
      !(await finishMediaTask(task.id, status, result.stats, summary))
    ) {
      throw taskCancelledError();
    }
    await logStepFinished(logger, step, status, result.stats);
    await notifyMediaTask({
      kind: step,
      taskId: task.id,
      title: media.title,
      status,
      summary,
      stats: result.stats
    });
    return { taskId: task.id, status, stats: result.stats };
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await cancelMediaTaskRecord(task.id);
      await logger.info("媒体整理任务已停止。已完成的文件操作会保留。");
      throw taskCancelledError();
    }
    await failMediaTaskRecord(task.id, error);
    await logger.error("媒体整理任务失败。", errorDetails(error));
    await notifyMediaTask({
      kind: step,
      taskId: task.id,
      title: media.title,
      status: "failed",
      summary: isAppError(error) ? error.message : "媒体整理任务失败。",
      stats: emptyMediaStats()
    });
    throw error;
  } finally {
    releaseTaskController(step, task.id, controller);
  }
}

export async function runWorkOrganize(
  identity: MaintenanceIdentity,
  requestedSteps: readonly MediaStepKind[]
): Promise<MediaWorkResult> {
  await loadCloudClientDefinitions();
  const steps = normalizeMediaSteps(requestedSteps);
  if (steps.length === 0) {
    throw new AppError("VALIDATION_ERROR", "请至少选择一个整理步骤。");
  }
  const media = await loadMaintenanceMedia(identity);
  const parent = await createWorkTask(media, steps);
  const controller = new AbortController();
  const signal = controller.signal;
  registerTaskController("work", parent.id, controller);
  const logger = createTaskLogger("work", parent.id);
  const stepViews: MediaWorkStepView[] = [];
  const failureScope = emptyFailureScope();
  try {
    await logger.info(`开始作品整理《${media.title}》。`, {
      steps,
      metadataSource: media.metadata_source,
      externalId: media.external_id,
      mediaType: media.media_type
    });
    const [settings, accounts] = await Promise.all([
      getSettings(),
      loadAccounts()
    ]);
    const enabledAccounts = accounts.filter((account) => account.client_enabled);
    ensureAccounts(enabledAccounts);
    const context: MaintenanceContext = {
      media,
      settings,
      accounts: enabledAccounts,
      logger,
      signal
    };
    const stepStats: Partial<Record<MediaStepKind, MediaMaintenanceStats>> = {};

    await withMediaReorganizeLock(media.id, async () => {
      for (const step of steps) {
        await assertMediaTaskActive(parent.id, signal);
        throwIfTaskCancelled(signal);
        const child = parent.children.find((item) => item.kind === step);
        if (!child) {
          continue;
        }
        const childLogger = createTaskLogger(step, child.id);
        await query(
          `update media_task
           set status = 'running', started_at = coalesce(started_at, now())
           where id = $1 and status = 'queued'`,
          [child.id]
        );
        await childLogger.info(`开始${mediaStepLabel(step)}《${media.title}》。`);
        try {
          const result = await runStepCore(
            step,
            { ...context, logger: childLogger },
            failureScope
          );
          const status = statusFromStats(result.stats);
          const summary = summaryForStep(step, result.stats);
          if (!(await finishMediaTask(child.id, status, result.stats, summary))) {
            throw taskCancelledError();
          }
          stepStats[step] = result.stats;
          mergeFailureScope(failureScope, result.failureScope);
          stepViews.push({
            id: child.id,
            kind: step,
            status,
            summary,
            stats: result.stats
          });
          await logStepFinished(childLogger, step, status, result.stats);
          await logger.info(`${mediaStepLabel(step)}完成。`, {
            step,
            status,
            summary
          });
        } catch (error) {
          if (signal.aborted || isTaskCancelledError(error)) {
            await cancelMediaTaskRecord(child.id);
            throw taskCancelledError();
          }
          await failMediaTaskRecord(child.id, error);
          const stats = emptyMediaStats();
          stats.failed = 1;
          stepStats[step] = stats;
          stepViews.push({
            id: child.id,
            kind: step,
            status: "failed",
            summary: "步骤失败",
            stats
          });
          await childLogger.error(`${mediaStepLabel(step)}失败。`, errorDetails(error));
          await logger.warning(`${mediaStepLabel(step)}失败，继续执行后续步骤。`, {
            step,
            error: errorDetails(error)
          });
        }
      }
    });

    throwIfTaskCancelled(signal);
    const workStats = buildWorkStats(steps, stepViews);
    const status = statusFromWork(stepViews);
    const summary = summaryForWork(stepViews);
    if (!(await finishMediaTask(parent.id, status, workStats, summary))) {
      throw taskCancelledError();
    }
    await logger.info("作品整理完成。", { status, summary, ...workStats });
    await notifyMediaTask({
      kind: "work",
      taskId: parent.id,
      title: media.title,
      status,
      summary,
      stats: workStats
    });
    return {
      taskId: parent.id,
      status,
      stats: workStats,
      steps: stepViews
    };
  } catch (error) {
    if (signal.aborted || isTaskCancelledError(error)) {
      await cancelMediaTaskRecord(parent.id);
      await query(
        `update media_task
         set status = 'cancelled', finished_at = coalesce(finished_at, now()),
             error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
         where parent_id = $1 and status in ('queued', 'running')`,
        [parent.id]
      ).catch(() => undefined);
      await logger.info("作品整理已停止。已完成的步骤结果会保留。");
      throw taskCancelledError();
    }
    await failMediaTaskRecord(parent.id, error);
    await query(
      `update media_task
       set status = 'cancelled', finished_at = coalesce(finished_at, now()),
           error_code = 'TASK_CANCELLED', error_message = '父任务失败，剩余步骤未执行。'
       where parent_id = $1 and status in ('queued', 'running')`,
      [parent.id]
    ).catch(() => undefined);
    await logger.error("作品整理发生无法处理的错误。", errorDetails(error));
    await notifyMediaTask({
      kind: "work",
      taskId: parent.id,
      title: media.title,
      status: "failed",
      summary: isAppError(error) ? error.message : "作品整理任务失败。",
      stats: {
        selectedSteps: steps.length,
        succeededSteps: 0,
        failedSteps: steps.length,
        cancelledSteps: 0,
        steps: {}
      }
    });
    throw error;
  } finally {
    releaseTaskController("work", parent.id, controller);
  }
}

async function runStepCore(
  step: MediaStepKind,
  context: MaintenanceContext,
  failureScope: MaintenanceFailureScope
): Promise<StepCoreResult> {
  if (step === "scan") {
    return runScan(context);
  }
  if (step === "cleanup") {
    return runCleanup(context, failureScope);
  }
  if (step === "dedupe") {
    return runDedupe(context, failureScope);
  }
  return runRename(context);
}

async function runScan(context: MaintenanceContext): Promise<StepCoreResult> {
  const { media, settings, accounts, logger, signal } = context;
  const stats = emptyMediaStats();
  const failureScope = emptyFailureScope();
  const seasonNumbers = await loadMaintenanceSeasons(media);
  const knownEpisodes = await loadKnownEpisodes(media);
  if (seasonNumbers.length === 0) {
    await logger.warning("没有找到可扫描的季目录。");
    return { stats, failureScope };
  }
  if (media.media_type === "tv" && knownEpisodes.size === 0) {
    await logger.warning("没有已知集数，扫描将无法识别剧集视频文件名。");
  }
  const touched = new Set<string>();
  let anyPresent = false;

  for (const account of accounts) {
    throwIfTaskCancelled(signal);
    let client: CloudDriveAdapter;
    try {
      client = createAccountClient(account);
    } catch (error) {
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await logger.warning("网盘账号凭据无法解密，已跳过扫描。", {
        accountId: account.id,
        error: errorDetails(error)
      });
      continue;
    }
    try {
      await withAccountLock(account.id, async () => {
        stats.accountsScanned += 1;
        for (const seasonNumber of seasonNumbers) {
          throwIfTaskCancelled(signal);
          const folderKey = `${account.id}:${seasonNumber}`;
          const subscription = createLibrarySubscription(media, seasonNumber);
          const targetPath = mediaPathForSubscription(
            subscription,
            settings.libraryRoot
          );
          try {
            const folderId = await client.resolveFolderPath(targetPath);
            if (!folderId) {
              stats.missingFolders += 1;
              continue;
            }
            const files = (await client.listAllFiles(folderId)).filter(
              (file) => !file.isDirectory
            );
            const selected = selectRecognizableFiles(
              files,
              media,
              seasonNumber,
              knownEpisodes
            );
            if (selected.length === 0) {
              stats.foldersScanned += 1;
              continue;
            }
            const existing = new Set(
              (
                await query<{ remote_file_id: string }>(
                  `select remote_file_id from cloud_file
                   where cloud_account_id = $1 and media_item_id = $2
                     and season_number = $3`,
                  [account.id, media.id, seasonNumber]
                )
              ).rows.map((row) => row.remote_file_id)
            );
            for (const item of selected) {
              throwIfTaskCancelled(signal);
              await upsertCloudFile({
                accountId: account.id,
                media,
                seasonNumber,
                episodeNumber: item.episodeNumber,
                targetPath,
                file: item.file
              });
              if (!existing.has(item.file.fid)) {
                stats.filesAdded += 1;
                existing.add(item.file.fid);
              }
              touched.add(`${seasonNumber}:${item.episodeNumber}`);
            }
            stats.foldersScanned += 1;
            stats.filesFound += selected.length;
            anyPresent = true;
            await logger.info(`第 ${seasonNumber} 季扫描完成。`, {
              accountId: account.id,
              targetPath,
              files: selected.length
            });
          } catch (error) {
            if (signal.aborted || isTaskCancelledError(error)) {
              throw taskCancelledError();
            }
            stats.failed += 1;
            failureScope.folders.add(folderKey);
            await logger.warning("目录扫描失败，已跳过该目录。", {
              accountId: account.id,
              seasonNumber,
              error: errorDetails(error)
            });
          }
        }
        await refreshAccountStrm({
          media,
          account,
          settings,
          logger
        });
      });
    } catch (error) {
      if (signal.aborted || isTaskCancelledError(error)) {
        throw taskCancelledError();
      }
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await handleAccountFailure(account, error, logger);
    }
  }

  const coverage = await recomputeCoverage({
    media,
    settings,
    accounts,
    keys: touched,
    logger,
    signal
  });
  stats.coverageUpdated = coverage.updated;
  stats.coverageRemoved = coverage.removed;
  if (anyPresent) {
    await markMediaAvailable(media.id);
  }
  return { stats, failureScope };
}

async function runCleanup(
  context: MaintenanceContext,
  protectedScope: MaintenanceFailureScope
): Promise<StepCoreResult> {
  const { media, settings, accounts, logger, signal } = context;
  const stats = emptyMediaStats();
  const failureScope = emptyFailureScope();
  const seasonNumbers = await loadMaintenanceSeasons(media);
  if (seasonNumbers.length === 0) {
    await logger.warning("没有找到可清理的季目录。");
    return { stats, failureScope };
  }
  const touched = new Set<string>();

  for (const account of accounts) {
    throwIfTaskCancelled(signal);
    if (protectedScope.accounts.has(account.id)) {
      await logger.warning("该账号在之前的步骤中失败，本次不删除记录。", {
        accountId: account.id
      });
      continue;
    }
    let client: CloudDriveAdapter;
    try {
      client = createAccountClient(account);
    } catch (error) {
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await logger.warning("网盘账号凭据无法解密，已跳过清理。", {
        accountId: account.id,
        error: errorDetails(error)
      });
      continue;
    }
    try {
      await withAccountLock(account.id, async () => {
        stats.accountsScanned += 1;
        for (const seasonNumber of seasonNumbers) {
          throwIfTaskCancelled(signal);
          const folderKey = `${account.id}:${seasonNumber}`;
          if (protectedScope.folders.has(folderKey)) {
            await logger.warning("该目录在之前的步骤中失败，本次不删除记录。", {
              accountId: account.id,
              seasonNumber
            });
            continue;
          }
          const subscription = createLibrarySubscription(media, seasonNumber);
          const targetPath = mediaPathForSubscription(
            subscription,
            settings.libraryRoot
          );
          try {
            const folderId = await client.resolveFolderPath(targetPath);
            if (!folderId) {
              const removed = await removeRecords({
                accountId: account.id,
                mediaId: media.id,
                seasonNumber,
                keepRemoteFileIds: null,
                logger
              });
              stats.missingFolders += 1;
              stats.removedFiles += removed.length;
              for (const row of removed) {
                touched.add(`${row.season_number}:${row.episode_number}`);
              }
              continue;
            }
            const files = await client.listAllFiles(folderId);
            const keepFileIds = files
              .filter((file) => !file.isDirectory)
              .map((file) => file.fid);
            const removed = await removeRecords({
              accountId: account.id,
              mediaId: media.id,
              seasonNumber,
              keepRemoteFileIds: keepFileIds,
              logger
            });
            stats.foldersScanned += 1;
            stats.removedFiles += removed.length;
            for (const row of removed) {
              touched.add(`${row.season_number}:${row.episode_number}`);
            }
            await logger.info(`第 ${seasonNumber} 季清理完成。`, {
              accountId: account.id,
              removedFiles: removed.length
            });
          } catch (error) {
            if (signal.aborted || isTaskCancelledError(error)) {
              throw taskCancelledError();
            }
            stats.failed += 1;
            failureScope.folders.add(folderKey);
            await logger.warning("目录读取失败，本次未删除该目录记录。", {
              accountId: account.id,
              seasonNumber,
              error: errorDetails(error)
            });
          }
        }
      });
    } catch (error) {
      if (signal.aborted || isTaskCancelledError(error)) {
        throw taskCancelledError();
      }
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await handleAccountFailure(account, error, logger);
    }
  }

  const coverage = await recomputeCoverage({
    media,
    settings,
    accounts,
    keys: touched,
    logger,
    signal
  });
  stats.coverageUpdated = coverage.updated;
  stats.coverageRemoved = coverage.removed;
  return { stats, failureScope };
}

async function runDedupe(
  context: MaintenanceContext,
  protectedScope: MaintenanceFailureScope
): Promise<StepCoreResult> {
  const { media, settings, accounts, logger, signal } = context;
  const stats = emptyMediaStats();
  const failureScope = emptyFailureScope();
  const seasonNumbers = await loadMaintenanceSeasons(media);
  if (seasonNumbers.length === 0) {
    await logger.warning("没有找到可去重的季目录。");
    return { stats, failureScope };
  }
  const driveOrder = await loadDriveOrder(accounts);
  const accountRanks = new Map(
    driveOrder.accountOrder.map((accountId, index) => [accountId, index])
  );
  const targetAccounts = await loadTargetAccounts(media);
  const airDates = await loadEpisodeAirDates(media);
  const videos: DedupeVideoCandidate[] = [];
  const subtitles: SubtitleCandidate[] = [];
  const clients = new Map<number, CloudDriveAdapter>();

  for (const account of accounts) {
    throwIfTaskCancelled(signal);
    if (protectedScope.accounts.has(account.id)) {
      await logger.warning("该账号在之前的步骤中失败，本次不参与去重。", {
        accountId: account.id
      });
      continue;
    }
    let client: CloudDriveAdapter;
    try {
      client = createAccountClient(account);
      clients.set(account.id, client);
    } catch (error) {
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await logger.warning("网盘账号凭据无法解密，已跳过去重。", {
        accountId: account.id,
        error: errorDetails(error)
      });
      continue;
    }
    try {
      await withAccountLock(account.id, async () => {
        stats.accountsScanned += 1;
        for (const seasonNumber of seasonNumbers) {
          throwIfTaskCancelled(signal);
          const folderKey = `${account.id}:${seasonNumber}`;
          if (protectedScope.folders.has(folderKey)) {
            await logger.warning("该目录在之前的步骤中失败，本次不参与去重。", {
              accountId: account.id,
              seasonNumber
            });
            continue;
          }
          const subscription = createLibrarySubscription(media, seasonNumber);
          const targetPath = mediaPathForSubscription(
            subscription,
            settings.libraryRoot
          );
          try {
            const folderId = await client.resolveFolderPath(targetPath);
            if (!folderId) {
              stats.missingFolders += 1;
              continue;
            }
            const files = (await client.listAllFiles(folderId)).filter(
              (file) => !file.isDirectory
            );
            stats.foldersScanned += 1;
            for (const file of files) {
              const relativePath = file.path ?? file.name;
              const parentDir = remoteParentPath(relativePath);
              if (isSubtitleFile(file.name)) {
                subtitles.push({
                  account,
                  file,
                  seasonNumber,
                  parentDir
                });
                continue;
              }
              if (!isVideoFile(file.name)) {
                continue;
              }
              if (isExtraVideoFile(file)) {
                continue;
              }
              const episodeNumber = maintenanceEpisodeNumber(
                file,
                media.media_type,
                seasonNumber
              );
              if (episodeNumber === null) {
                continue;
              }
              const fileName = file.name;
              videos.push({
                account,
                client,
                file,
                seasonNumber,
                episodeNumber,
                parentDir,
                sourceRank: sourcePreferenceRank(
                  fileName,
                  settings.sourcePreferences
                ),
                targetAccount:
                  targetAccounts.get(seasonNumber) === account.id,
                accountRank:
                  accountRanks.get(account.id) ?? Number.MAX_SAFE_INTEGER,
                size: file.size,
                name: fileName,
                fileId: file.fid
              });
            }
          } catch (error) {
            if (signal.aborted || isTaskCancelledError(error)) {
              throw taskCancelledError();
            }
            stats.failed += 1;
            failureScope.folders.add(folderKey);
            await logger.warning("目录列盘失败，本次跳过该目录去重。", {
              accountId: account.id,
              seasonNumber,
              error: errorDetails(error)
            });
          }
        }
      });
    } catch (error) {
      if (signal.aborted || isTaskCancelledError(error)) {
        throw taskCancelledError();
      }
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await handleAccountFailure(account, error, logger);
    }
  }

  const groups = groupVideos(videos);
  const keptCloudFileIds: number[] = [];
  for (const [key, candidates] of [...groups.entries()].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    throwIfTaskCancelled(signal);
    stats.groupsScanned += 1;
    const kept = pickPreferredCandidate(candidates);
    if (!kept) {
      continue;
    }
    const [seasonNumber, episodeNumber] = key.split(":").map(Number);
    if (
      seasonNumber === undefined ||
      episodeNumber === undefined ||
      !Number.isInteger(seasonNumber) ||
      !Number.isInteger(episodeNumber)
    ) {
      continue;
    }
    let keptCloudFileId: number;
    try {
      const keptRecord = await upsertCloudFile({
        accountId: kept.account.id,
        media,
        seasonNumber,
        episodeNumber,
        targetPath: mediaPathForSubscription(
          createLibrarySubscription(media, seasonNumber),
          settings.libraryRoot
        ),
        file: kept.file
      });
      keptCloudFileId = keptRecord.id;
      if (keptRecord.created) {
        stats.registeredFiles += 1;
      }
      keptCloudFileIds.push(keptRecord.id);
    } catch (error) {
      stats.failed += 1;
      await logger.warning("保留文件登记失败，本次跳过该组去重。", {
        group: key,
        error: errorDetails(error)
      });
      continue;
    }

    const deletions = new Map<number, Map<string, GroupDeletion>>();
    const losers = candidates.filter(
      (candidate) => candidate.file.fid !== kept.file.fid
    );
    const keptSubtitles = findGroupSubtitles(
      subtitles,
      kept,
      settings,
      "kept",
      media.media_type === "movie"
    );
    const keptByLanguage = new Map<string, SubtitleCandidate>();
    for (const subtitle of [...keptSubtitles].sort(compareSubtitles)) {
      const language = detectSubtitleLanguage(subtitle.file.name) ?? "und";
      const existing = keptByLanguage.get(language);
      if (!existing) {
        keptByLanguage.set(language, subtitle);
        continue;
      }
      addDeletion(deletions, subtitle.account.id, subtitle.file, "subtitle");
    }
    const keptSubtitleKeys = new Set(
      [...keptByLanguage.values()].map(
        (subtitle) => `${subtitle.account.id}:${subtitle.file.fid}`
      )
    );
    for (const loser of losers) {
      addDeletion(deletions, loser.account.id, loser.file, "video");
      const loserSubtitles = findGroupSubtitles(
        subtitles,
        loser,
        settings,
        "loser",
        media.media_type === "movie"
      );
      for (const subtitle of loserSubtitles) {
        if (
          keptSubtitleKeys.has(
            `${subtitle.account.id}:${subtitle.file.fid}`
          )
        ) {
          continue;
        }
        if (subtitleBelongsToVideo(subtitle.file.name, kept.file.name)) {
          continue;
        }
        addDeletion(deletions, subtitle.account.id, subtitle.file, "subtitle");
      }
    }

    const hasDuplicateVideo = losers.length > 0;
    if (hasDuplicateVideo || [...deletions.values()].some((map) => map.size > 0)) {
      stats.duplicateGroups += 1;
    }
    if (deletions.size === 0) {
      const coverageUpdated = await updateGroupCoverage({
        media,
        seasonNumber,
        episodeNumber,
        cloudFileId: keptCloudFileId,
        accountId: kept.account.id,
        airDates
      });
      if (coverageUpdated) {
        stats.coverageUpdated += 1;
      }
      continue;
    }

    let groupFailed = false;
    for (const [accountId, files] of deletions) {
      throwIfTaskCancelled(signal);
      const client = clients.get(accountId);
      if (!client) {
        groupFailed = true;
        stats.failed += 1;
        continue;
      }
      const fileIds = [...files.keys()];
      try {
        await withAccountLock(accountId, () =>
          client.deleteFiles(fileIds)
        );
      } catch (error) {
        if (signal.aborted || isTaskCancelledError(error)) {
          throw taskCancelledError();
        }
        groupFailed = true;
        stats.failed += 1;
        await logger.warning("重复文件删除失败，已保留该账号的文件和记录。", {
          group: key,
          accountId,
          error: errorDetails(error)
        });
        continue;
      }
      for (const deletion of files.values()) {
        if (deletion.kind === "video") {
          stats.deletedVideos += 1;
        } else {
          stats.deletedSubtitles += 1;
        }
        stats.freedBytes += deletion.size;
      }
      try {
        await removeCloudFilesByRemoteIds(accountId, fileIds, logger);
      } catch (error) {
        groupFailed = true;
        stats.failed += 1;
        await logger.warning("网盘文件已删除，但本地记录清理失败，请稍后执行媒体清理。", {
          group: key,
          accountId,
          error: errorDetails(error)
        });
      }
    }
    if (!groupFailed) {
      const coverageUpdated = await updateGroupCoverage({
        media,
        seasonNumber,
        episodeNumber,
        cloudFileId: keptCloudFileId,
        accountId: kept.account.id,
        airDates
      });
      if (coverageUpdated) {
        stats.coverageUpdated += 1;
      }
    }
  }

  if (settings.strmEnabled && keptCloudFileIds.length > 0) {
    try {
      await generateStrmForCloudFiles(keptCloudFileIds, {
        settings,
        logger,
        signal
      });
    } catch (error) {
      await logger.warning("STRM 文件更新失败，已保留去重结果。", {
        error: errorDetails(error)
      });
    }
  }
  return { stats, failureScope };
}

async function runRename(context: MaintenanceContext): Promise<StepCoreResult> {
  const { media, settings, accounts, logger, signal } = context;
  const stats = emptyMediaStats();
  const failureScope = emptyFailureScope();
  const seasonNumbers = await loadMaintenanceSeasons(media);
  if (seasonNumbers.length === 0) {
    await logger.warning("没有找到可重命名的季目录。");
    return { stats, failureScope };
  }

  for (const account of accounts) {
    throwIfTaskCancelled(signal);
    let client: CloudDriveAdapter;
    try {
      client = createAccountClient(account);
    } catch (error) {
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await logger.warning("网盘账号凭据无法解密，已跳过重命名。", {
        accountId: account.id,
        error: errorDetails(error)
      });
      continue;
    }
    try {
      await withAccountLock(account.id, async () => {
        stats.accountsScanned += 1;
        for (const seasonNumber of seasonNumbers) {
          throwIfTaskCancelled(signal);
          const folderKey = `${account.id}:${seasonNumber}`;
          const subscription = createLibrarySubscription(media, seasonNumber);
          const targetPath = mediaPathForSubscription(
            subscription,
            settings.libraryRoot
          );
          try {
            const folderId = await client.resolveFolderPath(targetPath);
            if (!folderId) {
              stats.missingFolders += 1;
              continue;
            }
            const pass = await normalizeTargetDirectoryNames({
              client,
              accountId: account.id,
              subscription,
              targetPath,
              targetFolderId: folderId,
              settings,
              logger,
              signal,
              allMovies: true
            });
            stats.foldersScanned += 1;
            stats.renamedVideos += pass.renamedVideos;
            stats.renamedSubtitles += pass.renamedSubtitles;
            stats.failed += pass.failed;
            await logger.info(`第 ${seasonNumber} 季重命名完成。`, {
              accountId: account.id,
              ...pass
            });
          } catch (error) {
            if (signal.aborted || isTaskCancelledError(error)) {
              throw taskCancelledError();
            }
            stats.failed += 1;
            failureScope.folders.add(folderKey);
            await logger.warning("目录重命名失败，已继续处理其他目录。", {
              accountId: account.id,
              seasonNumber,
              error: errorDetails(error)
            });
          }
        }
        await refreshAccountStrm({ media, account, settings, logger });
      });
    } catch (error) {
      if (signal.aborted || isTaskCancelledError(error)) {
        throw taskCancelledError();
      }
      stats.failed += 1;
      failureScope.accounts.add(account.id);
      await handleAccountFailure(account, error, logger);
    }
  }
  return { stats, failureScope };
}

async function loadMaintenanceMedia(
  identity: MaintenanceIdentity
): Promise<LibraryMediaRow> {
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
  return media;
}

async function createSingleTask(
  media: LibraryMediaRow,
  step: MediaStepKind
): Promise<MediaTaskRow> {
  const task = await queryOne<MediaTaskRow>(
    `insert into media_task (
       media_item_id, metadata_source, external_id,
       media_type, title, kind, status, selected_steps, started_at
     ) values ($1, $2, $3, $4, $5, $6, 'running', $7::text[], now())
     returning id, parent_id, kind, status, title`,
    [
      media.id,
      media.metadata_source,
      media.external_id,
      media.media_type,
      media.title,
      step,
      [step]
    ]
  );
  if (!task) {
    throw new AppError("INTERNAL_ERROR", "媒体整理任务创建失败。");
  }
  return task;
}

async function createWorkTask(
  media: LibraryMediaRow,
  steps: MediaStepKind[]
): Promise<MediaTaskRow & { children: MediaTaskRow[] }> {
  return withTransaction(async (client) => {
    const parent = await client.query<MediaTaskRow>(
      `insert into media_task (
         media_item_id, metadata_source, external_id,
         media_type, title, kind, status, selected_steps, started_at
       ) values ($1, $2, $3, $4, $5, 'work', 'running', $6::text[], now())
       returning id, parent_id, kind, status, title`,
      [
        media.id,
        media.metadata_source,
        media.external_id,
        media.media_type,
        media.title,
        steps
      ]
    );
    const parentRow = parent.rows[0];
    if (!parentRow) {
      throw new AppError("INTERNAL_ERROR", "作品整理任务创建失败。");
    }
    const children: MediaTaskRow[] = [];
    for (const step of steps) {
      const child = await client.query<MediaTaskRow>(
        `insert into media_task (
           parent_id, media_item_id, metadata_source, external_id,
           media_type, title, kind, status, selected_steps
         ) values ($1, $2, $3, $4, $5, $6, $7, 'queued', $8::text[])
         returning id, parent_id, kind, status, title`,
        [
          parentRow.id,
          media.id,
          media.metadata_source,
          media.external_id,
          media.media_type,
          media.title,
          step,
          [step]
        ]
      );
      const childRow = child.rows[0];
      if (childRow) {
        children.push(childRow);
      }
    }
    return { ...parentRow, children };
  });
}

async function finishMediaTask(
  taskId: number,
  status: Exclude<MediaTaskStatus, "queued" | "running" | "cancelled">,
  stats: MediaMaintenanceStats | MediaWorkStats,
  summary: string
): Promise<boolean> {
  const updated = await query(
    `update media_task
     set status = $2, stats = $3::jsonb, summary = $4,
         finished_at = now(), error_code = null, error_message = null
     where id = $1 and status in ('queued', 'running')`,
    [taskId, status, JSON.stringify(stats), summary]
  );
  return Boolean(updated.rowCount);
}

async function cancelMediaTaskRecord(taskId: number): Promise<void> {
  await query(
    `update media_task
     set status = 'cancelled', finished_at = coalesce(finished_at, now()),
         error_code = 'TASK_CANCELLED', error_message = '任务已由用户停止。'
     where id = $1 and status in ('queued', 'running')`,
    [taskId]
  ).catch((error) => {
    console.error("Media task cancellation update failed", taskId, errorDetails(error));
  });
}

async function failMediaTaskRecord(taskId: number, error: unknown): Promise<void> {
  await query(
    `update media_task
     set status = 'failed', finished_at = now(), error_code = $2, error_message = $3
     where id = $1 and status in ('queued', 'running')`,
    [
      taskId,
      isAppError(error) ? error.code : "INTERNAL_ERROR",
      isAppError(error) ? error.message : "媒体整理任务执行失败。"
    ]
  ).catch((updateError) => {
    console.error("Media task failure update failed", taskId, errorDetails(updateError));
  });
}

async function assertMediaTaskActive(
  taskId: number,
  signal: AbortSignal
): Promise<void> {
  throwIfTaskCancelled(signal);
  const task = await queryOne<{ status: string }>(
    "select status from media_task where id = $1",
    [taskId]
  );
  if (!task || (task.status !== "queued" && task.status !== "running")) {
    throw taskCancelledError();
  }
}

async function loadMaintenanceSeasons(media: LibraryMediaRow): Promise<number[]> {
  return media.media_type === "movie"
    ? [0]
    : loadReorganizeSeasonNumbers(media);
}

async function loadKnownEpisodes(
  media: LibraryMediaRow
): Promise<Map<number, Set<number>>> {
  const map = new Map<number, Set<number>>();
  if (media.media_type === "movie") {
    return map;
  }
  const rows = await query<{ season_number: number; episode_number: number }>(
    `select season_number, episode_number from episode
     where metadata_source = $1 and external_id = $2
     union
     select season_number, episode_number from coverage_record
     where metadata_source = $1 and external_id = $2 and media_type = 'tv'
     union
     select season_number, episode_number from cloud_file
     where media_item_id = $3`,
    [media.metadata_source, media.external_id, media.id]
  );
  for (const row of rows.rows) {
    const episodes = map.get(row.season_number) ?? new Set<number>();
    episodes.add(row.episode_number);
    map.set(row.season_number, episodes);
  }
  return map;
}

function selectRecognizableFiles(
  files: CloudFile[],
  media: LibraryMediaRow,
  seasonNumber: number,
  knownEpisodes: Map<number, Set<number>>
): Array<{ file: CloudFile; episodeNumber: number }> {
  const selected: Array<{ file: CloudFile; episodeNumber: number }> = [];
  for (const file of files) {
    if (!isVideoFile(file.name)) {
      continue;
    }
    const episodeNumber = maintenanceEpisodeNumber(
      file,
      media.media_type,
      seasonNumber,
      knownEpisodes.get(seasonNumber)
    );
    if (episodeNumber === null) {
      continue;
    }
    selected.push({ file, episodeNumber });
  }
  return selected;
}

async function upsertCloudFile(input: {
  accountId: number;
  media: LibraryMediaRow;
  seasonNumber: number;
  episodeNumber: number;
  targetPath: string;
  file: CloudFile;
}): Promise<{ id: number; created: boolean }> {
  const existing = await queryOne<{ id: number }>(
    `select id from cloud_file
     where cloud_account_id = $1 and remote_file_id = $2`,
    [input.accountId, input.file.fid]
  );
  const row = await queryOne<{ id: number }>(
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
      input.file.fid,
      `${input.targetPath}/${input.file.path ?? input.file.name}`,
      input.media.id,
      input.seasonNumber,
      input.episodeNumber,
      input.file.size
    ]
  );
  if (!row) {
    throw new AppError("INTERNAL_ERROR", "媒体文件记录写入失败。");
  }
  return { id: row.id, created: !existing };
}

async function removeRecords(input: {
  accountId: number;
  mediaId: number;
  seasonNumber: number;
  keepRemoteFileIds: string[] | null;
  logger: Logger;
}): Promise<Array<{ season_number: number; episode_number: number }>> {
  const rows = await query<{ id: number }>(
    input.keepRemoteFileIds === null
      ? `select id from cloud_file
         where cloud_account_id = $1 and media_item_id = $2
           and season_number = $3`
      : `select id from cloud_file
         where cloud_account_id = $1 and media_item_id = $2
           and season_number = $3
           and not (remote_file_id = any($4::text[]))`,
    input.keepRemoteFileIds === null
      ? [input.accountId, input.mediaId, input.seasonNumber]
      : [
          input.accountId,
          input.mediaId,
          input.seasonNumber,
          input.keepRemoteFileIds
        ]
  );
  const ids = rows.rows.map((row) => row.id);
  return removeCloudFileIds(ids, input.logger);
}

async function removeCloudFilesByRemoteIds(
  accountId: number,
  remoteFileIds: string[],
  logger: Logger
): Promise<Array<{ season_number: number; episode_number: number }>> {
  if (remoteFileIds.length === 0) {
    return [];
  }
  const rows = await query<{ id: number }>(
    `select id from cloud_file
     where cloud_account_id = $1 and remote_file_id = any($2::text[])`,
    [accountId, remoteFileIds]
  );
  return removeCloudFileIds(
    rows.rows.map((row) => row.id),
    logger
  );
}

async function removeCloudFileIds(
  ids: number[],
  logger: Logger
): Promise<Array<{ season_number: number; episode_number: number }>> {
  if (ids.length === 0) {
    return [];
  }
  await deleteStrmFilesQuietly(ids, logger);
  const removed = await withTransaction(async (client) => {
    await client.query(
      "delete from coverage_record where cloud_file_id = any($1::bigint[])",
      [ids]
    );
    return client.query<{ season_number: number; episode_number: number }>(
      `delete from cloud_file where id = any($1::bigint[])
       returning season_number, episode_number`,
      [ids]
    );
  });
  return removed.rows;
}

async function recomputeCoverage(input: {
  media: LibraryMediaRow;
  settings: AppSettings;
  accounts: AccountRow[];
  keys: Set<string>;
  logger: Logger;
  signal: AbortSignal;
}): Promise<{ updated: number; removed: number }> {
  if (input.keys.size === 0) {
    return { updated: 0, removed: 0 };
  }
  const driveOrder = await loadDriveOrder(input.accounts);
  const accountRanks = new Map(
    driveOrder.accountOrder.map((accountId, index) => [accountId, index])
  );
  const targetAccounts = await loadTargetAccounts(input.media);
  const airDates = await loadEpisodeAirDates(input.media);
  let updated = 0;
  let removed = 0;
  for (const key of input.keys) {
    throwIfTaskCancelled(input.signal);
    const [seasonNumber, episodeNumber] = key.split(":").map(Number);
    if (
      seasonNumber === undefined ||
      episodeNumber === undefined ||
      !Number.isInteger(seasonNumber) ||
      !Number.isInteger(episodeNumber)
    ) {
      continue;
    }
    const copies = await query<CloudFileCopyRow>(
      `select id, cloud_account_id, remote_file_id, remote_path,
              season_number, episode_number, size
       from cloud_file
       where media_item_id = $1 and season_number = $2 and episode_number = $3
         and state = 'present'`,
      [input.media.id, seasonNumber, episodeNumber]
    );
    const candidates = copies.rows.map((row) => {
      const fileName = remoteFileName(row.remote_path);
      return {
        row,
        sourceRank: sourcePreferenceRank(
          fileName,
          input.settings.sourcePreferences
        ),
        targetAccount:
          targetAccounts.get(seasonNumber) === row.cloud_account_id,
        accountRank:
          accountRanks.get(row.cloud_account_id) ?? Number.MAX_SAFE_INTEGER,
        size: row.size ?? 0,
        name: fileName,
        fileId: row.remote_file_id
      };
    });
    const kept = pickPreferredCandidate(candidates);
    if (!kept) {
      const deleted = await query(
        `delete from coverage_record
         where metadata_source = $1 and external_id = $2
           and media_type = $3 and season_number = $4 and episode_number = $5`,
        [
          input.media.metadata_source,
          input.media.external_id,
          input.media.media_type,
          seasonNumber,
          episodeNumber
        ]
      );
      if (deleted.rowCount) {
        removed += 1;
      }
      continue;
    }
    const state =
      input.media.media_type === "movie" ||
      isAired(airDates.get(`${seasonNumber}:${episodeNumber}`) ?? null)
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
        input.media.metadata_source,
        input.media.external_id,
        input.media.id,
        input.media.media_type,
        seasonNumber,
        episodeNumber,
        kept.row.cloud_account_id,
        kept.row.id,
        state
      ]
    );
    updated += 1;
  }
  if (updated > 0 || removed > 0) {
    await input.logger.info("覆盖记录已重算。", { updated, removed });
  }
  return { updated, removed };
}

async function updateGroupCoverage(input: {
  media: LibraryMediaRow;
  seasonNumber: number;
  episodeNumber: number;
  cloudFileId: number;
  accountId: number;
  airDates: Map<string, string | null>;
}): Promise<boolean> {
  const state =
    input.media.media_type === "movie" ||
    isAired(
      input.airDates.get(`${input.seasonNumber}:${input.episodeNumber}`) ?? null
    )
      ? "ingested"
      : "ahead";
  const updated = await query(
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
      input.media.metadata_source,
      input.media.external_id,
      input.media.id,
      input.media.media_type,
      input.seasonNumber,
      input.episodeNumber,
      input.accountId,
      input.cloudFileId,
      state
    ]
  );
  return Boolean(updated.rowCount);
}

async function loadDriveOrder(accounts: AccountRow[]): Promise<DriveOrder> {
  return readGlobalDriveOrder(
    accounts.map((account) => ({
      id: account.id,
      cloudClientId: account.cloudClientId,
      displayName: account.display_name
    }))
  );
}

async function loadTargetAccounts(
  media: LibraryMediaRow
): Promise<Map<number, number | null>> {
  const rows = await query<{
    season_number: number;
    target_cloud_account_id: number | null;
  }>(
    `select season_number, target_cloud_account_id
     from subscription
     where metadata_source = $1 and external_id = $2 and media_type = $3
     order by season_number,
       case status when 'active' then 0 when 'completed' then 1 else 2 end,
       id desc`,
    [media.metadata_source, media.external_id, media.media_type]
  );
  const map = new Map<number, number | null>();
  for (const row of rows.rows) {
    if (!map.has(row.season_number)) {
      map.set(row.season_number, row.target_cloud_account_id);
    }
  }
  return map;
}

async function loadEpisodeAirDates(
  media: LibraryMediaRow
): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  if (media.media_type !== "tv") {
    return map;
  }
  const rows = await query<{
    season_number: number;
    episode_number: number;
    air_date: string | null;
  }>(
    `select season_number, episode_number, air_date
     from episode
     where metadata_source = $1 and external_id = $2`,
    [media.metadata_source, media.external_id]
  );
  for (const row of rows.rows) {
    map.set(`${row.season_number}:${row.episode_number}`, row.air_date);
  }
  return map;
}

function findGroupSubtitles(
  subtitles: SubtitleCandidate[],
  video: DedupeVideoCandidate,
  settings: AppSettings,
  mode: "kept" | "loser",
  isMovie: boolean
): SubtitleCandidate[] {
  return subtitles.filter(
    (subtitle) =>
      subtitle.account.id === video.account.id &&
      subtitle.seasonNumber === video.seasonNumber &&
      subtitle.parentDir === video.parentDir &&
      subtitleLanguageAllowed(
        subtitle.file.name,
        settings.subtitleLanguages
      ) &&
      (mode === "loser"
        ? subtitleBelongsToVideo(subtitle.file.name, video.file.name)
        : isMovie ||
          subtitleMatchesKeptVideo(subtitle.file.name, video.file.name))
  );
}

function subtitleMatchesKeptVideo(
  subtitleName: string,
  videoName: string
): boolean {
  if (subtitleBelongsToVideo(subtitleName, videoName)) {
    return true;
  }
  const subtitleEpisode = parseEpisodeFromFileName(subtitleName);
  const videoEpisode = parseEpisodeFromFileName(videoName);
  return (
    subtitleEpisode !== null &&
    videoEpisode !== null &&
    subtitleEpisode.episodeNumber === videoEpisode.episodeNumber &&
    (subtitleEpisode.seasonNumber === null ||
      videoEpisode.seasonNumber === null ||
      subtitleEpisode.seasonNumber === videoEpisode.seasonNumber)
  );
}

function groupVideos(
  videos: DedupeVideoCandidate[]
): Map<string, DedupeVideoCandidate[]> {
  const groups = new Map<string, DedupeVideoCandidate[]>();
  for (const video of videos) {
    const key = `${video.seasonNumber}:${video.episodeNumber}`;
    const group = groups.get(key) ?? [];
    group.push(video);
    groups.set(key, group);
  }
  return groups;
}

function addDeletion(
  deletions: Map<number, Map<string, GroupDeletion>>,
  accountId: number,
  file: CloudFile,
  kind: GroupDeletion["kind"]
): void {
  const accountFiles = deletions.get(accountId) ?? new Map();
  if (!accountFiles.has(file.fid)) {
    accountFiles.set(file.fid, { kind, size: file.size });
  }
  deletions.set(accountId, accountFiles);
}

function compareSubtitles(
  left: SubtitleCandidate,
  right: SubtitleCandidate
): number {
  return (
    left.file.name.localeCompare(right.file.name) ||
    left.file.fid.localeCompare(right.file.fid)
  );
}

function remoteParentPath(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const separator = normalized.lastIndexOf("/");
  return separator >= 0 ? normalized.slice(0, separator) : "";
}

function remoteFileName(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/g, "");
  const separator = normalized.lastIndexOf("/");
  return separator >= 0 ? normalized.slice(separator + 1) : normalized;
}

function isExtraVideoFile(file: CloudFile): boolean {
  const text = `${file.path ?? ""}/${file.name}`.toLowerCase();
  return /(^|[/._\s-])(sample|trailer|featurette|teaser)([/._\s-]|$)/.test(
    text
  );
}

async function refreshAccountStrm(input: {
  media: LibraryMediaRow;
  account: AccountRow;
  settings: AppSettings;
  logger: Logger;
}): Promise<void> {
  if (!input.settings.strmEnabled) {
    return;
  }
  try {
    await generateStrmForMediaAccount(
      input.media.id,
      input.account.id,
      input.settings,
      input.logger
    );
  } catch (error) {
    await input.logger.warning("STRM 文件更新失败，已保留整理结果。", {
      accountId: input.account.id,
      error: errorDetails(error)
    });
  }
}

async function markMediaAvailable(mediaItemId: number): Promise<void> {
  await query("update media_item set status = 'available' where id = $1", [
    mediaItemId
  ]);
}

async function handleAccountFailure(
  account: AccountRow,
  error: unknown,
  logger: Logger
): Promise<void> {
  if (isAppError(error) && error.code === "CLOUD_CLIENT_AUTH_EXPIRED") {
    await markCloudAccountExpired(account.id);
  }
  await logger.warning("网盘账号处理失败，已继续处理其他账号。", {
    accountId: account.id,
    cloudClientId: account.cloudClientId,
    displayName: account.display_name,
    error: errorDetails(error)
  });
}

function ensureAccounts(accounts: AccountRow[]): void {
  if (accounts.length === 0) {
    throw new AppError("NO_COMPATIBLE_CLOUD_ACCOUNT", "没有已连接的网盘账号。");
  }
}

function emptyFailureScope(): MaintenanceFailureScope {
  return { accounts: new Set(), folders: new Set() };
}

function mergeFailureScope(
  target: MaintenanceFailureScope,
  source: MaintenanceFailureScope
): void {
  for (const accountId of source.accounts) {
    target.accounts.add(accountId);
  }
  for (const folder of source.folders) {
    target.folders.add(folder);
  }
}

function statusFromStats(
  stats: MediaMaintenanceStats
): Exclude<MediaTaskStatus, "queued" | "running" | "cancelled"> {
  return maintenanceStatusFromStats(stats);
}

function statusFromWork(
  steps: MediaWorkStepView[]
): Exclude<MediaTaskStatus, "queued" | "running" | "cancelled"> {
  return maintenanceWorkStatus(
    steps
      .map((step) => step.status)
      .filter(
        (
          status
        ): status is "succeeded" | "partial_failed" | "failed" =>
          status === "succeeded" ||
          status === "partial_failed" ||
          status === "failed"
      )
  );
}

function buildWorkStats(
  steps: MediaStepKind[],
  views: MediaWorkStepView[]
): MediaWorkStats {
  const stats: MediaWorkStats = {
    selectedSteps: steps.length,
    succeededSteps: views.filter((step) => step.status === "succeeded").length,
    failedSteps: views.filter((step) => step.status !== "succeeded").length,
    cancelledSteps: views.filter((step) => step.status === "cancelled").length,
    steps: {}
  };
  for (const view of views) {
    stats.steps[view.kind] = view.stats;
  }
  return stats;
}

function summaryForStep(
  step: MediaStepKind,
  stats: MediaMaintenanceStats
): string {
  if (step === "scan") {
    return `扫描 ${stats.accountsScanned} 个账号 · 发现 ${stats.filesFound} 个视频 · 新增 ${stats.filesAdded} 条记录 · 更新 ${stats.coverageUpdated} 条覆盖${
      stats.failed > 0 ? ` · ${stats.failed} 项失败` : ""
    }`;
  }
  if (step === "cleanup") {
    return `清理 ${stats.accountsScanned} 个账号 · 删除 ${stats.removedFiles} 条失效记录 · 移除 ${stats.coverageRemoved} 条失效覆盖${
      stats.failed > 0 ? ` · ${stats.failed} 项失败` : ""
    }`;
  }
  if (step === "dedupe") {
    return `扫描 ${stats.groupsScanned} 组 · 删除 ${stats.deletedVideos} 个重复视频、${stats.deletedSubtitles} 个字幕 · 释放 ${formatBytes(
      stats.freedBytes
    )}${stats.failed > 0 ? ` · ${stats.failed} 项失败` : ""}`;
  }
  return `改名 ${stats.renamedVideos} 个视频、${stats.renamedSubtitles} 个字幕${
    stats.failed > 0 ? ` · ${stats.failed} 项失败` : ""
  }`;
}

function summaryForWork(steps: MediaWorkStepView[]): string {
  const succeeded = steps.filter((step) => step.status === "succeeded").length;
  return `${succeeded}/${steps.length} 步完成：${steps
    .map(
      (step) =>
        `${mediaStepLabel(step.kind)}${
          step.status === "succeeded"
            ? "成功"
            : step.status === "partial_failed"
              ? "部分失败"
              : "失败"
        }`
    )
    .join(" · ")}`;
}

function mediaStepLabel(step: MediaStepKind): string {
  if (step === "scan") return "扫描入库";
  if (step === "cleanup") return "媒体清理";
  if (step === "dedupe") return "文件去重";
  return "重命名";
}

async function logStepFinished(
  logger: Logger,
  step: MediaStepKind,
  status: MediaTaskStatus,
  stats: MediaMaintenanceStats
): Promise<void> {
  const label = mediaStepLabel(step);
  if (status === "succeeded") {
    await logger.info(`${label}完成。`, stats);
  } else if (status === "partial_failed") {
    await logger.warning(`${label}完成，但部分项目失败。`, stats);
  } else {
    await logger.error(`${label}失败。`, stats);
  }
}

async function notifyMediaTask(input: {
  kind: MediaTaskKind;
  taskId: number;
  title: string;
  status: MediaTaskStatus;
  summary: string;
  stats: MediaMaintenanceStats | MediaWorkStats;
}): Promise<void> {
  const severity =
    input.status === "succeeded"
      ? "info"
      : input.status === "failed"
        ? "error"
        : "warning";
  const label = input.kind === "work" ? "作品整理" : mediaStepLabel(input.kind);
  const statusLabel =
    input.status === "succeeded"
      ? "完成"
      : input.status === "partial_failed"
        ? "部分失败"
        : input.status === "cancelled"
          ? "已停止"
          : "失败";
  await emitNotification({
    code: "media.maintenance.finished",
    severity,
    title: `${label}${statusLabel}`,
    body: `《${input.title}》${input.summary}`,
    linkPath: `/tasks/${input.kind}/${input.taskId}`,
    dedupeKey: `media:${input.kind}:${input.taskId}:${input.status}`,
    metadata: { status: input.status, stats: input.stats }
  });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${
    units[index]
  }`;
}
