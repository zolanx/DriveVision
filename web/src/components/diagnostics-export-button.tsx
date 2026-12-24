import { useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import { exportDesktopDiagnostics, pickDesktopDiagnosticDestination } from "@/api";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

export function DiagnosticsExportButton({
  variant = "default",
  size = "sm"
}: Pick<ButtonProps, "variant" | "size">) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    try {
      const picked = await pickDesktopDiagnosticDestination();
      if (!picked.path) return;
      const result = await exportDesktopDiagnostics(picked.path);
      toast.success(`诊断包已保存到 ${result.path}`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "导出诊断包失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant={variant} size={size} onClick={() => void run()} disabled={busy}>
      {busy ? <LoaderCircle className="animate-spin" /> : <Download />}
      {busy ? "正在导出…" : "导出诊断包"}
    </Button>
  );
}
