import { useEffect, useState } from "react";
import { ChevronRight, Folder, FolderOpen } from "lucide-react";
import { browseLibraryImportFolders, type LibraryImportFoldersView } from "@/api";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";

export function OfflineFolder({ accountId, path, onChange }: {
  accountId?: number;
  path: string;
  onChange: (path: string) => void;
}) {
  const [parent, setParent] = useState<{ id: string; name: string }>();
  const [folder, setFolder] = useState<LibraryImportFoldersView>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (!accountId || !parent) return;
    let cancelled = false;
    setFolder(undefined);
    setError("");
    browseLibraryImportFolders(accountId, parent.id, parent.name)
      .then(result => { if (!cancelled) setFolder(result); })
      .catch(error => {
        if (!cancelled) setError(error instanceof Error ? error.message : "无法浏览目录，请手动填写路径。");
      });
    return () => { cancelled = true; };
  }, [accountId, parent]);

  function choose(value: string) {
    onChange(value);
    setParent(undefined);
  }

  return (
    <div className="grid gap-1.5">
      <Label htmlFor="offline-path">保存目录</Label>
      <div className="flex gap-2">
        <Input id="offline-path" className="min-w-0" placeholder="/下载" value={path} disabled={!accountId}
          onChange={event => choose(event.target.value)} />
        <Button disabled={!accountId} onClick={() => setParent(parent ? undefined : { id: "", name: "" })}>
          <FolderOpen />{parent ? "收起目录" : "浏览目录"}
        </Button>
      </div>
      {path && !path.trim().startsWith("/") && <div className="text-xs text-danger">请填写以 / 开头的网盘路径。</div>}
      {parent && (
        <div className="rounded-control border border-line p-2 text-xs">
          {error ? <div role="alert" className="text-danger">{error}</div> : !folder ? "正在读取目录…" : (
            <>
              <div className="flex flex-wrap items-center gap-1">
                {folder.breadcrumbs.map(crumb => (
                  <Button variant="link" size="sm" key={crumb.id} onClick={() => setParent(crumb)}>{crumb.name}</Button>
                ))}
                <Button size="sm" className="ml-auto" onClick={() => choose(folder.folderPath)}>选择当前目录</Button>
              </div>
              <div className="mt-1 max-h-40 overflow-y-auto">
                {folder.folders.map(entry => (
                  <div className="flex items-center" key={entry.id}>
                    <Button variant="ghost" size="sm" className="min-w-0 flex-1 shrink justify-start"
                      onClick={() => choose(folder.folderPath.replace(/\/$/, "") + "/" + entry.name)}>
                      <Folder /><span className="truncate">{entry.name}</span>
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={"进入" + entry.name} onClick={() => setParent(entry)}>
                      <ChevronRight />
                    </Button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
