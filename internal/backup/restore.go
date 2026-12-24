package backup

import (
	"archive/tar"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

const (
	preRestoreDirName = "pre-restore"
	snapshotMetadata  = "snapshot.json"
	maxRestoreBytes   = int64(8) << 30
)

var requiredTables = []string{"users", "app_setting"}

type RestorePaths struct {
	DataDir       string
	SQLitePath    string
	SecretKeyPath string
	AvatarDir     string
	PluginDir     string
}

type Staged struct {
	Dir      string   `json:"-"`
	Manifest Manifest `json:"manifest"`
}

type StepError struct {
	Step string
	Err  error
}

func (e *StepError) Error() string { return e.Step + "：" + e.Err.Error() }

func (e *StepError) Unwrap() error { return e.Err }

type snapshotMetadataJSON struct {
	CreatedAt time.Time `json:"createdAt"`
	Reason    string    `json:"reason"`
}

// Stage decrypts and validates a backup into a temporary directory without
// touching live data. The caller owns the returned directory and must remove
// it with os.RemoveAll when done.
func Stage(ctx context.Context, backupPath, password, stagingParent string) (*Staged, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(stagingParent) == "" {
		return nil, errors.New("恢复暂存目录为空。")
	}
	if err := os.MkdirAll(stagingParent, 0o700); err != nil {
		return nil, fmt.Errorf("创建恢复暂存目录失败：%w", err)
	}
	dir, err := os.MkdirTemp(stagingParent, ".restore-*")
	if err != nil {
		return nil, fmt.Errorf("创建恢复暂存目录失败：%w", err)
	}
	staged := &Staged{Dir: dir}
	ok := false
	defer func() {
		if !ok {
			_ = os.RemoveAll(dir)
		}
	}()

	archive, err := OpenArchive(backupPath, password)
	if err != nil {
		return nil, err
	}
	defer archive.Close()

	seen := map[string]bool{}
	var total int64
	var manifestBody []byte
	for {
		header, err := archive.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if errors.Is(err, ErrInvalidPassword) || errors.Is(err, ErrCorrupt) || errors.Is(err, ErrUnsupportedVersion) || errors.Is(err, ErrNotBackup) {
				return nil, err
			}
			return nil, fmt.Errorf("读取备份内容失败：%w", err)
		}
		name, err := validateRestoreEntryName(header.Name)
		if err != nil {
			return nil, err
		}
		if seen[name] {
			return nil, fmt.Errorf("备份包含重复条目：%s", name)
		}
		seen[name] = true
		if header.Typeflag != tar.TypeReg && header.Typeflag != tar.TypeRegA {
			return nil, fmt.Errorf("备份条目 %s 不是普通文件。", name)
		}
		if header.Size < 0 || header.Size > maxRestoreBytes-total {
			return nil, errors.New("备份内容过大，无法恢复。")
		}
		total += header.Size
		target := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return nil, fmt.Errorf("创建恢复暂存文件失败：%w", err)
		}
		file, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return nil, fmt.Errorf("创建恢复暂存文件失败：%w", err)
		}
		if _, err := io.Copy(file, io.LimitReader(archive, header.Size)); err != nil {
			file.Close()
			return nil, fmt.Errorf("写入恢复暂存文件失败：%w", err)
		}
		if err := file.Close(); err != nil {
			return nil, fmt.Errorf("写入恢复暂存文件失败：%w", err)
		}
		if name == manifestEntry {
			manifestBody, err = os.ReadFile(target)
			if err != nil {
				return nil, fmt.Errorf("读取恢复清单失败：%w", err)
			}
		}
	}

	if len(manifestBody) == 0 {
		return nil, errors.New("备份缺少 manifest.json。")
	}
	if err := json.Unmarshal(manifestBody, &staged.Manifest); err != nil {
		return nil, errors.New("备份 manifest.json 无效。")
	}
	if staged.Manifest.Format != currentFormat {
		return nil, ErrUnsupportedVersion
	}
	for _, required := range []string{manifestEntry, databaseEntry, secretKeyEntry} {
		if !seen[required] {
			return nil, fmt.Errorf("备份缺少必要文件：%s", required)
		}
	}
	if err := validateStagedSecretKey(filepath.Join(dir, secretKeyEntry)); err != nil {
		return nil, err
	}
	if err := validateStagedDatabase(ctx, dir, filepath.Join(dir, databaseEntry)); err != nil {
		return nil, err
	}
	for _, name := range []string{avatarPrefix, pluginPrefix} {
		if err := os.MkdirAll(filepath.Join(dir, name), 0o755); err != nil {
			return nil, fmt.Errorf("创建恢复暂存目录失败：%w", err)
		}
	}
	ok = true
	return staged, nil
}

