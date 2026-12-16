import "server-only";
import type { MetadataEpisode } from "@drivevision/core";
import type { PoolClient } from "pg";

export async function syncEpisodes(
  client: PoolClient,
  identity: {
    source: string;
    externalId: string;
  },
  episodes: MetadataEpisode[],
  mediaItemId: number | null = null
): Promise<void> {
  for (const episode of episodes) {
    await client.query(
      `insert into episode (
         metadata_source, external_id, media_item_id,
         season_number, episode_number, title, overview, air_date, runtime, still_path
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (metadata_source, external_id, season_number, episode_number)
       do update set
         title = excluded.title,
         overview = excluded.overview,
         air_date = excluded.air_date,
         runtime = excluded.runtime,
         still_path = excluded.still_path,
         media_item_id = coalesce(excluded.media_item_id, episode.media_item_id)`,
      [
        identity.source,
        identity.externalId,
        mediaItemId,
        episode.seasonNumber,
        episode.episodeNumber,
        episode.title,
        episode.overview,
        episode.airDate,
        episode.runtime,
        episode.stillPath
      ]
    );
  }
}
