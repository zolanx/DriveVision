"use client";

import * as SelectPrimitive from "@radix-ui/react-select";
import {
  Check,
  ChevronDown,
  ChevronUp,
  type LucideIcon
} from "lucide-react";

export interface SelectMenuOption {
  value: string;
  label: string;
  description?: string;
  icon?: LucideIcon;
}

export function SelectMenu({
  id,
  value,
  onValueChange,
  options,
  placeholder = "请选择",
  disabled = false,
  ariaLabel,
  ariaDescribedBy
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectMenuOption[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  ariaDescribedBy?: string;
}) {
  const selected = options.find((option) => option.value === value);
  const SelectedIcon = selected?.icon;

  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        id={id}
        className="select-trigger"
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
      >
        {SelectedIcon ? (
          <span className="select-trigger-icon" aria-hidden="true">
            <SelectedIcon size={15} strokeWidth={2} />
          </span>
        ) : null}
        <span className={`select-value${selected ? "" : " select-placeholder"}`}>
          {selected?.label ?? placeholder}
        </span>
        <SelectPrimitive.Icon className="select-chevron" aria-hidden="true">
          <ChevronDown size={15} strokeWidth={2.3} />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>

      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className="select-content"
          position="popper"
          sideOffset={8}
          collisionPadding={12}
        >
          <SelectPrimitive.ScrollUpButton className="select-scroll-button">
            <ChevronUp size={15} />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="select-viewport">
            {options.map((option) => {
              const Icon = option.icon;
              return (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  textValue={option.label}
                  className="select-item"
                >
                  {Icon ? (
                    <span className="select-item-icon" aria-hidden="true">
                      <Icon size={16} strokeWidth={1.9} />
                    </span>
                  ) : null}
                  <span className="select-item-copy">
                    <SelectPrimitive.ItemText className="select-item-label">
                      {option.label}
                    </SelectPrimitive.ItemText>
                    {option.description ? (
                      <span className="select-item-description">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                  <span className="select-item-check">
                    <SelectPrimitive.ItemIndicator>
                      <Check size={15} strokeWidth={2.8} />
                    </SelectPrimitive.ItemIndicator>
                  </span>
                </SelectPrimitive.Item>
              );
            })}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="select-scroll-button">
            <ChevronDown size={15} />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