func validateRestoreEntryName(raw string) (string, error) {
	name := path.Clean(strings.TrimSpace(raw))
	if name == "." || name == "" || strings.HasPrefix(name, "/") || strings.Contains(name, "\\") {
		return "", fmt.Errorf("备份包含非法条目：%s", raw)
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".." || part == "" {
			return "", fmt.Errorf("备份包含非法条目：%s", raw)
		}
	}
	switch {
	case name == manifestEntry || name == databaseEntry || name == secretKeyEntry:
		return name, nil
	case strings.HasPrefix(name, avatarPrefix+"/") || strings.HasPrefix(name, pluginPrefix+"/"):
		return name, nil
	default:
		return "", fmt.Errorf("备份包含无法识别的条目：%s", raw)
	}
}

func validateStagedSecretKey(path string) error {
	body, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("读取恢复后的密钥失败：%w", err)
	}
	value := strings.TrimSpace(string(body))
	if len(value) != 64 {
		return errors.New("备份中的 secret.key 无效。")
	}
	if _, err := hex.DecodeString(value); err != nil {
		return errors.New("备份中的 secret.key 无效。")
	}
	return nil
}

func validateStagedDatabase(ctx context.Context, dir, databasePath string) error {
	if err := verifySQLiteHeader(databasePath); err != nil {
		return errors.New("备份中的数据库文件无效。")
	}
	db, err := store.Open(&config.Config{DataDir: dir, SQLitePath: databasePath})
	if err != nil {
		return fmt.Errorf("无法打开备份中的数据库：%w", err)
	}
	defer db.Close()
	sqlDB, err := db.DB.DB()
	if err != nil {
		return errors.New("无法读取备份中的数据库。")
	}
	var check string
	if err := sqlDB.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&check); err != nil {
		return errors.New("备份中的数据库未通过完整性检查。")
	}
	if !strings.EqualFold(check, "ok") {
		return fmt.Errorf("备份中的数据库未通过完整性检查：%s", check)
	}
	for _, table := range requiredTables {
		var count int
		if err := sqlDB.QueryRowContext(ctx,
			"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", table).Scan(&count); err != nil {
			return errors.New("无法校验备份中的数据库结构。")
		}
		if count != 1 {
			return fmt.Errorf("备份中的数据库缺少必要数据表：%s", table)
		}
	}
	return nil
}

