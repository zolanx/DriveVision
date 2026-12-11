import { PosterGridSkeleton } from "@/components/skeleton";

export default function LibraryLoading() {
  return (
    <>
      <div className="toolbar">
        <div className="skeleton skeleton-line" style={{ width: 280, height: 36 }} />
      </div>
      <PosterGridSkeleton count={8} />
    </>
  );
}
