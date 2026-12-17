package api

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/zolanx/drivevision/web"
)

func (s *Server) handleStatic() http.Handler {
	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "web assets are missing", http.StatusInternalServerError)
		})
	}
	files := http.FileServer(http.FS(dist))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := path.Clean(r.URL.Path)
		if strings.HasPrefix(clean, "/api/") || clean == "/api" {
			writeError(w, http.StatusNotFound, "NOT_FOUND", "接口不存在。")
			return
		}
		if clean == "/" {
			serveIndex(w, r, dist)
			return
		}
		file := strings.TrimPrefix(clean, "/")
		if info, err := fs.Stat(dist, file); err == nil && !info.IsDir() {
			files.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(clean, "/assets/") || path.Ext(clean) != "" {
			http.NotFound(w, r)
			return
		}
		serveIndex(w, r, dist)
	})
}

func serveIndex(w http.ResponseWriter, r *http.Request, dist fs.FS) {
	body, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		http.Error(w, "index.html is missing", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	_, _ = w.Write(body)
}

func (s *Server) handlePluginUI(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireSession(w, r); !ok {
		return
	}
	pluginID := r.PathValue("id")
	row, err := s.store.GetPluginInstallation(r.Context(), pluginID)
	if err != nil {
		writeError(w, http.StatusNotFound, "PLUGIN_NOT_FOUND", "插件不存在。")
		return
	}
	if row.PackagePath == nil {
		s.serveBuiltinPluginUI(w, r, pluginID)
		return
	}
	base := filepath.Join(*row.PackagePath, "ui")
	requested := filepath.Join(base, filepath.FromSlash(r.PathValue("path")))
	cleanBase := filepath.Clean(base) + string(filepath.Separator)
	cleanRequested := filepath.Clean(requested)
	if !strings.HasPrefix(cleanRequested, cleanBase) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "路径无效。")
		return
	}
	if info, err := os.Stat(cleanRequested); err != nil || info.IsDir() {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "文件不存在。")
		return
	}
	w.Header().Set("Content-Security-Policy",
		"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "+
			"img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	if strings.HasSuffix(strings.ToLower(cleanRequested), ".html") {
		body, err := os.ReadFile(cleanRequested)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "PLUGIN_UI_FAILED", "读取插件界面失败。")
			return
		}
		injected := strings.Replace(string(body), "</head>", pluginBridgeScript+"</head>", 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(injected))
		return
	}
	http.ServeFile(w, r, cleanRequested)
}

const pluginBridgeScript = `<script>
(function () {
  var sequence = 0;
  var pending = new Map();
  window.drivevision = {
    call: function (method, params) {
      return new Promise(function (resolve, reject) {
        var id = String(++sequence);
        pending.set(id, { resolve: resolve, reject: reject });
        parent.postMessage({ source: "drivevision-plugin", id: id, method: method, params: params || {} }, "*");
      });
    }
  };
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.source !== "drivevision-host") return;
    var entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.ok) {
      entry.resolve(data.result);
    } else {
      entry.reject(new Error(data.error || "插件调用失败"));
    }
  });
})();
</script>`

func (s *Server) serveBuiltinPluginUI(w http.ResponseWriter, r *http.Request, pluginID string) {
	data, err := s.plugins.DataView(r.Context(), pluginID)
	if err != nil {
		writeAppError(w, err)
		return
	}
	w.Header().Set("Content-Security-Policy",
		"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "+
			"img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	encoded, _ := json.Marshal(data)
	body := `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
:root{color-scheme:dark;font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#101217;color:#e8ecf3}
*{box-sizing:border-box}body{margin:0;padding:16px}
h1{margin:0 0 4px;font-size:18px}.meta{color:#8b95a7;font-size:12px}
.summary{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}
.chip{border:1px solid #273041;background:#161b24;border-radius:999px;padding:5px 10px;font-size:12px}
section{margin-top:16px}h2{margin:0 0 6px;font-size:14px}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{border-bottom:1px solid #222936;padding:8px 6px;text-align:left}
th{color:#9aa6ba;font-weight:600}.empty{color:#6b7587;padding:10px 0}
</style>
</head>
<body>
<h1 id="title">插件数据</h1><div class="meta" id="meta"></div>
<div class="summary" id="summary"></div><div id="sections"></div>
<script>
const data = __DATA__;
document.getElementById("title").textContent = data.title || "插件数据";
if (data.generatedAt) { document.getElementById("meta").textContent = "生成于 " + new Date(data.generatedAt).toLocaleString("zh-CN"); }
const summary = document.getElementById("summary");
for (const item of data.summary || []) {
  const chip = document.createElement("span");
  chip.className = "chip";
  chip.textContent = item.label + "：" + item.value;
  summary.appendChild(chip);
}
const root = document.getElementById("sections");
for (const section of data.sections || []) {
  const wrapper = document.createElement("section");
  const title = document.createElement("h2");
  title.textContent = section.title || "";
  wrapper.appendChild(title);
  const rows = section.rows || [];
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = section.emptyText || "暂无数据。";
    wrapper.appendChild(empty);
  } else {
    const table = document.createElement("table");
    const keys = Object.keys(rows[0]);
    const head = document.createElement("tr");
    for (const key of keys) {
      const cell = document.createElement("th");
      cell.textContent = key;
      head.appendChild(cell);
    }
    table.appendChild(head);
    for (const row of rows) {
      const line = document.createElement("tr");
      for (const key of keys) {
        const cell = document.createElement("td");
        cell.textContent = row[key] ?? "-";
        line.appendChild(cell);
      }
      table.appendChild(line);
    }
    wrapper.appendChild(table);
  }
  root.appendChild(wrapper);
}
</script>
</body>
</html>`
	body = strings.Replace(body, "__DATA__", string(encoded), 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Content-Security-Policy",
		"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'")
	_, _ = w.Write([]byte(body))
}
