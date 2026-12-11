"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle
} from "lucide-react";

export type ToastTone = "success" | "info" | "warning" | "error";

interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
  duration: number;
  revision: number;
  updatedAt: number;
}

interface ToastState {
  visible: ToastItem[];
  queue: ToastItem[];
  pausedIds: string[];
}

export interface ToastApi {
  success: (message: string, duration?: number) => void;
  info: (message: string, duration?: number) => void;
  warning: (message: string, duration?: number) => void;
  error: (message: string, duration?: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
const MAX_VISIBLE = 5;
const DEFAULT_DURATION = 5_000;
const DEDUPE_WINDOW = 2_000;

const toneIcons = {
  success: CheckCircle2,
  info: Info,
  warning: AlertTriangle,
  error: XCircle
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ToastState>({
    visible: [],
    queue: [],
    pausedIds: []
  });
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const nextId = useRef(0);

  const dismiss = useCallback((id: string) => {
    setState((current) => {
      if (!current.visible.some((item) => item.id === id)) {
        return current;
      }
      const visible = current.visible.filter((item) => item.id !== id);
      const pausedIds = current.pausedIds.filter((pausedId) => pausedId !== id);
      if (current.queue.length === 0 || visible.length >= MAX_VISIBLE) {
        return { visible, queue: current.queue, pausedIds };
      }
      const next = current.queue[0];
      if (!next) {
        return { visible, queue: current.queue, pausedIds };
      }
      return {
        visible: [...visible, next],
        queue: current.queue.slice(1),
        pausedIds
      };
    });
  }, []);

  const setPaused = useCallback((id: string, paused: boolean) => {
    setState((current) => {
      const isPaused = current.pausedIds.includes(id);
      if (isPaused === paused) {
        return current;
      }
      const pausedIds = paused
        ? [...current.pausedIds, id]
        : current.pausedIds.filter((pausedId) => pausedId !== id);
      const next = {
        ...current,
        pausedIds
      };
      if (
        paused ||
        next.queue.length === 0 ||
        next.visible.length < MAX_VISIBLE
      ) {
        return next;
      }
      const removableIndex = next.visible.findIndex(
        (item) => !pausedIds.includes(item.id)
      );
      const queued = next.queue[0];
      if (removableIndex < 0 || !queued) {
        return next;
      }
      return {
        visible: [
          ...next.visible.slice(0, removableIndex),
          ...next.visible.slice(removableIndex + 1),
          queued
        ],
        queue: next.queue.slice(1),
        pausedIds
      };
    });
  }, []);

  const push = useCallback(
    (message: string, tone: ToastTone, duration = DEFAULT_DURATION) => {
      const text = message.trim();
      if (!text) {
        return;
      }
      const now = Date.now();
      setState((current) => {
        const isDuplicate = (item: ToastItem) =>
          item.message === text &&
          item.tone === tone &&
          now - item.updatedAt <= DEDUPE_WINDOW;

        const visibleIndex = current.visible.findIndex(isDuplicate);
        if (visibleIndex >= 0) {
          const item = current.visible[visibleIndex];
          if (!item) {
            return current;
          }
          const updated = {
            ...item,
            duration,
            revision: item.revision + 1,
            updatedAt: now
          };
          return {
            ...current,
            visible: [
              ...current.visible.slice(0, visibleIndex),
              ...current.visible.slice(visibleIndex + 1),
              updated
            ]
          };
        }

        const queueIndex = current.queue.findIndex(isDuplicate);
        if (queueIndex >= 0) {
          const item = current.queue[queueIndex];
          if (!item) {
            return current;
          }
          const updated = {
            ...item,
            duration,
            revision: item.revision + 1,
            updatedAt: now
          };
          return {
            ...current,
            queue: [
              ...current.queue.slice(0, queueIndex),
              ...current.queue.slice(queueIndex + 1),
              updated
            ]
          };
        }

        const item: ToastItem = {
          id: `toast-${++nextId.current}`,
          tone,
          message: text,
          duration,
          revision: 0,
          updatedAt: now
        };

        if (current.visible.length < MAX_VISIBLE) {
          return { ...current, visible: [...current.visible, item] };
        }

        const removableIndex = current.visible.findIndex(
          (visibleItem) => !current.pausedIds.includes(visibleItem.id)
        );
        if (removableIndex >= 0) {
          return {
            ...current,
            visible: [
              ...current.visible.slice(0, removableIndex),
              ...current.visible.slice(removableIndex + 1),
              item
            ]
          };
        }

        return { ...current, queue: [...current.queue, item] };
      });
    },
    []
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (message, duration) => push(message, "success", duration),
      info: (message, duration) => push(message, "info", duration),
      warning: (message, duration) => push(message, "warning", duration),
      error: (message, duration) => push(message, "error", duration)
    }),
    [push]
  );

