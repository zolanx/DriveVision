export function toDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function isAired(airDate: string | null, today = new Date()): boolean {
  if (!airDate) {
    return false;
  }
  return airDate <= toDateOnly(today);
}

export function isMovieReleased(releaseDate: string | null, today = new Date()): boolean {
  return Boolean(releaseDate && releaseDate <= toDateOnly(today));
}

export function seasonLabel(seasonNumber: number, mediaType: "movie" | "tv"): string {
  return mediaType === "movie" ? "电影" : `第 ${seasonNumber} 季`;
}
