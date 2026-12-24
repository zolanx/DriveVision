package appruntime

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/zolanx/drivevision/internal/backup"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

// migrateDesktopDatabase protects desktop upgrades: it refuses schemas from a
// newer application, snapshots existing data before pending migrations run,
// and restores that snapshot when a migration fails.
func (r *Runtime) migrateDesktopDatabase(ctx context.Context, cfg *config.Config, db *store.Store) error {
	migrateCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	state, err := db.InspectSchema(migrateCtx)
	if err != nil {
		return fmt.Errorf("检查数据库版本失败：%w", err)
	}
	if len(state.Unknown) > 0 {
		return fmt.Errorf(
			"当前数据库由更新版本的盘影升级过（%s），当前应用无法安全打开。请安装更新版本的盘影，或使用 backups\\pre-upgrade 中的升级快照 / 加密备份恢复。",
			strings.Join(state.Unknown, ", "),
		)
	}
	if !state.Initialized || len(state.Pending) == 0 {
		if err := db.Migrate(migrateCtx); err != nil {
			return fmt.Errorf("migrate: %w", err)
		}
		return nil
	}

	sqlDB, err := db.DB.DB()
	if err != nil {
		return fmt.Errorf("读取数据库连接失败：%w", err)
	}
	paths := backup.RestorePaths{
		DataDir:       cfg.DataDir,
		SQLitePath:    cfg.SQLitePath,
		SecretKeyPath: cfg.SecretKeyPath,
		AvatarDir:     cfg.AvatarDir,
		PluginDir:     cfg.PluginDir,
	}
	snapshotDir, err := backup.SnapshotForUpgrade(migrateCtx, sqlDB, paths)
	if err != nil {
		return fmt.Errorf("创建升级前快照失败，已中止数据库升级：%w", err)
	}
	r.logger.Info("created pre-upgrade snapshot", "path", snapshotDir, "pending", len(state.Pending))

	if err := db.Migrate(migrateCtx); err != nil {
		r.logger.Error("database migration failed; restoring pre-upgrade snapshot", "error", err, "snapshot", snapshotDir)
		_ = db.Close()
		r.resourceMu.Lock()
		r.db = nil
		r.resourceMu.Unlock()
		if rollbackErr := backup.Rollback(snapshotDir, paths); rollbackErr != nil {
			return fmt.Errorf(
				"数据库迁移失败：%v；自动恢复升级前快照失败：%v；请使用快照 %s 手动恢复",
				err, rollbackErr, snapshotDir,
			)
		}
		return fmt.Errorf("数据库迁移失败，已自动恢复升级前快照：%v（快照位于 %s）", err, snapshotDir)
	}
	return nil
}
