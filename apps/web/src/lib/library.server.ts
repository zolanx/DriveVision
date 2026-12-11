import "server-only";
import { AppError, type MediaType } from "@drivevision/core";
import { withTransaction } from "./db.server";
import { deleteStrmFilesAtPaths } from "./strm.server";

export interface DeleteLibraryMediaResult {
  title: string;
  deleted: boolean;
}

export async function deleteLibraryMedia(
  identity: {
    metadataSource: string;
    externalId: string;
    mediaType: MediaType;
  }
): Promise<DeleteLibraryMediaResult> {
  let strmPaths: string[] = [];
  const result = await withTransaction(async (client) => {
    const media = await client.query<{ id: number; title: string }>(
      `select id, title from media_item
       where metadata_source = $1 and external_id = $2 and media_type = $3
       for update`,
      [identity.metadataSource, identity.externalId, identity.mediaType]
    );
    const item = media.rows[0];
    if (!item) {
      throw new AppError("MEDIA_NOT_FOUND", "媒体库中没有该作品。");
    }

    const activeSubscriptions = await client.query<{ count: number }>(
      `select count(*)::int as count from subscription
       where metadata_source = $1 and external_id = $2
         and media_type = $3 and status = 'active'`,
      [identity.metadataSource, identity.externalId, identity.mediaType]
    );
    if ((activeSubscriptions.rows[0]?.count ?? 0) > 0) {
      throw new AppError(
        "MEDIA_HAS_ACTIVE_SUBSCRIPTION",
        "该作品仍有活跃订阅，取消订阅后才能从媒体库删除。"
      );
    }

    await client.query(
      `delete from coverage_record
       where metadata_source = $1 and external_id = $2 and media_type = $3`,
      [identity.metadataSource, identity.externalId, identity.mediaType]
    );
    const strmFiles = await client.query<{ strm_path: string }>(
      `select distinct pf.strm_path
       from cloud_file pf
       where pf.media_item_id = $1 and pf.strm_path is not null
         and not exists (
           select 1 from cloud_file other
           where other.strm_path = pf.strm_path
             and other.media_item_id <> $1
         )`,
      [item.id]
    );
    strmPaths = strmFiles.rows.map((row) => row.strm_path);
    await client.query("delete from media_item where id = $1", [item.id]);
    return { title: item.title, deleted: true };
  });
  await deleteStrmFilesAtPaths(strmPaths).catch((error) => {
    console.error("Library STRM cleanup failed", strmPaths, error);
  });
  return result;
}
