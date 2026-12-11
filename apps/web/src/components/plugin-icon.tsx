"use client";

import { useState } from "react";
import { Puzzle } from "lucide-react";

export function PluginIcon({
  src,
  name,
  large = false
}: {
  src: string | null;
  name: string;
  large?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`plugin-icon${large ? " is-large" : ""}`}>
      <Puzzle className="plugin-icon-fallback" aria-hidden="true" />
      {src && !failed ? (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : null}
    </span>
  );
}
