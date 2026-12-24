package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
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

	"github.com/zolanx/drivevision/internal/version"
)

const (
	BackupExtension = ".dvbackup"
	MinPasswordLen  = 8

	manifestEntry  = "manifest.json"
	databaseEntry  = "drivevision.db"
	secretKeyEntry = "secret.key"
	avatarPrefix   = "avatars"
	pluginPrefix   = "plugins"
)

type Options struct {
	DataDir       string
	SQLitePath    string
	SecretKeyPath string
	AvatarDir     string
	PluginDir     string
	Destination   string
	Password      string
}

type Result struct {
	Path      string    `json:"path"`
	Size      int64     `json:"size"`
	CreatedAt time.Time `json:"createdAt"`
}

type Manifest struct {
	Format     int       `json:"format"`
	AppVersion string    `json:"appVersion"`
	CreatedAt  time.Time `json:"createdAt"`
	Database   string    `json:"database"`
	SecretKey  string    `json:"secretKey"`
}

// verifyBackupArchive is a seam for tests to simulate a failed post-write check.
var verifyBackupArchive = verifyArchiveFile

func Create(ctx context.Context, db *sql.DB, options Options) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	if db == nil {
		return Result{}, errors.New("数据库连接不可用。")
	}
	destination := strings.TrimSpace(options.Destination)
	if destination == "" {
		return Result{}, errors.New("请选择备份保存位置。")
	}
	if !strings.EqualFold(filepath.Ext(destination), BackupExtension) {
		destination += BackupExtension
	}
	absolute, err := filepath.Abs(destination)
	if err != nil {
		return Result{}, fmt.Errorf("解析备份保存位置失败：%w", err)
	}
	destination = absolute
	if len([]rune(options.Password)) < MinPasswordLen {
		return Result{}, fmt.Errorf("备份密码至少需要 %d 个字符。", MinPasswordLen)
	}
	if strings.TrimSpace(options.SQLitePath) == "" {
		return Result{}, errors.New("数据库文件路径为空。")
	}
	if strings.TrimSpace(options.SecretKeyPath) == "" {
		return Result{}, errors.New("密钥文件路径为空。")
	}
	if _, err := os.Stat(options.SecretKeyPath); err != nil {
		return Result{}, fmt.Errorf("读取密钥文件失败：%w", err)
	}

	snapshotDir, err := os.MkdirTemp("", "drivevision-backup-*")
	if err != nil {
		return Result{}, fmt.Errorf("创建备份临时目录失败：%w", err)
	}
	defer os.RemoveAll(snapshotDir)
	snapshotPath := filepath.Join(snapshotDir, databaseEntry)
	if err := snapshotDatabase(ctx, db, snapshotPath); err != nil {
		return Result{}, err
	}
	if err := verifySQLiteHeader(snapshotPath); err != nil {
		return Result{}, err
	}

	destinationDir := filepath.Dir(destination)
	temp, err := os.CreateTemp(destinationDir, "."+filepath.Base(destination)+".tmp-*")
	if err != nil {
		return Result{}, fmt.Errorf("创建备份临时文件失败：%w", err)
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

	createdAt := time.Now().UTC()
	if err := writeArchive(ctx, temp, options, snapshotPath, createdAt); err != nil {
		return Result{}, err
	}
	if err := temp.Sync(); err != nil {
		return Result{}, fmt.Errorf("写入备份文件失败：%w", err)
	}
	info, err := temp.Stat()
	if err != nil {
		return Result{}, fmt.Errorf("读取备份文件信息失败：%w", err)
	}
	if err := temp.Close(); err != nil {
		return Result{}, fmt.Errorf("写入备份文件失败：%w", err)
	}
	if err := verifyBackupArchive(tempPath, options.Password); err != nil {
		return Result{}, fmt.Errorf("校验备份文件失败：%w", err)
	}
	if err := os.Rename(tempPath, destination); err != nil {
		return Result{}, fmt.Errorf("保存备份文件失败：%w", err)
	}
	renamed = true
	return Result{Path: destination, Size: info.Size(), CreatedAt: createdAt}, nil
}

func snapshotDatabase(ctx context.Context, db *sql.DB, destination string) error {
	if _, err := db.ExecContext(ctx, "VACUUM INTO ?", destination); err != nil {
		return fmt.Errorf("创建数据库一致性快照失败：%w", err)
	}
	return nil
}

func verifySQLiteHeader(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("读取数据库快照失败：%w", err)
	}
	defer file.Close()
	header := make([]byte, 16)
	if _, err := io.ReadFull(file, header); err != nil {
		return errors.New("数据库快照无效。")
	}
	if string(header) != "SQLite format 3\x00" {
		return errors.New("数据库快照无效。")
	}
	return nil
}

