package diagnostics

import (
	"archive/zip"
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/version"
)

const (
	formatVersion    = 1
	ZipExtension     = ".zip"
	maxLogTotalBytes = int64(50) << 20
	maxLogFileBytes  = int64(20) << 20
	logsPrefix       = "logs"
	manifestEntry    = "manifest.json"
	summaryEntry     = "summary.json"
	readmeEntry      = "README.txt"
)

type Options struct {
	Destination string
	LogDir      string
	Summary     any
	Sensitive   []string
	Now         time.Time
}

type Result struct {
	Path      string    `json:"path"`
	Size      int64     `json:"size"`
	CreatedAt time.Time `json:"createdAt"`
}

type Manifest struct {
	Format      int       `json:"format"`
	AppVersion  string    `json:"appVersion"`
	GeneratedAt time.Time `json:"generatedAt"`
	GoVersion   string    `json:"goVersion"`
	OS          string    `json:"os"`
	Arch        string    `json:"arch"`
	NumCPU      int       `json:"numCpu"`
	LogFiles    []string  `json:"logFiles"`
	SkippedLogs []string  `json:"skippedLogs,omitempty"`
}

type logFile struct {
	path string
	name string
	size int64
}

// Create writes a diagnostics zip containing version information, the supplied
// non-sensitive summary and redacted log files. It never reads configuration,
// environment variables or credential files.
func Create(ctx context.Context, options Options) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	destination := strings.TrimSpace(options.Destination)
	if destination == "" {
		return Result{}, errors.New("请选择诊断包保存位置。")
	}
	if !strings.EqualFold(filepath.Ext(destination), ZipExtension) {
		destination += ZipExtension
	}
	absolute, err := filepath.Abs(destination)
	if err != nil {
		return Result{}, fmt.Errorf("解析诊断包保存位置失败：%w", err)
	}
	destination = absolute
	createdAt := options.Now
	if createdAt.IsZero() {
		createdAt = time.Now()
	}
	createdAt = createdAt.UTC()

	logs, skipped, err := collectLogs(options.LogDir)
	if err != nil {
		return Result{}, fmt.Errorf("读取日志目录失败：%w", err)
	}
	logNames := make([]string, 0, len(logs))
	for _, file := range logs {
		logNames = append(logNames, file.name)
	}

	dir := filepath.Dir(destination)
	temp, err := os.CreateTemp(dir, "."+filepath.Base(destination)+".tmp-*")
	if err != nil {
		return Result{}, fmt.Errorf("创建诊断包临时文件失败：%w", err)
	}
	tempPath := temp.Name()
	renamed := false
	defer func() {
		if renamed {
			return
		}
		_ = temp.Close()
		_ = os.Remove(tempPath)
	}()

	archive := zip.NewWriter(temp)
	manifest := Manifest{
		Format: formatVersion, AppVersion: version.Version, GeneratedAt: createdAt,
		GoVersion: runtime.Version(), OS: runtime.GOOS, Arch: runtime.GOARCH, NumCPU: runtime.NumCPU(),
		LogFiles: logNames, SkippedLogs: skipped,
	}
	if err := writeJSONEntry(archive, manifestEntry, manifest); err != nil {
		return Result{}, err
	}
	summary := options.Summary
	if summary == nil {
		summary = map[string]any{}
	}
	if err := writeJSONEntry(archive, summaryEntry, summary); err != nil {
		return Result{}, err
	}
	if err := writeEntry(archive, readmeEntry, []byte(readmeText)); err != nil {
		return Result{}, err
	}
	for _, file := range logs {
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		if err := writeLogEntry(archive, file, options.Sensitive); err != nil {
			return Result{}, fmt.Errorf("写入诊断日志失败：%w", err)
		}
	}
	if err := archive.Close(); err != nil {
		return Result{}, fmt.Errorf("写入诊断包失败：%w", err)
	}
	if err := temp.Sync(); err != nil {
		return Result{}, fmt.Errorf("写入诊断包失败：%w", err)
	}
	info, err := temp.Stat()
	if err != nil {
		return Result{}, fmt.Errorf("读取诊断包信息失败：%w", err)
	}
	if err := temp.Close(); err != nil {
		return Result{}, fmt.Errorf("写入诊断包失败：%w", err)
	}
	if err := os.Rename(tempPath, destination); err != nil {
		return Result{}, fmt.Errorf("保存诊断包失败：%w", err)
	}
	renamed = true
	return Result{Path: destination, Size: info.Size(), CreatedAt: createdAt}, nil
}

func collectLogs(root string) ([]logFile, []string, error) {
	if strings.TrimSpace(root) == "" {
		return nil, nil, nil
	}
	if _, err := os.Stat(root); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil, nil
		}
		return nil, nil, err
	}
	var all []logFile
	err := filepath.WalkDir(root, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 || !entry.Type().IsRegular() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(root, current)
		if err != nil {
			return err
		}
		all = append(all, logFile{
			path: current,
			name: logsPrefix + "/" + filepath.ToSlash(relative),
			size: info.Size(),
		})
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	sort.Slice(all, func(left, right int) bool { return all[left].name < all[right].name })
	included := make([]logFile, 0, len(all))
	var skipped []string
	var total int64
	for _, file := range all {
		if file.size > maxLogFileBytes || total+file.size > maxLogTotalBytes {
			skipped = append(skipped, file.name)
			continue
		}
		included = append(included, file)
		total += file.size
	}
	return included, skipped, nil
}

func writeJSONEntry(archive *zip.Writer, name string, value any) error {
	body, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	body = append(body, '\n')
	return writeEntry(archive, name, body)
}

func writeEntry(archive *zip.Writer, name string, body []byte) error {
	writer, err := archive.Create(name)
	if err != nil {
		return err
	}
	_, err = writer.Write(body)
	return err
}

func writeLogEntry(archive *zip.Writer, file logFile, sensitive []string) error {
	source, err := os.Open(file.path)
	if err != nil {
		return err
	}
	defer source.Close()
	writer, err := archive.Create(file.name)
	if err != nil {
		return err
	}
	reader := bufio.NewReader(source)
	for {
		line, readErr := reader.ReadString('\n')
		if line != "" {
			if _, err := io.WriteString(writer, SanitizeText(line, sensitive)); err != nil {
				return err
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return nil
			}
			return readErr
		}
	}
}

const readmeText = "盘影诊断包\n" +
	"\n" +
	"- manifest.json：版本与运行环境信息。\n" +
	"- summary.json：不含凭据的运行摘要与数据计数。\n" +
	"- logs/：已脱敏的应用日志（令牌、Cookie、correct horse battery、密钥等已替换为 [REDACTED]）。\n" +
	"\n" +
	"诊断包仅在用户主动导出时生成，不会自动上传，也不包含数据库、secret.key、api-token、插件配置、账号凭据、数据库连接或环境变量。\n"
