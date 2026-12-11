import { TableSkeleton } from "@/components/skeleton";

export default function MediaOrganizeLoading() {
  return (
    <>
      <div className="stat-grid">
        {Array.from({ length: 4 }, (_, index) => (
          <div className="stat" key={index}>
            <div className="skeleton skeleton-line" style={{ width: "50%" }} />
            <div className="skeleton skeleton-line" style={{ width: "35%", height: 20, marginTop: 8 }} />
          </div>
        ))}
      </div>
      <TableSkeleton rows={8} />
    </>
  );
}
