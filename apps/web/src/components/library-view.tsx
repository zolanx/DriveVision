"use client";

import { LayoutGrid, List } from "lucide-react";
import { useEffect, useState } from "react";

export type LibraryViewMode = "grid" | "list";

const STORAGE_KEY = "drivevision-library-view";

export function LibraryViewToggle({
  value,
  onChange
}: {
  value: LibraryViewMode;
  onChange: (next: LibraryViewMode) => void;
}) {
  return (
    <div className="view-toggle" role="group" aria-label="显示方式">
      <button
        type="button"
        className={value === "grid" ? "is-active" : ""}
        aria-pressed={value === "grid"}
        aria-label="海报视图"
        title="海报视图"
        onClick={() => onChange("grid")}
      >
        <LayoutGrid size={15} />
      </button>
      <button
        type="button"
        className={value === "list" ? "is-active" : ""}
        aria-pressed={value === "list"}
        aria-label="列表视图"
        title="列表视图"
        onClick={() => onChange("list")}
      >
        <List size={15} />
      </button>
    </div>
  );
}

export function useLibraryView(): [
  LibraryViewMode,
  (next: LibraryViewMode) => void
] {
  const [view, setView] = useState<LibraryViewMode>("grid");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === "grid" || stored === "list") {
        setView(stored);
      }
    } catch {
      // Keep the default view when storage is unavailable.
    }
  }, []);

  function update(next: LibraryViewMode) {
    setView(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // The view still applies for the current session.
    }
  }

  return [view, update];
}
