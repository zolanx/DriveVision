"use client";

import { Minus, Plus } from "lucide-react";

export function NumberInput({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  required = false,
  ariaDescribedBy
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  step?: number;
  required?: boolean;
  ariaDescribedBy?: string;
}) {
  const current = value.trim() === "" ? Number.NaN : Number(value);
  const canDecrement = Number.isFinite(current) && current > min;
  const canIncrement = Number.isFinite(current) ? current < max : true;

  function stepBy(direction: 1 | -1) {
    const base = Number.isFinite(current) ? current : min - step;
    const next = Math.min(max, Math.max(min, base + direction * step));
    onChange(String(next));
  }

  return (
    <div className="number-input">
      <button
        className="number-step"
        type="button"
        aria-label={`减少${label}`}
        disabled={!canDecrement}
        onClick={() => stepBy(-1)}
      >
        <Minus size={15} strokeWidth={2.5} aria-hidden="true" />
      </button>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={step}
        value={value}
        required={required}
        aria-describedby={ariaDescribedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        className="number-step"
        type="button"
        aria-label={`增加${label}`}
        disabled={!canIncrement}
        onClick={() => stepBy(1)}
      >
        <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
      </button>
    </div>
  );
}
