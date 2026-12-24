package backup

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	preUpgradeDirName   = "pre-upgrade"
	upgradeSnapshotKeep = 3
)

// SnapshotForUpgrade writes a pre-upgrade snapshot of the current data into
// backups/pre-upgrade and keeps only the newest three snapshots. The snapshot
// becomes visible under its final name only after every step succeeded.
func SnapshotForUpgrade(ctx context.Context, db *sql.DB, paths RestorePaths) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if db == nil {
		return "", errors.New("数据库连接不可用。")
	}
	if strings.TrimSpace(paths.DataDir) == "" {
		return "", errors.New("数据目录为空。")
	}
	root := filepath.Join(paths.DataDir, "backups", preUpgradeDirName)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", fmt.Errorf("创建升级快照目录失败：%w", err)
	}
	tempDir, err := os.MkdirTemp(root, ".tmp-*")
	if err != nil {
		return "", fmt.Errorf("创建升级快照目录失败：%w", err)
	}
	ok := false
	defer func() {
		if !ok {
			_ = os.RemoveAll(tempDir)
		}
	}()

	createdAt := time.Now().UTC()
	snapshotDatabasePath := filepath.Join(tempDir, databaseEntry)
	if err := snapshotDatabase(ctx, db, snapshotDatabasePath); err != nil {
		return "", err
	}
	if err := verifySQLiteHeader(snapshotDatabasePath); err != nil {
		return "", err
	}
	if err := copyFile(paths.SecretKeyPath, filepath.Join(tempDir, secretKeyEntry)); err != nil {
		return "", fmt.Errorf("快照当前密钥失败：%w", err)
	}
	if err := copyTree(paths.AvatarDir, filepath.Join(tempDir, avatarPrefix)); err != nil {
		return "", fmt.Errorf("快照当前头像失败：%w", err)
	}
	if err := copyTree(paths.PluginDir, filepath.Join(tempDir, pluginPrefix)); err != nil {
		return "", fmt.Errorf("快照当前插件失败：%w", err)
	}
	metadata, err := json.MarshalIndent(snapshotMetadataJSON{CreatedAt: createdAt, Reason: "pre-upgrade"}, "", "  ")
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(tempDir, snapshotMetadata), metadata, 0o600); err != nil {
		return "", fmt.Errorf("写入升级快照信息失败：%w", err)
	}
	suffix := strings.TrimPrefix(filepath.Base(tempDir), ".tmp-")
	finalDir := filepath.Join(root, createdAt.Format("20060102-150405.000000000")+"-"+suffix)
	if err := os.Rename(tempDir, finalDir); err != nil {
		return "", fmt.Errorf("保存升级快照失败：%w", err)
	}
	ok = true
	pruneUpgradeSnapshots(root, upgradeSnapshotKeep)
	return finalDir, nil
}

func pruneUpgradeSnapshots(root string, keep int) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		names = append(names, entry.Name())
	}
	if len(names) <= keep {
		return
	}
	sort.Strings(names)
	for _, name := range names[:len(names)-keep] {
		_ = os.RemoveAll(filepath.Join(root, name))
	}
}
