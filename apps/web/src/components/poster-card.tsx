import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import type { MediaType } from "@drivevision/core";

export function PosterCard({
  href,
  title,
  year,
  label,
  posterUrl,
  unoptimized,
  progress,
  menu
}: {
  href: string;
  title: string;
  year: number | null;
  label?: string;
  posterUrl: string | null;
  unoptimized?: boolean;
  progress?: { covered: number; total: number };
  menu?: ReactNode;
}) {
  return (
    <div className="poster-card-shell">
      <Link href={href} className="poster-card">
        <div className="poster-wrap">
          {posterUrl ? (
            <Image
              src={posterUrl}
              alt=""
              fill
              sizes="(max-width: 700px) 45vw, 180px"
              unoptimized={unoptimized}
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="poster-placeholder">{title.slice(0, 1)}</div>
          )}
          {label ? <span className="poster-badge">{label}</span> : null}
        </div>
        <div className="poster-title">{title}</div>
        <div className="poster-meta">
          <span>{year ?? "未知年份"}</span>
          {progress ? (
            <span>
              {progress.covered}/{progress.total}
            </span>
          ) : null}
        </div>
        {progress && progress.total > 0 ? (
          <div className="mini-progress">
            <span
              style={{
                width: `${Math.min(100, (progress.covered / progress.total) * 100)}%`
              }}
            />
          </div>
        ) : null}
      </Link>
      {menu}
    </div>
  );
}

export function MediaRow({
  title,
  items,
  unoptimized
}: {
  title: string;
  unoptimized?: boolean;
  items: Array<{
    id: string;
    mediaType: MediaType;
    title: string;
    year: number | null;
    posterUrl: string | null;
    label: string;
  }>;
}) {
  return (
    <section className="media-row">
      <div className="row-heading">
        <h2>{title}</h2>
      </div>
      <div className="poster-strip">
        {items.map((item) => (
          <PosterCard
            key={`${item.mediaType}-${item.id}`}
            href={`/search?q=${encodeURIComponent(item.title)}`}
            title={item.title}
            year={item.year}
            label={item.label}
            posterUrl={item.posterUrl}
            unoptimized={unoptimized}
          />
        ))}
      </div>
    </section>
  );
}
