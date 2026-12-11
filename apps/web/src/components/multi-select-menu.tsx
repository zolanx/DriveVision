"use client";

import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

export interface MultiSelectMenuOption {
  value: string;
  label: string;
  description?: string;
}

export function MultiSelectMenu({
  id,
  values,
  onChange,
  options,
  unlimitedLabel = "不限",
  unlimitedDescription = "不限制字幕语言",
  ariaLabel = "选择多选项",
  showOrder = true,
  required = false,
  portalContainerRef,
  ariaDescribedBy
}: {
  id?: string;
  values: string[];
  onChange: (values: string[]) => void;
  options: MultiSelectMenuOption[];
  unlimitedLabel?: string;
  unlimitedDescription?: string;
  ariaLabel?: string;
  showOrder?: boolean;
  required?: boolean;
  portalContainerRef?: { readonly current: HTMLElement | null };
  ariaDescribedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  const empty = values.length === 0;
  const unlimited = !required && empty;
  const optionMap = new Map(options.map((option) => [option.value, option]));
  const selectedOptions = values.map(
    (value) => optionMap.get(value) ?? { value, label: value }
  );

  function toggle(value: string) {
    if (required && values.length === 1 && values.includes(value)) {
      return;
    }
    onChange(
      values.includes(value)
        ? values.filter((item) => item !== value)
        : [...values, value]
    );
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          id={id}
          type="button"
          className="select-trigger multi-select-trigger"
          aria-describedby={ariaDescribedBy}
        >
          <span className="multi-select-value">
            {empty ? (
              <span className="multi-select-chip multi-select-chip-all">
                {required ? "请选择" : unlimitedLabel}
              </span>
            ) : (
              selectedOptions.map((option, index) => (
                <span className="multi-select-chip" key={option.value}>
                  {showOrder ? (
                    <span className="multi-select-chip-index">{index + 1}</span>
                  ) : null}
                  <span>{option.label}</span>
                </span>
              ))
            )}
          </span>
          <span className="select-chevron" aria-hidden="true">
            <ChevronDown size={15} strokeWidth={2.3} />
          </span>
        </button>
      </PopoverPrimitive.Trigger>

      <PopoverPrimitive.Portal
        container={portalContainerRef?.current ?? undefined}
      >
        <PopoverPrimitive.Content
          className="select-content multi-select-content"
          sideOffset={8}
          align="start"
          collisionPadding={12}
          aria-label={ariaLabel}
        >
          <div className="multi-select-list">
            {required ? null : (
              <>
                <label
                  className={`multi-select-option multi-select-option-all${
                    unlimited ? " is-selected" : ""
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={unlimited}
                    onChange={() => onChange([])}
                  />
                  <span className="multi-select-option-copy">
                    <span className="multi-select-option-label">
                      {unlimitedLabel}
                    </span>
                    <span className="multi-select-option-description">
                      {unlimitedDescription}
                    </span>
                  </span>
                  {showOrder ? (
                    <span className="multi-select-order" aria-hidden="true">
                      {unlimited ? "∞" : ""}
                    </span>
                  ) : null}
                </label>
                <div className="multi-select-divider" />
              </>
            )}
            {options.map((option) => {
              const order = values.indexOf(option.value);
              const checked = order >= 0;
              return (
                <label
                  className={`multi-select-option${checked ? " is-selected" : ""}`}
                  key={option.value}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(option.value)}
                  />
                  <span className="multi-select-option-copy">
                    <span className="multi-select-option-label">{option.label}</span>
                    {option.description ? (
                      <span className="multi-select-option-description">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                  {showOrder ? (
                    <span className="multi-select-order" aria-hidden="true">
                      {checked ? order + 1 : ""}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
