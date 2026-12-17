import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

type ToastTone = "success" | "info" | "warning" | "error";

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastApi {
  success: (message: string) => void;
  info: (message: string) => void;
  warning: (message: string) => void;
  error: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
const icons = {
  success: CheckCircle2,
  info: Info,
  warning: AlertTriangle,
  error: XCircle
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (message: string, tone: ToastTone) => {
      const text = message.trim();
      if (!text) return;
      const id = ++nextId.current;
      setItems((current) => {
        const duplicate = current.find((item) => item.message === text && item.tone === tone);
        if (duplicate) return current;
        return [...current.slice(-4), { id, tone, message: text }];
      });
      window.setTimeout(() => dismiss(id), 5000);
    },
    [dismiss]
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (message) => push(message, "success"),
      info: (message) => push(message, "info"),
      warning: (message) => push(message, "warning"),
      error: (message) => push(message, "error")
    }),
    [push]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastViewport items={items} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used inside ToastProvider");
  return context;
}

function ToastViewport({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: number) => void }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed bottom-5 right-5 z-[80] flex w-[min(380px,calc(100vw-32px))] flex-col gap-2">
      {items.map((item) => {
        const Icon = icons[item.tone];
        return (
          <div
            key={item.id}
            role={item.tone === "error" ? "alert" : "status"}
            className={cn(
              "flex items-start gap-2 rounded-panel border bg-surface px-3 py-2.5 text-[13px] text-ink shadow-[var(--shadow-overlay)]",
              item.tone === "success" && "border-success/35",
              item.tone === "warning" && "border-warning/35",
              item.tone === "error" && "border-danger/35",
              item.tone === "info" && "border-info/35"
            )}
          >
            <Icon
              className={cn(
                "mt-0.5 size-4 shrink-0",
                item.tone === "success" && "text-success",
                item.tone === "warning" && "text-warning",
                item.tone === "error" && "text-danger",
                item.tone === "info" && "text-info"
              )}
            />
            <span className="min-w-0 flex-1">{item.message}</span>
            <button
              type="button"
              className="grid size-6 shrink-0 place-items-center rounded-control text-ink-muted hover:bg-surface-hover hover:text-ink"
              aria-label="关闭提示"
              onClick={() => onDismiss(item.id)}
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>,
    document.body
  );
}
