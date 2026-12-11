export default function CalendarLoading() {
  return (
    <div className="calendar-page" aria-busy="true" aria-label="正在加载订阅日历">
      <div className="calendar-skeleton-toolbar">
        <div className="skeleton" style={{ width: 220, height: 30 }} />
        <div className="skeleton" style={{ width: 280, height: 32 }} />
      </div>
      <div className="calendar-skeleton">
        <div className="calendar-skeleton-head" />
        <div className="calendar-skeleton-grid">
          {Array.from({ length: 35 }, (_, index) => (
            <div className="calendar-skeleton-day" key={index} />
          ))}
        </div>
      </div>
    </div>
  );
}
