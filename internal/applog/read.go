package applog

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	MaxTailBytes = 2 * 1024 * 1024
	MaxEntries   = 2000
)

var linePattern = regexp.MustCompile(`^\[(DEBUG|INFO|WARNING|ERROR)\] (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) \[([^\]]+)\](?: \[task=([A-Za-z0-9_-]+):(\d+)\])? - (.*)$`)

type Entry struct {
	ID        string     `json:"id"`
	Level     string     `json:"level"`
	Scope     string     `json:"scope,omitempty"`
	TaskType  string     `json:"taskType,omitempty"`
	TaskID    *int64     `json:"taskId,omitempty"`
	Message   string     `json:"message"`
	Line      string     `json:"line"`
	CreatedAt *time.Time `json:"createdAt,omitempty"`
	Raw       bool       `json:"raw,omitempty"`
}

type Counts struct {
	Debug   int `json:"debug"`
	Info    int `json:"info"`
	Warning int `json:"warning"`
	Error   int `json:"error"`
}

type ScopeCount struct {
	Scope string `json:"scope"`
	Count int    `json:"count"`
}

type Query struct {
	TaskType string
	TaskID   int64
	Level    Level
	Scope    string
	Keyword  string
	Limit    int
}

type Snapshot struct {
	Entries      []Entry      `json:"entries"`
	Counts       Counts       `json:"counts"`
	Scopes       []ScopeCount `json:"scopes"`
	ScannedBytes int64        `json:"scannedBytes"`
	Truncated    bool         `json:"truncated"`
	Cursor       string       `json:"cursor"`
}

func ParseLine(line, id string) Entry {
	matches := linePattern.FindStringSubmatch(line)
	if matches == nil {
		return Entry{ID: id, Message: line, Line: line, Raw: true}
	}
	parsedAt, err := time.ParseInLocation("2006-01-02 15:04:05.000", matches[2], time.Local)
	entry := Entry{
		ID:      id,
		Level:   strings.ToLower(matches[1]),
		Scope:   matches[3],
		Message: matches[6],
		Line:    line,
	}
	if err == nil {
		entry.CreatedAt = &parsedAt
	}
	if matches[4] != "" {
		entry.TaskType = matches[4]
	}
	if matches[5] != "" {
		if taskID, err := strconv.ParseInt(matches[5], 10, 64); err == nil {
			entry.TaskID = &taskID
		}
	}
	return entry
}

func (w *Writer) Snapshot(query Query) (Snapshot, error) {
	path, err := w.resolvePath(query.TaskType, query.TaskID)
	if err != nil {
		return Snapshot{}, err
	}
	lines, cursor, scanned, truncated, err := readTail(path, MaxTailBytes)
	if err != nil {
		return Snapshot{}, err
	}
	result := Snapshot{
		Entries:      []Entry{},
		Scopes:       []ScopeCount{},
		ScannedBytes: scanned,
		Truncated:    truncated,
		Cursor:       strconv.FormatInt(cursor, 10),
	}
	keyword := strings.ToLower(strings.TrimSpace(query.Keyword))
	scopeCounts := map[string]int{}
	filtered := make([]Entry, 0, len(lines))
	for _, line := range lines {
		entry := ParseLine(line.text, strconv.FormatInt(line.offset, 10))
		if !entry.Raw {
			switch Level(entry.Level) {
			case LevelDebug:
				result.Counts.Debug++
			case LevelInfo:
				result.Counts.Info++
			case LevelWarning:
				result.Counts.Warning++
			case LevelError:
				result.Counts.Error++
			}
			scopeCounts[entry.Scope]++
		}
		if !matchesQuery(entry, query, keyword) {
			continue
		}
		filtered = append(filtered, entry)
	}
	limit := query.Limit
	if limit <= 0 || limit > MaxEntries {
		limit = MaxEntries
	}
	if len(filtered) > limit {
		filtered = filtered[len(filtered)-limit:]
	}
	for left, right := 0, len(filtered)-1; left < right; left, right = left+1, right-1 {
		filtered[left], filtered[right] = filtered[right], filtered[left]
	}
	result.Entries = filtered
	for scope, count := range scopeCounts {
		result.Scopes = append(result.Scopes, ScopeCount{Scope: scope, Count: count})
	}
	sort.Slice(result.Scopes, func(left, right int) bool {
		if result.Scopes[left].Count != result.Scopes[right].Count {
			return result.Scopes[left].Count > result.Scopes[right].Count
		}
		return result.Scopes[left].Scope < result.Scopes[right].Scope
	})
	return result, nil
}

