import type { EpisodeState } from "@/lib/catalog.server";

const stateLabels: Record<EpisodeState["state"], string> = {
  covered: "已入库",
  missing: "已播未入库",
  unaired: "未播出",
  ignored: "已忽略",
  ahead: "超前入库"
};

export function SubscriptionEpisodeDetail({
  episodes
}: {
  episodes: EpisodeState[];
}) {
  const seasons = [
    ...new Set(episodes.map((episode) => episode.season_number))
  ].sort((left, right) => left - right);

  return (
    <section className="card panel">
      <div className="row between panel-head">
        <h2>订阅详情</h2>
        <div className="legend">
          <span><i className="legend-dot is-covered" />已入库</span>
          <span><i className="legend-dot is-missing" />已播未入库</span>
          <span><i className="legend-dot is-pending" />未播出</span>
          <span><i className="legend-dot is-ignored" />已忽略</span>
          <span><i className="legend-dot is-ahead" />超前入库</span>
        </div>
      </div>
      {seasons.length === 0 ? (
        <p className="muted">暂无剧集数据，首次巡检时会自动获取剧集信息。</p>
      ) : (
        seasons.map((seasonNumber) => {
          const seasonEpisodes = episodes.filter(
            (episode) => episode.season_number === seasonNumber
          );
          const covered = seasonEpisodes.filter(
            (episode) =>
              episode.state === "covered" || episode.state === "ahead"
          ).length;
          const ignored = seasonEpisodes.filter(
            (episode) => episode.state === "ignored"
          ).length;
          return (
            <div className="season-block" key={seasonNumber}>
              <div className="season-heading">
                <h3>第 {seasonNumber} 季</h3>
                <span className="tertiary season-summary">
                  {covered}/{seasonEpisodes.length} 已入库
                  {ignored > 0 ? ` · ${ignored} 集已忽略` : ""}
                </span>
              </div>
              <div className="episode-grid">
                {seasonEpisodes.map((episode) => {
                  const status = stateLabels[episode.state];
                  return (
                    <div
                      key={`${episode.season_number}-${episode.episode_number}`}
                      className={`episode-cell ${
                        episode.state === "unaired" ? "" : episode.state
                      }`}
                      title={`${episode.title} · ${status}${
                        episode.state === "covered" && episode.accountName
                          ? ` · ${episode.accountName}`
                          : ""
                      }`}
                    >
                      {episode.episode_number}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}