// SnapshotCurrent copies the live data that a restore replaces into
// backups/pre-restore/<timestamp>-* so a failed restore can roll back.
func SnapshotCurrent(paths RestorePaths) (string, error) {
	if strings.TrimSpace(paths.DataDir) == "" {
		return "", errors.New("数据目录为空。")
	}
	root := filepath.Join(paths.DataDir, "backups", preRestoreDirName)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", fmt.Errorf("创建恢复前快照目录失败：%w", err)
	}
	dir, err := os.MkdirTemp(root, time.Now().Format("20060102-150405")+"-*")
	if err != nil {
		return "", fmt.Errorf("创建恢复前快照目录失败：%w", err)
	}
	ok := false
	defer func() {
		if !ok {
			_ = os.RemoveAll(dir)
		}
	}()
	metadata, err := json.MarshalIndent(snapshotMetadataJSON{CreatedAt: time.Now().UTC(), Reason: "pre-restore"}, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(dir, snapshotMetadata), metadata, 0o600); err != nil {
		return "", fmt.Errorf("写入恢复前快照信息失败：%w", err)
	}
	if err := copyFile(paths.SQLitePath, filepath.Join(dir, databaseEntry)); err != nil {
		return "", fmt.Errorf("快照当前数据库失败：%w", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := copyFileIfExists(paths.SQLitePath+suffix, filepath.Join(dir, databaseEntry+suffix)); err != nil {
			return "", fmt.Errorf("快照当前数据库日志失败：%w", err)
		}
	}
	if err := copyFile(paths.SecretKeyPath, filepath.Join(dir, secretKeyEntry)); err != nil {
		return "", fmt.Errorf("快照当前密钥失败：%w", err)
	}
	if err := copyTree(paths.AvatarDir, filepath.Join(dir, avatarPrefix)); err != nil {
		return "", fmt.Errorf("快照当前头像失败：%w", err)
	}
	if err := copyTree(paths.PluginDir, filepath.Join(dir, pluginPrefix)); err != nil {
		return "", fmt.Errorf("快照当前插件失败：%w", err)
	}
	ok = true
	return dir, nil
}

// ApplyStaged replaces the live database, secret key, avatars and plugins with
// the staged restore content. On error the caller must call Rollback with the
// pre-restore snapshot.
func ApplyStaged(ctx context.Context, stagedDir string, paths RestorePaths) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := replaceDatabase(ctx, filepath.Join(stagedDir, databaseEntry), paths.SQLitePath); err != nil {
		return &StepError{Step: "替换数据库", Err: err}
	}
	if err := replaceFile(ctx, filepath.Join(stagedDir, secretKeyEntry), paths.SecretKeyPath); err != nil {
		return &StepError{Step: "替换密钥", Err: err}
	}
	if err := replaceDir(ctx, filepath.Join(stagedDir, avatarPrefix), paths.AvatarDir); err != nil {
		return &StepError{Step: "替换头像", Err: err}
	}
	if err := replaceDir(ctx, filepath.Join(stagedDir, pluginPrefix), paths.PluginDir); err != nil {
		return &StepError{Step: "替换插件", Err: err}
	}
	return nil
}

// Rollback restores the live data from a pre-restore snapshot. All steps are
// attempted even when an earlier one fails.
func Rollback(snapshotDir string, paths RestorePaths) error {
	var errs []error
	ctx := context.Background()
	if err := replaceDatabase(ctx, filepath.Join(snapshotDir, databaseEntry), paths.SQLitePath); err != nil {
		errs = append(errs, &StepError{Step: "回滚数据库", Err: err})
	} else {
		for _, suffix := range []string{"-wal", "-shm"} {
			if err := copyFileIfExists(filepath.Join(snapshotDir, databaseEntry+suffix), paths.SQLitePath+suffix); err != nil {
				errs = append(errs, &StepError{Step: "回滚数据库日志", Err: err})
			}
		}
	}
	if err := replaceFile(ctx, filepath.Join(snapshotDir, secretKeyEntry), paths.SecretKeyPath); err != nil {
		errs = append(errs, &StepError{Step: "回滚密钥", Err: err})
	}
	if err := replaceDir(ctx, filepath.Join(snapshotDir, avatarPrefix), paths.AvatarDir); err != nil {
		errs = append(errs, &StepError{Step: "回滚头像", Err: err})
	}
	if err := replaceDir(ctx, filepath.Join(snapshotDir, pluginPrefix), paths.PluginDir); err != nil {
		errs = append(errs, &StepError{Step: "回滚插件", Err: err})
	}
	return errors.Join(errs...)
}