  useEffect(() => {
    const syncPortalTarget = () => {
      const dialogs = document.querySelectorAll<HTMLDialogElement>(
        "dialog[open]"
      );
      const next = dialogs[dialogs.length - 1] ?? document.body;
      setPortalTarget((current) => (current === next ? current : next));
    };
    syncPortalTarget();
    const observer = new MutationObserver(syncPortalTarget);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"]
    });
    return () => observer.disconnect();
  }, []);

  const viewport = (
    <div
      className="toast-viewport"
      role="region"
      aria-label="操作反馈"
    >
      {state.visible.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          onDismiss={dismiss}
          onPauseChange={setPaused}
        />
      ))}
    </div>
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {portalTarget ? createPortal(viewport, portalTarget) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) {
    throw new Error("useToast 必须在 ToastProvider 内使用。");
  }
  return api;
}

function ToastCard({
  item,
  onDismiss,
  onPauseChange
}: {
  item: ToastItem;
  onDismiss: (id: string) => void;
  onPauseChange: (id: string, paused: boolean) => void;
}) {
  const [paused, setPaused] = useState(false);
  const pointerInsideRef = useRef(false);
  const focusInsideRef = useRef(false);
  const pausedRef = useRef(false);
  const remainingRef = useRef(item.duration);
  const startedAtRef = useRef(0);
  const timeoutRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const startTimer = useCallback(
    (milliseconds: number) => {
      clearTimer();
      remainingRef.current = Math.max(0, milliseconds);
      if (remainingRef.current <= 0) {
        onDismiss(item.id);
        return;
      }
      startedAtRef.current = Date.now();
      timeoutRef.current = window.setTimeout(() => {
        timeoutRef.current = null;
        onDismiss(item.id);
      }, remainingRef.current);
    },
    [clearTimer, item.id, onDismiss]
  );

  useEffect(() => {
    remainingRef.current = item.duration;
    if (!pausedRef.current) {
      startTimer(item.duration);
    }
    return clearTimer;
  }, [clearTimer, item.duration, item.revision, startTimer]);

  useEffect(() => {
    return () => {
      onPauseChange(item.id, false);
    };
  }, [item.id, onPauseChange]);

  const syncPaused = useCallback(() => {
    const nextPaused = pointerInsideRef.current || focusInsideRef.current;
    if (pausedRef.current === nextPaused) {
      return;
    }
    pausedRef.current = nextPaused;
    setPaused(nextPaused);
    if (nextPaused) {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
        remainingRef.current = Math.max(
          0,
          remainingRef.current - (Date.now() - startedAtRef.current)
        );
      }
    } else {
      startTimer(remainingRef.current);
    }
    onPauseChange(item.id, nextPaused);
  }, [item.id, onPauseChange, startTimer]);

  const Icon = toneIcons[item.tone];

  return (
    <div
      className={`toast is-${item.tone}`}
      data-paused={paused ? "true" : undefined}
      role={item.tone === "error" ? "alert" : "status"}
      aria-live={item.tone === "error" ? "assertive" : "polite"}
      aria-atomic="true"
      onPointerEnter={() => {
        pointerInsideRef.current = true;
        syncPaused();
      }}
      onPointerLeave={() => {
        pointerInsideRef.current = false;
        syncPaused();
      }}
      onFocusCapture={() => {
        focusInsideRef.current = true;
        syncPaused();
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          focusInsideRef.current = false;
          syncPaused();
        }
      }}
    >
      <Icon className="toast-icon" size={16} aria-hidden="true" />
      <span className="toast-message">{item.message}</span>
      <button
        className="toast-close"
        type="button"
        aria-label="关闭提示"
        onClick={() => onDismiss(item.id)}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
