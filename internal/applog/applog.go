package applog

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	MaxFileBytes = 5 * 1024 * 1024
	MaxBackups   = 10
)

type Level string

const (
	LevelDebug   Level = "debug"
	LevelInfo    Level = "info"
	LevelWarning Level = "warning"
	LevelError   Level = "error"
)

var taskKinds = map[string]bool{
	"inspection": true,
	"organize":   true,
	"reconcile":  true,
	"scan":       true,
	"cleanup":    true,
	"dedupe":     true,
	"rename":     true,
	"work":       true,
	"import":     true,
}

func ValidTaskKind(kind string) bool {
	return taskKinds[kind]
}

func ParseLevel(value string) (Level, bool) {
	switch Level(strings.ToLower(strings.TrimSpace(value))) {
	case LevelDebug:
		return LevelDebug, true
	case LevelInfo:
		return LevelInfo, true
	case LevelWarning:
		return LevelWarning, true
	case LevelError:
		return LevelError, true
	default:
		return "", false
	}
}

func (l Level) FileLabel() string {
	switch l {
	case LevelDebug:
		return "DEBUG"
	case LevelWarning:
		return "WARNING"
	case LevelError:
		return "ERROR"
	default:
		return "INFO"
	}
}

type Record struct {
	At       time.Time
	Level    Level
	Scope    string
	Message  string
	TaskType string
	TaskID   int64
}

func FormatLine(record Record) string {
	at := record.At
	if at.IsZero() {
		at = time.Now()
	}
	scope := strings.TrimSpace(record.Scope)
	if scope == "" {
		scope = "system"
	}
	message := strings.ReplaceAll(record.Message, "\r\n", " ")
	message = strings.ReplaceAll(message, "\n", " ")
	var builder strings.Builder
	fmt.Fprintf(&builder, "[%s] %s [%s]", record.Level.FileLabel(),
		at.Format("2006-01-02 15:04:05.000"), scope)
	if record.TaskType != "" && record.TaskID > 0 {
		fmt.Fprintf(&builder, " [task=%s:%d]", record.TaskType, record.TaskID)
	}
	fmt.Fprintf(&builder, " - %s", message)
	return builder.String()
}

type Writer struct {
	dir      string
	maxBytes int64
	backups  int
	console  io.Writer

	mu    sync.Mutex
	sizes map[string]int64
}

func NewWriter(logDir string) (*Writer, error) {
	if strings.TrimSpace(logDir) == "" {
		return nil, fmt.Errorf("log directory is required")
	}
	if err := os.MkdirAll(filepath.Join(logDir, "tasks"), 0o755); err != nil {
		return nil, err
	}
	return &Writer{
		dir:      logDir,
		maxBytes: MaxFileBytes,
		backups:  MaxBackups,
		console:  os.Stdout,
		sizes:    map[string]int64{},
	}, nil
}

func (w *Writer) Dir() string {
	return w.dir
}

func (w *Writer) SetConsole(writer io.Writer) {
	w.console = writer
}

func (w *Writer) Close() error {
	return nil
}

func (w *Writer) GlobalPath() string {
	return filepath.Join(w.dir, "drivevision.log")
}

func (w *Writer) TaskPath(kind string, id int64) (string, error) {
	if !ValidTaskKind(kind) {
		return "", fmt.Errorf("invalid task kind")
	}
	if id <= 0 {
		return "", fmt.Errorf("invalid task id")
	}
	return filepath.Join(w.dir, "tasks", kind, strconv.FormatInt(id, 10)+".log"), nil
}

func (w *Writer) WriteRecord(record Record) {
	if record.Level == "" {
		record.Level = LevelInfo
	}
	line := FormatLine(record) + "\n"
	w.mu.Lock()
	w.appendLocked(w.GlobalPath(), line)
	if record.TaskType != "" && record.TaskID > 0 && ValidTaskKind(record.TaskType) {
		if path, err := w.TaskPath(record.TaskType, record.TaskID); err == nil {
			w.appendLocked(path, line)
		}
	}
	console := w.console
	w.mu.Unlock()
	if console != nil {
		_, _ = io.WriteString(console, line)
	}
}

func (w *Writer) Debug(scope, message string, taskType string, taskID int64) {
	w.WriteRecord(Record{At: time.Now(), Level: LevelDebug, Scope: scope, Message: message, TaskType: taskType, TaskID: taskID})
}

func (w *Writer) Info(scope, message string, taskType string, taskID int64) {
	w.WriteRecord(Record{At: time.Now(), Level: LevelInfo, Scope: scope, Message: message, TaskType: taskType, TaskID: taskID})
}

