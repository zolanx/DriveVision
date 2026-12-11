export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="table-like" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div className="skeleton-row" key={index}>
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line" />
        </div>
      ))}
    </div>
  );
}

export function PosterGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="skeleton-grid" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index}>
          <div className="skeleton skeleton-poster" />
          <div className="skeleton skeleton-line" style={{ marginTop: 8, width: "70%" }} />
        </div>
      ))}
    </div>
  );
}
