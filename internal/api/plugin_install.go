package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/zolanx/drivevision/internal/plugins"
	"github.com/zolanx/drivevision/internal/store"
)

type installRegistry struct {
	mu    sync.Mutex
	tasks map[string]*pluginInstallTask
}

type pluginInstallTask struct {
	mu         sync.RWMutex
	ID         string
	Repository int64
	PluginID   string
	Name       string
	Stage      string
	Status     string
	Message    string
	Error      string
	Result     map[string]any
	UpdatedAt  time.Time
}

type pluginInstallProgressView struct {
	ID           string         `json:"id"`
	RepositoryID int64          `json:"repositoryId"`
	PluginID     string         `json:"pluginId"`
	Name         string         `json:"name"`
	Stage        string         `json:"stage"`
	Status       string         `json:"status"`
	Message      string         `json:"message"`
	Error        string         `json:"error,omitempty"`
	Result       map[string]any `json:"result,omitempty"`
	UpdatedAt    time.Time      `json:"updatedAt"`
}

func installStageMessage(stage string) string {
	switch stage {
	case "downloading":
		return "正在下载插件包…"
	case "validating":
		return "正在校验插件包…"
	case "installing":
		return "正在解压并写入插件文件…"
	case "initializing":
		return "正在初始化插件能力…"
	case "completed":
		return "安装完成"
	case "failed":
		return "安装失败"
	default:
		return "正在安装…"
	}
}

func (s *Server) createPluginInstallTask(repositoryID int64, pluginID, name string) *pluginInstallTask {
	id := fmt.Sprintf("%d-%s-%d", repositoryID, pluginID, time.Now().UnixNano())
	task := &pluginInstallTask{
		ID:         id,
		Repository: repositoryID,
		PluginID:   pluginID,
		Name:       name,
		Stage:      "downloading",
		Status:     "running",
		Message:    installStageMessage("downloading"),
		UpdatedAt:  time.Now().UTC(),
	}
	s.installs.mu.Lock()
	if s.installs.tasks == nil {
		s.installs.tasks = map[string]*pluginInstallTask{}
	}
	s.installs.tasks[id] = task
	s.installs.mu.Unlock()
	return task
}

func (s *Server) finishPluginInstallTask(task *pluginInstallTask) {
	s.installs.mu.Lock()
	defer s.installs.mu.Unlock()
	cutoff := time.Now().Add(-10 * time.Minute)
	for id, value := range s.installs.tasks {
		value.mu.RLock()
		updated := value.UpdatedAt
		status := value.Status
		value.mu.RUnlock()
		if status != "running" && updated.Before(cutoff) {
			delete(s.installs.tasks, id)
		}
	}
}

func (task *pluginInstallTask) setStage(stage string) {
	task.mu.Lock()
	defer task.mu.Unlock()
	if task.Status != "running" {
		return
	}
	task.Stage = stage
	task.Message = installStageMessage(stage)
	task.UpdatedAt = time.Now().UTC()
}

func (task *pluginInstallTask) complete(result map[string]any) {
	task.mu.Lock()
	defer task.mu.Unlock()
	task.Stage = "completed"
	task.Status = "completed"
	task.Message = installStageMessage("completed")
	task.Error = ""
	task.Result = result
	task.UpdatedAt = time.Now().UTC()
}

func (task *pluginInstallTask) fail(message string) {
	task.mu.Lock()
	defer task.mu.Unlock()
	task.Stage = "failed"
	task.Status = "failed"
	task.Message = installStageMessage("failed")
	task.Error = message
	task.UpdatedAt = time.Now().UTC()
}

func (task *pluginInstallTask) view() pluginInstallProgressView {
	task.mu.RLock()
	defer task.mu.RUnlock()
	return pluginInstallProgressView{
		ID:           task.ID,
		RepositoryID: task.Repository,
		PluginID:     task.PluginID,
		Name:         task.Name,
		Stage:        task.Stage,
		Status:       task.Status,
		Message:      task.Message,
		Error:        task.Error,
		Result:       task.Result,
		UpdatedAt:    task.UpdatedAt,
	}
}

func (s *Server) pluginInstallTask(id string) (*pluginInstallTask, bool) {
	s.installs.mu.Lock()
	defer s.installs.mu.Unlock()
	task, ok := s.installs.tasks[id]
	return task, ok
}

func (s *Server) handlePluginInstallProgress(w http.ResponseWriter, r *http.Request) {
	if !s.authenticate(w, r) {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "缺少安装任务 ID。")
		return
	}
	task, ok := s.pluginInstallTask(id)
	if !ok {
		writeError(w, http.StatusNotFound, "PLUGIN_INSTALL_NOT_FOUND", "安装任务不存在或已过期。")
		return
	}
	writeJSON(w, http.StatusOK, task.view())
}

func (s *Server) runPluginRepositoryInstall(parent context.Context, task *pluginInstallTask, row store.PluginRepository, pluginID string, entry repositoryEntry) {
	defer s.finishPluginInstallTask(task)
	ctx, cancel := context.WithTimeout(parent, 2*time.Minute)
	defer cancel()
	downloadURL := fmt.Sprintf("https://github.com/%s/%s/releases/download/%s/%s",
		url.PathEscape(row.Owner), url.PathEscape(row.Repo), url.PathEscape(entry.ReleaseTag), url.PathEscape(entry.Asset))
	body, err := downloadContext(ctx, downloadURL, 64<<20)
	if err != nil {
		task.fail("下载插件包失败。")
		return
	}
	task.setStage("validating")
	if entry.SHA256 != "" {
		sum := sha256.Sum256(body)
		if !strings.EqualFold(hex.EncodeToString(sum[:]), entry.SHA256) {
			task.fail("插件包校验失败。")
			return
		}
	}
	installed, err := s.plugins.InstallWithProgress(ctx, bytes.NewReader(body), int64(len(body)), row.URL, func(stage plugins.InstallStage) {
		task.setStage(string(stage))
	})
	if err != nil {
		task.fail(err.Error())
		return
	}
	task.complete(s.pluginView(*installed))
}
