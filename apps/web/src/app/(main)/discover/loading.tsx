import { PosterGridSkeleton } from "@/components/skeleton";

export default function DiscoverLoading() {
  return (
    <>
      <div className="skeleton" style={{ height: 320, borderRadius: 8, marginBottom: 32 }} />
      <PosterGridSkeleton count={8} />
    </>
  );
}
