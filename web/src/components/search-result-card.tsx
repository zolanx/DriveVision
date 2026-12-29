import { Link } from "react-router-dom";
import type { MediaIdentity, MediaType } from "@/lib/media-routes";
import { mediaTypeLabel } from "@/lib/media-routes";
import { SubscriptionHeart } from "@/components/subscription-heart";

export interface SearchResultItem {
  key: string;
  identity: MediaIdentity;
  href: string;
  title: string;
  year: number | null;
  mediaType: MediaType;
  posterUrl: string | null;
  rating: string | null;
  metadataSource: string;
  externalId: string;
  subscribed: boolean;
  fullyIngested: boolean;
  subscribedSeasons: number[];
  canSubscribe: boolean;
}

export function SearchResultCard({
  item,
  onChanged
}: {
  item: SearchResultItem;
  onChanged: () => void;
}) {
  const seasonLabel = item.subscribedSeasons
    .map((season) => `S${season}`)
    .join(" · ");
  return (
    <article className="search-poster-card">
      <div className="search-poster-frame">
        <Link
          to={item.href}
          className="search-poster-cover-link"
          aria-label={`查看《${item.title}》详情`}
        >
          {item.posterUrl ? (
            <img
              src={item.posterUrl}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">{item.title.slice(0, 1)}</div>
          )}
        </Link>
        <span className="search-poster-type">
          {mediaTypeLabel(item.mediaType)}
        </span>
        {item.rating ? (
          <span className="search-poster-rating" title={`${item.rating} / 10`}>
            {item.rating}
          </span>
        ) : null}
        {item.mediaType === "tv" &&
        item.subscribed &&
        !item.fullyIngested &&
        seasonLabel ? (
          <span className="search-poster-seasons" title={seasonLabel}>
            {seasonLabel}
          </span>
        ) : null}
        {item.canSubscribe ? (
          <SubscriptionHeart
            metadataSource={item.metadataSource}
            externalId={item.externalId}
            mediaType={item.mediaType}
            title={item.title}
            subscribed={item.subscribed}
            fullyIngested={item.fullyIngested}
            overlay
            className="search-poster-heart"
            onChanged={onChanged}
          />
        ) : null}
      </div>
      <Link to={item.href} className="search-poster-caption">
        <h2 className="search-poster-title">{item.title}</h2>
        <div className="search-poster-meta">{item.year ?? "年份未知"}</div>
      </Link>
    </article>
  );
}

export function statusKey(identity: {
  metadataSource: string;
  mediaType: string;
  externalId: string;
}) {
  return `${identity.metadataSource}\u0000${identity.mediaType}\u0000${identity.externalId}`;
}