func (w *Writer) Follow(ctx context.Context, query Query, cursor string, onBatch func(entries []Entry, cursor string) error, onHeartbeat func() error) error {
	path, err := w.resolvePath(query.TaskType, query.TaskID)
	if err != nil {
		return err
	}
	keyword := strings.ToLower(strings.TrimSpace(query.Keyword))
	var offset int64
	if strings.TrimSpace(cursor) == "" {
		if info, err := os.Stat(path); err == nil {
			offset = info.Size()
		}
	} else if parsed, err := strconv.ParseInt(cursor, 10, 64); err == nil && parsed >= 0 {
		offset = parsed
	}
	pending := ""
	poll := func() error {
		info, err := os.Stat(path)
		if err != nil {
			return nil
		}
		size := info.Size()
		if offset > size {
			offset = 0
			pending = ""
		}
		if size <= offset {
			return nil
		}
		file, err := os.Open(path)
		if err != nil {
			return nil
		}
		buffer := make([]byte, size-offset)
		read, _ := file.ReadAt(buffer, offset)
		_ = file.Close()
		if read <= 0 {
			return nil
		}
		offset += int64(read)
		pending += string(buffer[:read])
		entries := []Entry{}
		for {
			index := strings.IndexByte(pending, '\n')
			if index < 0 {
				break
			}
			lineStart := offset - int64(len(pending))
			line := strings.TrimSuffix(pending[:index], "\r")
			pending = pending[index+1:]
			if strings.TrimSpace(line) == "" {
				continue
			}
			entry := ParseLine(line, strconv.FormatInt(lineStart, 10))
			if matchesQuery(entry, query, keyword) {
				entries = append(entries, entry)
			}
		}
		if len(entries) == 0 || onBatch == nil {
			return nil
		}
		return onBatch(entries, strconv.FormatInt(offset-int64(len(pending)), 10))
	}
	if err := poll(); err != nil {
		return err
	}
	pollTicker := time.NewTicker(500 * time.Millisecond)
	defer pollTicker.Stop()
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-pollTicker.C:
			if err := poll(); err != nil {
				return err
			}
		case <-heartbeat.C:
			if onHeartbeat != nil {
				if err := onHeartbeat(); err != nil {
					return err
				}
			}
		}
	}
}

func (w *Writer) resolvePath(taskType string, taskID int64) (string, error) {
	if taskType == "" && taskID <= 0 {
		return w.GlobalPath(), nil
	}
	if !ValidTaskKind(taskType) || taskID <= 0 {
		return "", fmt.Errorf("invalid task reference")
	}
	return w.TaskPath(taskType, taskID)
}

func matchesQuery(entry Entry, query Query, keyword string) bool {
	if entry.Raw {
		if query.Level != "" || query.Scope != "" {
			return false
		}
		if keyword != "" && !strings.Contains(strings.ToLower(entry.Line), keyword) {
			return false
		}
		return true
	}
	if query.Level != "" && entry.Level != string(query.Level) {
		return false
	}
	if query.Scope != "" && entry.Scope != query.Scope {
		return false
	}
	if keyword != "" && !strings.Contains(strings.ToLower(entry.Message), keyword) {
		return false
	}
	return true
}

type rawLine struct {
	text   string
	offset int64
}

func readTail(path string, maxBytes int64) ([]rawLine, int64, int64, bool, error) {
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, 0, 0, false, nil
		}
		return nil, 0, 0, false, err
	}
	size := info.Size()
	if size == 0 {
		return nil, 0, 0, false, nil
	}
	start := int64(0)
	truncated := false
	if maxBytes > 0 && size > maxBytes {
		start = size - maxBytes
		truncated = true
	}
	buffer := make([]byte, size-start)
	file, err := os.Open(path)
	if err != nil {
		return nil, 0, 0, false, err
	}
	read, readErr := file.ReadAt(buffer, start)
	_ = file.Close()
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		return nil, 0, 0, false, readErr
	}
	buffer = buffer[:read]
	scanned := int64(read)
	baseOffset := start
	if start > 0 {
		index := bytes.IndexByte(buffer, '\n')
		if index < 0 {
			return nil, size, scanned, truncated, nil
		}
		buffer = buffer[index+1:]
		baseOffset = start + int64(index) + 1
	}
	lines := []rawLine{}
	position := 0
	for position < len(buffer) {
		index := bytes.IndexByte(buffer[position:], '\n')
		if index < 0 {
			break
		}
		text := strings.TrimSuffix(string(buffer[position:position+index]), "\r")
		if strings.TrimSpace(text) != "" {
			lines = append(lines, rawLine{text: text, offset: baseOffset + int64(position)})
		}
		position += index + 1
	}
	cursor := baseOffset + int64(position)
	return lines, cursor, scanned, truncated, nil
}
