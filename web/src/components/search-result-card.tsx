import { CircleCheck, Heart } from "lucide-react";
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
  overview: string;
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
              key={item.posterUrl}
              src={item.posterUrl}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(event) => { event.currentTarget.hidden = true; }}
            />
          ) : null}
          <div className="search-poster-caption">
            <span className="search-poster-meta">{item.year ?? "年份未知"}</span>
            <h2 className="search-poster-title">{item.title}</h2>
            {item.overview && <p className="search-poster-overview">{item.overview}</p>}
          </div>
        </Link>
        <span className="search-poster-type">
          {mediaTypeLabel(item.mediaType)}
        </span>
        {item.fullyIngested || item.subscribed ? (
          <span
            className="search-poster-status"
            role="img"
            aria-label={item.fullyIngested ? "完整入库" : "已订阅"}
          >
            {item.fullyIngested ? (
              <CircleCheck size={18} className="text-success" aria-hidden="true" />
            ) : (
              <Heart size={17} className="text-heart" fill="currentColor" aria-hidden="true" />
            )}
          </span>
        ) : item.rating ? (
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
            overlay
            className="search-poster-heart"
            onChanged={onChanged}
          />
        ) : null}
      </div>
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
