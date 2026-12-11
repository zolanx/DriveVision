"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaType } from "@drivevision/core";
import { PosterCard } from "@/components/poster-card";

export function PosterRow({
  title,
  items,
  unoptimized
}: {
  title: string;
  items: Array<{
    id: string;
    mediaType: MediaType;
    title: string;
    year: number | null;
    posterUrl: string | null;
    label: string;
  }>;
  unoptimized?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const syncScrollState = useCallback(() => {
    const track = trackRef.current;
    if (!track) {
      return;
    }
    setCanScrollLeft(track.scrollLeft > 8);
    setCanScrollRight(
      track.scrollLeft + track.clientWidth < track.scrollWidth - 8
    );
  }, []);

  useEffect(() => {
    syncScrollState();
    const track = trackRef.current;
    if (!track) {
      return;
    }
    track.addEventListener("scroll", syncScrollState, { passive: true });
    window.addEventListener("resize", syncScrollState);
    return () => {
      track.removeEventListener("scroll", syncScrollState);
      window.removeEventListener("resize", syncScrollState);
    };
  }, [syncScrollState, items.length]);

  function scrollBy(direction: -1 | 1) {
    const track = trackRef.current;
    if (!track) {
      return;
    }
    track.scrollBy({
      left: direction * Math.max(240, track.clientWidth * 0.8),
      behavior: "smooth"
    });
  }

  return (
    <section className="media-row">
      <div className="row-heading">
        <h2>{title}</h2>
        <div className="row-heading-actions">
          <button
            type="button"
            className="icon-button"
            aria-label={`${title} 向左滚动`}
            disabled={!canScrollLeft}
            onClick={() => scrollBy(-1)}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={`${title} 向右滚动`}
            disabled={!canScrollRight}
            onClick={() => scrollBy(1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      <div className="poster-strip" ref={trackRef}>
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
