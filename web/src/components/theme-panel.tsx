import { Check, RotateCcw, Palette } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { useTheme } from "@/components/theme-provider";
import { ACCENTS, THEMES, type ThemeName } from "@/lib/theme";
import { cn } from "@/lib/utils";

export function ThemePanel({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { theme, accent, setTheme, setAccent, resetTheme } = useTheme();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(420px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Palette className="size-4 text-accent" />
            外观主题
          </DialogTitle>
          <DialogDescription>选择预设配色，或自定义主色。设置仅保存在当前浏览器。</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <section className="space-y-2">
            <div className="text-xs font-medium text-ink-secondary">预设主题</div>
            <div className="grid grid-cols-2 gap-2">
              {THEMES.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => setTheme(item.name as ThemeName)}
                  className={cn(
                    "flex items-center gap-3 rounded-panel border p-3 text-left transition-colors",
                    theme === item.name
                      ? "border-accent bg-accent/10"
                      : "border-line bg-surface hover:bg-surface-hover"
                  )}
                >
                  <span
                    className="grid size-8 shrink-0 place-items-center rounded-control border border-line-strong"
                    style={{ background: item.swatch }}
                  >
                    {theme === item.name ? <Check className="size-3.5 text-ink" /> : null}
                  </span>
                  <span className="min-w-0">
                    <strong className="block text-[13px]">{item.label}</strong>
                    <span className="block truncate text-[11px] text-ink-muted">{item.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">主色</span>
              <span className="font-mono text-[11px] text-ink-muted">{accent}</span>
            </div>
            <div className="grid grid-cols-6 gap-2">
              {ACCENTS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  title={item.name}
                  aria-label={`使用${item.name}主色`}
                  aria-pressed={accent === item.value}
                  className={cn(
                    "grid aspect-square place-items-center rounded-control border-2 transition-colors",
                    accent === item.value ? "border-ink" : "border-transparent"
                  )}
                  style={{ background: item.value }}
                  onClick={() => setAccent(item.value)}
                >
                  {accent === item.value ? <Check className="size-4 text-white drop-shadow" /> : null}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 rounded-panel border border-line bg-surface-inset p-2">
              <input
                type="color"
                value={accent}
                onChange={(event) => setAccent(event.target.value)}
                className="size-8 cursor-pointer rounded-control border border-line bg-transparent p-0.5"
                aria-label="自定义主色"
              />
              <span className="text-xs text-ink-muted">自定义主色</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={resetTheme}
              >
                <RotateCcw className="size-3.5" />
                恢复默认
              </Button>
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
