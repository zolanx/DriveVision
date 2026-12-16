"use client";

import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  destructive = false,
  confirmDisabled = false,
  cancelDisabled = confirmDisabled,
  closeOnConfirm = true,
  error,
  children,
  onConfirm,
  container
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
  closeOnConfirm?: boolean;
  error?: string | null;
  children?: ReactNode;
  onConfirm: () => void;
  container?: HTMLElement | null;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal container={container ?? undefined}>
        <AlertDialog.Overlay className="confirm-dialog-overlay" />
        <AlertDialog.Content className="confirm-dialog">
          <div className="confirm-dialog-head">
            <span className="confirm-dialog-icon" aria-hidden="true">
              <AlertTriangle size={18} strokeWidth={2} />
            </span>
            <div>
              <AlertDialog.Title className="confirm-dialog-title">
                {title}
              </AlertDialog.Title>
              <AlertDialog.Description className="confirm-dialog-description">
                {description}
              </AlertDialog.Description>
            </div>
          </div>
          {children ? (
            <div className="confirm-dialog-body">{children}</div>
          ) : null}
          {error ? (
            <p className="form-feedback is-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="confirm-dialog-actions">
            <AlertDialog.Cancel asChild>
              <button
                type="button"
                className="button-secondary"
                disabled={cancelDisabled}
              >
                {cancelLabel}
              </button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <button
                type="button"
                className={destructive ? "button-danger" : "button"}
                disabled={confirmDisabled}
                onClick={(event) => {
                  if (!closeOnConfirm) {
                    event.preventDefault();
                  }
                  onConfirm();
                }}
              >
                {confirmLabel}
              </button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