func (w *Writer) Warning(scope, message string, taskType string, taskID int64) {
	w.WriteRecord(Record{At: time.Now(), Level: LevelWarning, Scope: scope, Message: message, TaskType: taskType, TaskID: taskID})
}

func (w *Writer) Error(scope, message string, taskType string, taskID int64) {
	w.WriteRecord(Record{At: time.Now(), Level: LevelError, Scope: scope, Message: message, TaskType: taskType, TaskID: taskID})
}

func (w *Writer) appendLocked(path, line string) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	size, known := w.sizes[path]
	if !known {
		if info, err := os.Stat(path); err == nil {
			size = info.Size()
		}
	}
	if size > 0 && size+int64(len(line)) > w.maxBytes {
		rotate(path, w.backups)
		size = 0
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	written, _ := file.WriteString(line)
	_ = file.Close()
	w.sizes[path] = size + int64(written)
}

func rotate(path string, backups int) {
	if backups <= 0 {
		_ = os.Remove(path)
		return
	}
	_ = os.Remove(fmt.Sprintf("%s.%d", path, backups))
	for index := backups - 1; index >= 1; index-- {
		_ = os.Rename(fmt.Sprintf("%s.%d", path, index), fmt.Sprintf("%s.%d", path, index+1))
	}
	_ = os.Rename(path, path+".1")
}

type Handler struct {
	writer *Writer
	scope  string
	level  slog.Leveler
	attrs  []slog.Attr
	group  string
}

func NewHandler(writer *Writer, scope string, level slog.Leveler) *Handler {
	if scope == "" {
		scope = "system"
	}
	return &Handler{writer: writer, scope: scope, level: level}
}

func (h *Handler) Enabled(_ context.Context, level slog.Level) bool {
	if h.level == nil {
		return level >= slog.LevelInfo
	}
	return level >= h.level.Level()
}

func (h *Handler) Handle(_ context.Context, record slog.Record) error {
	if h.writer == nil {
		return nil
	}
	scope := h.scope
	taskType := ""
	var taskID int64
	var details []string
	collect := func(attr slog.Attr) bool {
		key := attr.Key
		if h.group != "" {
			key = h.group + "." + key
		}
		switch key {
		case "scope":
			if text := strings.TrimSpace(attr.Value.String()); text != "" {
				scope = text
			}
			return true
		case "taskType":
			taskType = attr.Value.String()
			return true
		case "taskId", "taskID":
			taskID = attr.Value.Int64()
			return true
		}
		details = append(details, formatAttr(key, attr.Value))
		return true
	}
	for _, attr := range h.attrs {
		_ = collect(attr)
	}
	record.Attrs(collect)

	message := record.Message
	if len(details) > 0 {
		message = strings.TrimSpace(message + " " + strings.Join(details, " "))
	}
	level := LevelInfo
	switch {
	case record.Level >= slog.LevelError:
		level = LevelError
	case record.Level >= slog.LevelWarn:
		level = LevelWarning
	case record.Level <= slog.LevelDebug:
		level = LevelDebug
	}
	at := record.Time
	if at.IsZero() {
		at = time.Now()
	}
	h.writer.WriteRecord(Record{
		At: at, Level: level, Scope: scope, Message: message, TaskType: taskType, TaskID: taskID,
	})
	return nil
}

func (h *Handler) WithAttrs(attrs []slog.Attr) slog.Handler {
	clone := *h
	clone.attrs = append(append([]slog.Attr{}, h.attrs...), attrs...)
	return &clone
}

func (h *Handler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	clone := *h
	if clone.group == "" {
		clone.group = name
	} else {
		clone.group += "." + name
	}
	return &clone
}

func formatAttr(key string, value slog.Value) string {
	value = value.Resolve()
	switch value.Kind() {
	case slog.KindGroup:
		parts := make([]string, 0, len(value.Group()))
		for _, nested := range value.Group() {
			parts = append(parts, formatAttr(key+"."+nested.Key, nested.Value))
		}
		return strings.Join(parts, " ")
	case slog.KindString:
		return key + "=" + quoteValue(value.String())
	case slog.KindAny:
		if err, ok := value.Any().(error); ok {
			return key + "=" + quoteValue(err.Error())
		}
		return key + "=" + quoteValue(fmt.Sprint(value.Any()))
	default:
		return key + "=" + quoteValue(value.String())
	}
}

func quoteValue(value string) string {
	if value == "" {
		return `""`
	}
	if strings.ContainsAny(value, " \t\"=") {
		return strconv.Quote(value)
	}
	return value
}