func writeArchive(ctx context.Context, dst io.Writer, options Options, snapshotPath string, createdAt time.Time) error {
	encrypted, err := newEncryptWriter(dst, options.Password)
	if err != nil {
		return fmt.Errorf("初始化备份加密失败：%w", err)
	}
	compressed := gzip.NewWriter(encrypted)
	archive := tar.NewWriter(compressed)

	manifest := Manifest{
		Format: currentFormat, AppVersion: version.Version, CreatedAt: createdAt,
		Database: databaseEntry, SecretKey: secretKeyEntry,
	}
	manifestBody, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	if err := addTarReader(archive, manifestEntry, manifestBody, createdAt, 0o600); err != nil {
		return err
	}
	if err := addTarFile(archive, databaseEntry, snapshotPath, createdAt); err != nil {
		return err
	}
	if err := addTarFile(archive, secretKeyEntry, options.SecretKeyPath, createdAt); err != nil {
		return err
	}
	if err := addTarTree(ctx, archive, options.AvatarDir, avatarPrefix, false, createdAt); err != nil {
		return err
	}
	if err := addTarTree(ctx, archive, options.PluginDir, pluginPrefix, true, createdAt); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := archive.Close(); err != nil {
		return fmt.Errorf("打包备份内容失败：%w", err)
	}
	if err := compressed.Close(); err != nil {
		return fmt.Errorf("压缩备份内容失败：%w", err)
	}
	if err := encrypted.Close(); err != nil {
		return fmt.Errorf("加密备份内容失败：%w", err)
	}
	return nil
}

func addTarReader(archive *tar.Writer, name string, body []byte, modTime time.Time, mode int64) error {
	header := &tar.Header{
		Name: name, Mode: mode, Size: int64(len(body)), ModTime: modTime, Typeflag: tar.TypeReg,
	}
	if err := archive.WriteHeader(header); err != nil {
		return fmt.Errorf("写入备份条目 %s 失败：%w", name, err)
	}
	if _, err := archive.Write(body); err != nil {
		return fmt.Errorf("写入备份条目 %s 失败：%w", name, err)
	}
	return nil
}

func addTarFile(archive *tar.Writer, name, source string, createdAt time.Time) error {
	info, err := os.Stat(source)
	if err != nil {
		return fmt.Errorf("读取备份文件 %s 失败：%w", name, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("备份文件 %s 不是普通文件。", name)
	}
	header := &tar.Header{
		Name: name, Mode: int64(info.Mode().Perm()), Size: info.Size(), ModTime: info.ModTime(), Typeflag: tar.TypeReg,
	}
	if err := archive.WriteHeader(header); err != nil {
		return fmt.Errorf("写入备份条目 %s 失败：%w", name, err)
	}
	file, err := os.Open(source)
	if err != nil {
		return fmt.Errorf("读取备份文件 %s 失败：%w", name, err)
	}
	defer file.Close()
	if _, err := io.Copy(archive, file); err != nil {
		return fmt.Errorf("写入备份条目 %s 失败：%w", name, err)
	}
	return nil
}

func addTarTree(ctx context.Context, archive *tar.Writer, root, prefix string, skipHidden bool, createdAt time.Time) error {
	if strings.TrimSpace(root) == "" {
		return nil
	}
	if _, err := os.Stat(root); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("读取备份目录 %s 失败：%w", prefix, err)
	}
	return filepath.WalkDir(root, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return fmt.Errorf("读取备份目录 %s 失败：%w", prefix, walkErr)
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if current == root {
			return nil
		}
		name := entry.Name()
		if skipHidden && strings.HasPrefix(name, ".") {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.IsDir() {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 || !entry.Type().IsRegular() {
			return nil
		}
		relative, err := filepath.Rel(root, current)
		if err != nil {
			return err
		}
		entryName := path.Join(prefix, filepath.ToSlash(relative))
		return addTarFile(archive, entryName, current, createdAt)
	})
}

func verifyArchiveFile(path, password string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	reader, err := newDecryptReader(file, password)
	if err != nil {
		return err
	}
	_, err = io.Copy(io.Discard, reader)
	return err
}

// Archive exposes the decrypted tar.gz payload of a .dvbackup file.
type Archive struct {
	file       *os.File
	compressed *gzip.Reader
	entries    *tar.Reader
}

func OpenArchive(path, password string) (*Archive, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	decrypted, err := newDecryptReader(file, password)
	if err != nil {
		_ = file.Close()
		return nil, err
	}
	compressed, err := gzip.NewReader(decrypted)
	if err != nil {
		_ = file.Close()
		if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, gzip.ErrHeader) || errors.Is(err, gzip.ErrChecksum) {
			return nil, ErrInvalidPassword
		}
		return nil, err
	}
	return &Archive{file: file, compressed: compressed, entries: tar.NewReader(compressed)}, nil
}

func (a *Archive) Next() (*tar.Header, error) {
	return a.entries.Next()
}

func (a *Archive) Read(p []byte) (int, error) {
	return a.entries.Read(p)
}

func (a *Archive) Close() error {
	err := a.compressed.Close()
	if closeErr := a.file.Close(); err == nil {
		err = closeErr
	}
	return err
}

func ReadManifest(archive *Archive) (Manifest, error) {
	var manifest Manifest
	for {
		header, err := archive.Next()
		if errors.Is(err, io.EOF) {
			return Manifest{}, errors.New("备份缺少 manifest.json。")
		}
		if err != nil {
			return Manifest{}, err
		}
		if header.Name != manifestEntry {
			continue
		}
		body, err := io.ReadAll(io.LimitReader(archive, 1<<20))
		if err != nil {
			return Manifest{}, err
		}
		if err := json.NewDecoder(bytes.NewReader(body)).Decode(&manifest); err != nil {
			return Manifest{}, errors.New("备份 manifest.json 无效。")
		}
		if manifest.Format != currentFormat {
			return Manifest{}, ErrUnsupportedVersion
		}
		return manifest, nil
	}
}
