import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { listPlugins, pluginRpc, type PluginRow } from "../api";

export default function PluginViewPage() {
  const { id } = useParams();
  const [plugin, setPlugin] = useState<PluginRow | null>(null);
  const [error, setError] = useState("");
  const [frameError, setFrameError] = useState("");
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const frameLoaded = useRef(false);

  useEffect(() => {
    listPlugins()
      .then((rows) => setPlugin(rows.find((row) => row.id === id) ?? null))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "加载失败"));
  }, [id]);

  useEffect(() => {
    frameLoaded.current = false;
    setFrameError("");
    const timer = window.setTimeout(() => {
      if (!frameLoaded.current) setFrameError("插件界面加载超时。");
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const handler = async (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const payload = event.data as
        | { source?: string; id?: string; method?: string; params?: unknown }
        | null;
      if (!payload || payload.source !== "drivevision-plugin" || !payload.id || !payload.method) {
        return;
      }
      try {
        const result = await pluginRpc(id, payload.method, payload.params ?? {});
        frame.contentWindow?.postMessage(
          { source: "drivevision-host", id: payload.id, ok: true, result },
          "*"
        );
      } catch (caught) {
        frame.contentWindow?.postMessage(
          {
            source: "drivevision-host",
            id: payload.id,
            ok: false,
            error: caught instanceof Error ? caught.message : "插件调用失败"
          },
          "*"
        );
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [id]);

  if (error) {
    return <div className="error">{error}</div>;
  }
  if (!plugin) {
    return <div className="muted">加载中…</div>;
  }

  const entry = (plugin.manifest.ui?.entry ?? "ui/index.html").replace(/^ui\//, "");
  const source = `/api/plugins/${encodeURIComponent(plugin.id)}/ui/${entry}`;

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>{plugin.manifest.name}</h1>
          <p className="muted">插件界面在沙箱 iframe 中运行。</p>
        </div>
        <Link className="button" to="/plugins">
          返回插件
        </Link>
      </header>
      {frameError ? <div className="error">{frameError}</div> : null}
      <iframe
        ref={frameRef}
        className="plugin-frame"
        title={plugin.manifest.name}
        src={source}
        sandbox="allow-scripts"
        onLoad={() => {
          frameLoaded.current = true;
          setFrameError("");
        }}
      />
    </section>
  );
}