func replaceDatabase(ctx context.Context, source, livePath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if _, err := os.Stat(source); err != nil {
		return fmt.Errorf("读取数据库文件失败：%w", err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Remove(livePath + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("移除当前数据库文件失败：%w", err)
		}
	}
	return replaceFile(ctx, source, livePath)
}

func replaceFile(ctx context.Context, source, livePath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := os.Stat(source)
	if err != nil {
		return fmt.Errorf("读取快照文件失败：%w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("快照文件不是普通文件。")
	}
	if err := os.MkdirAll(filepath.Dir(livePath), 0o755); err != nil {
		return fmt.Errorf("创建目标目录失败：%w", err)
	}
	temp, err := os.CreateTemp(filepath.Dir(livePath), "."+filepath.Base(livePath)+".restore-*")
	if err != nil {
		return fmt.Errorf("创建替换临时文件失败：%w", err)
	}
	tempPath := temp.Name()
	renamed := false
	defer func() {
		if !renamed {
			_ = temp.Close()
			_ = os.Remove(tempPath)
		}
	}()
	if err := copyFileContents(source, temp); err != nil {
		return err
	}
	if err := temp.Sync(); err != nil {
		return fmt.Errorf("写入替换临时文件失败：%w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("写入替换临时文件失败：%w", err)
	}
	if err := os.Rename(tempPath, livePath); err != nil {
		return fmt.Errorf("替换目标文件失败：%w", err)
	}
	renamed = true
	return nil
}

func replaceDir(ctx context.Context, sourceDir, liveDir string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := os.Stat(sourceDir)
	if err != nil {
		return fmt.Errorf("读取快照目录失败：%w", err)
	}
	if !info.IsDir() {
		return errors.New("快照目录无效。")
	}
	parent := filepath.Dir(liveDir)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return fmt.Errorf("创建目标目录失败：%w", err)
	}
	tempDir, err := os.MkdirTemp(parent, "."+filepath.Base(liveDir)+".restore-*")
	if err != nil {
		return fmt.Errorf("创建替换临时目录失败：%w", err)
	}
	swapped := false
	defer func() {
		if !swapped {
			_ = os.RemoveAll(tempDir)
		}
	}()
	if err := copyTreeContents(sourceDir, tempDir); err != nil {
		return fmt.Errorf("复制目录内容失败：%w", err)
	}
	if err := os.RemoveAll(liveDir); err != nil {
		return fmt.Errorf("移除当前目录失败：%w", err)
	}
	if err := os.Rename(tempDir, liveDir); err != nil {
		return fmt.Errorf("替换目标目录失败：%w", err)
	}
	swapped = true
	return nil
}

func copyTree(source, destination string) error {
	if err := os.MkdirAll(destination, 0o755); err != nil {
		return err
	}
	if _, err := os.Stat(source); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	return copyTreeContents(source, destination)
}

func copyTreeContents(source, destination string) error {
	info, err := os.Stat(source)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("源路径不是目录。")
	}
	return filepath.WalkDir(source, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if current == source {
			return nil
		}
		relative, err := filepath.Rel(source, current)
		if err != nil {
			return err
		}
		target := filepath.Join(destination, relative)
		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if entry.Type()&os.ModeSymlink != 0 || !entry.Type().IsRegular() {
			return nil
		}
		return copyFile(current, target)
	})
}

func copyFile(source, destination string) error {
	info, err := os.Stat(source)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("源文件不是普通文件。")
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return err
	}
	file, err := os.OpenFile(destination, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return err
	}
	if err := copyFileContents(source, file); err != nil {
		file.Close()
		return err
	}
	return file.Close()
}

func copyFileIfExists(source, destination string) error {
	if _, err := os.Stat(source); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	return copyFile(source, destination)
}

func copyFileContents(source string, destination io.Writer) error {
	file, err := os.Open(source)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = io.Copy(destination, file)
	return err
}
