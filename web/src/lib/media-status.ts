import type {
  CatalogEntry,
  EpisodeState,
  SeasonMapping,
  SubscriptionSeason
} from "@/api";

export function summarizeLibraryProgress(
  seasons: readonly Pick<
    SubscriptionSeason,
    "totalEpisodes" | "coveredEpisodes" | "ignoredEpisodes"
  >[]
) {
  const covered = seasons.reduce(
    (sum, season) => sum + Math.max(0, season.coveredEpisodes),
    0
  );
  const visibleTotal = seasons.reduce(
    (sum, season) =>
      sum +
      Math.max(
        0,
        season.totalEpisodes - Math.max(0, season.ignoredEpisodes)
      ),
    0
  );
  return { covered, total: Math.max(visibleTotal, covered) };
}

export function mapCanonicalEntryForSource(
  entry: CatalogEntry,
  mappings: SeasonMapping[]
): CatalogEntry {
  if (entry.mediaType === "movie" || mappings.length === 0) {
    return entry;
  }
  const seasons = mappings.map((mapping) => {
    const matched = entry.seasons.filter((season) =>
      mapping.canonicalSeasonNumbers.includes(season.seasonNumber)
    );
    const current =
      matched.find((season) => season.subscriptionStatus === "active") ??
      matched.find((season) => season.subscriptionStatus === "completed") ??
      matched[0] ??
      null;
    const subscriptionStatus = matched.some(
      (season) => season.subscriptionStatus === "active"
    )
      ? "active"
      : matched.some((season) => season.subscriptionStatus === "completed")
        ? "completed"
        : current?.subscriptionStatus ?? null;
    return {
      seasonNumber: mapping.sourceSeasonNumber,
      subscriptionStatus,
      completionMode: current?.completionMode ?? null,
      targetAccountId: current?.targetAccountId ?? null,
      targetAccountName: current?.targetAccountName ?? null,
      subscriberSource: current?.subscriberSource ?? null,
      subscriberName: current?.subscriberName ?? null,
      totalEpisodes: sumBy(matched, (season) => season.totalEpisodes),
      airedEpisodes: sumBy(matched, (season) => season.airedEpisodes),
      coveredEpisodes: sumBy(matched, (season) => season.coveredEpisodes),
      coveredAiredEpisodes: sumBy(
        matched,
        (season) => season.coveredAiredEpisodes
      ),
      ignoredEpisodes: sumBy(matched, (season) => season.ignoredEpisodes),
      ignoredAiredEpisodes: sumBy(
        matched,
        (season) => season.ignoredAiredEpisodes
      )
    };
  });
  return {
    ...entry,
    seasons,
    subscriptionStatus: seasons.some(
      (season) => season.subscriptionStatus === "active"
    )
      ? "active"
      : seasons.some((season) => season.subscriptionStatus === "completed")
        ? "completed"
        : null
  };
}

export function mapCanonicalEpisodesForSource(
  episodes: EpisodeState[],
  mappings: SeasonMapping[]
): EpisodeState[] {
  const mapped = new Map<string, EpisodeState>();
  for (const episode of episodes) {
    for (const mapping of mappings) {
      if (!mapping.canonicalSeasonNumbers.includes(episode.seasonNumber)) {
        continue;
      }
      const key = `${mapping.sourceSeasonNumber}:${episode.episodeNumber}`;
      const candidate: EpisodeState = {
        ...episode,
        seasonNumber: mapping.sourceSeasonNumber
      };
      const existing = mapped.get(key);
      if (
        !existing ||
        episodeStateRank(candidate.state) > episodeStateRank(existing.state)
      ) {
        mapped.set(key, candidate);
      }
    }
  }
  return [...mapped.values()].sort(
    (left, right) =>
      left.seasonNumber - right.seasonNumber ||
      left.episodeNumber - right.episodeNumber
  );
}

function episodeStateRank(state: EpisodeState["state"]) {
  const ranks: Record<EpisodeState["state"], number> = {
    covered: 4,
    missing: 3,
    downloading: 2,
    unaired: 1,
    ignored: 0
  };
  return ranks[state];
}

function sumBy<T>(items: T[], pick: (item: T) => number) {
  return items.reduce((sum, item) => sum + pick(item), 0);
}
