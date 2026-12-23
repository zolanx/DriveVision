import { useState } from "react";
import { cn } from "@/lib/utils";

export function PluginIcon({
  pluginId,
  className,
  fallback
}: {
  pluginId: string;
  className?: string;
  fallback?: string;
}) {
  const [visible, setVisible] = useState(true);
  if (!visible) {
    if (!fallback) return null;
    return (
      <span
        className={cn(
          "grid place-items-center bg-surface-raised font-semibold text-ink-muted",
          className
        )}
      >
        {fallback.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={`/api/plugins/${pluginId}/icon`}
      alt=""
      className={className}
      onError={() => setVisible(false)}
    />
  );
}
