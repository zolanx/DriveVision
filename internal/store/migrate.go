package store

import (
	"context"
	"fmt"
	"io/fs"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/zolanx/drivevision/migrations"
)

const offlineMigrationVersion = "0011_offline.sql"

func (s *Store) Migrate(ctx context.Context) error {
	appliedAtType := "TIMESTAMPTZ"
	if !s.IsPostgres() {
		appliedAtType = "DATETIME"
	}
	if s.DB.Migrator().HasTable("schema_migrations") {
		columns, err := s.DB.Migrator().ColumnTypes("schema_migrations")
		if err != nil {
			return fmt.Errorf("read schema_migrations columns: %w", err)
		}
		hasVersion := false
		hasName := false
		for _, column := range columns {
			switch column.Name() {
			case "version":
				hasVersion = true
			case "name":
				hasName = true
			}
		}
		if !hasVersion && hasName {
			if err := s.DB.WithContext(ctx).Exec("ALTER TABLE schema_migrations RENAME COLUMN name TO version").Error; err != nil {
				return fmt.Errorf("upgrade legacy schema_migrations: %w", err)
			}
		}
	}
	create := fmt.Sprintf(
		"CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at %s NOT NULL)",
		appliedAtType,
	)
	if err := s.DB.WithContext(ctx).Exec(create).Error; err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	entries, err := fs.ReadDir(migrations.Files, s.Dialect)
	if err != nil {
		return fmt.Errorf("read migrations: %w", err)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })

	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		version := entry.Name()
		var count int64
		if err := s.DB.WithContext(ctx).
			Raw("SELECT COUNT(*) FROM schema_migrations WHERE version = ?", version).
			Scan(&count).Error; err != nil {
			return fmt.Errorf("check migration %s: %w", version, err)
		}
		if count > 0 {
			continue
		}

		body, err := migrations.Files.ReadFile(s.Dialect + "/" + version)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", version, err)
		}
		statements := splitSQL(string(body))
		if err := s.applyMigration(ctx, version, statements); err != nil {
			return err
		}
	}
	if err := s.normalizeLegacyArrayColumns(ctx); err != nil {
		return err
	}
	if err := s.reconcileLegacySchema(ctx); err != nil {
		return err
	}
	return nil
}

func (s *Store) reconcileLegacySchema(ctx context.Context) error {
	if !s.IsPostgres() {
		return nil
	}
	renames := []struct {
		table  string
		legacy string
		column string
	}{
		{"candidate", "password_encrypted", "access_code_encrypted"},
		{"inspection_run", "trigger", "trigger_kind"},
	}
	for _, item := range renames {
		legacyExists, err := s.hasColumn(ctx, item.table, item.legacy)
		if err != nil {
			return err
		}
		currentExists, err := s.hasColumn(ctx, item.table, item.column)
		if err != nil {
			return err
		}
		switch {
		case legacyExists && !currentExists:
			statement := fmt.Sprintf(
				`ALTER TABLE "%s" RENAME COLUMN "%s" TO "%s"`,
				item.table, item.legacy, item.column,
			)
			if err := s.DB.WithContext(ctx).Exec(statement).Error; err != nil {
				return fmt.Errorf("rename legacy column %s.%s: %w", item.table, item.legacy, err)
			}
		case legacyExists && currentExists:
			statement := fmt.Sprintf(
				`UPDATE "%s" SET "%s" = "%s" WHERE "%s" IS NULL`,
				item.table, item.column, item.legacy, item.column,
			)
			if err := s.DB.WithContext(ctx).Exec(statement).Error; err != nil {
				return fmt.Errorf("copy legacy column %s.%s: %w", item.table, item.legacy, err)
			}
		}
	}
	statements := []string{
		`ALTER TABLE inspection_run ADD COLUMN IF NOT EXISTS error_message TEXT`,
		`ALTER TABLE inspection_run ALTER COLUMN trigger_kind SET DEFAULT 'manual'`,
		`ALTER TABLE subscription_source ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ`,
		`UPDATE subscription_source SET updated_at = COALESCE(created_at, now()) WHERE updated_at IS NULL`,
		`ALTER TABLE subscription_source ALTER COLUMN updated_at SET DEFAULT now()`,
		`ALTER TABLE subscription_source ALTER COLUMN updated_at SET NOT NULL`,
	}
	for _, statement := range statements {
		if err := s.DB.WithContext(ctx).Exec(statement).Error; err != nil {
			return fmt.Errorf("reconcile legacy schema: %w", err)
		}
	}
	return nil
}

func (s *Store) hasColumn(ctx context.Context, table, column string) (bool, error) {
	var count int64
	err := s.DB.WithContext(ctx).Raw(
		`SELECT COUNT(*) FROM information_schema.columns
		 WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?`,
		table, column,
	).Scan(&count).Error
	if err != nil {
		return false, fmt.Errorf("inspect column %s.%s: %w", table, column, err)
	}
	return count > 0, nil
}

func (s *Store) normalizeLegacyArrayColumns(ctx context.Context) error {
	if !s.IsPostgres() {
		return nil
	}
	columns := []struct {
		table  string
		column string
	}{
		{"media_item", "country_codes"},
		{"media_task", "selected_steps"},
		{"notification_channel", "event_codes"},
		{"transfer_task", "transferred_file_ids"},
	}
	for _, item := range columns {
		var dataType string
		err := s.DB.WithContext(ctx).Raw(
			`SELECT data_type FROM information_schema.columns
			 WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?`,
			item.table, item.column,
		).Scan(&dataType).Error
		if err != nil {
			return fmt.Errorf("inspect legacy array column %s.%s: %w", item.table, item.column, err)
		}
		if dataType != "ARRAY" {
			continue
		}
		statements := []string{
			fmt.Sprintf(`ALTER TABLE "%s" ALTER COLUMN "%s" DROP DEFAULT`, item.table, item.column),
			fmt.Sprintf(`ALTER TABLE "%s" ALTER COLUMN "%s" TYPE TEXT USING array_to_json("%s")::text`,
				item.table, item.column, item.column),
			fmt.Sprintf(`ALTER TABLE "%s" ALTER COLUMN "%s" SET DEFAULT '[]'`, item.table, item.column),
		}
		for _, statement := range statements {
			if err := s.DB.WithContext(ctx).Exec(statement).Error; err != nil {
				return fmt.Errorf("normalize legacy array column %s.%s: %w", item.table, item.column, err)
			}
		}
	}
	return nil
}

func (s *Store) applyMigration(ctx context.Context, version string, statements []string) error {
	return s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if version == offlineMigrationVersion {
			if err := archiveLegacyOfflineSchema(tx); err != nil {
				return err
			}
		}
		for _, statement := range statements {
			if err := tx.Exec(statement).Error; err != nil {
				return fmt.Errorf("apply migration %s: %w", version, err)
			}
		}
		if err := tx.Exec(
			"INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
			version,
			time.Now().UTC(),
		).Error; err != nil {
			return fmt.Errorf("record migration %s: %w", version, err)
		}
		return nil
	})
}

func archiveLegacyOfflineSchema(tx *gorm.DB) error {
	if !tx.Migrator().HasTable("offline_batch") ||
		tx.Migrator().HasColumn("offline_batch", "request_id") {
		return nil
	}
	for _, table := range []string{"offline_task_log", "offline_item_file", "offline_item", "offline_batch"} {
		if !tx.Migrator().HasTable(table) {
			continue
		}
		backup := legacyOfflineBackupName(tx, table)
		if err := tx.Exec(fmt.Sprintf(
			`CREATE TABLE "%s" AS SELECT * FROM "%s"`, backup, table,
		)).Error; err != nil {
			return fmt.Errorf("archive legacy table %s: %w", table, err)
		}
		if err := tx.Exec(fmt.Sprintf(`DROP TABLE "%s"`, table)).Error; err != nil {
			return fmt.Errorf("remove archived legacy table %s: %w", table, err)
		}
	}
	return nil
}

func legacyOfflineBackupName(tx *gorm.DB, table string) string {
	name := table + "_legacy"
	for suffix := 2; tx.Migrator().HasTable(name); suffix++ {
		name = fmt.Sprintf("%s_legacy_%d", table, suffix)
	}
	return name
}

func splitSQL(body string) []string {
	var statements []string
	var current strings.Builder
	for _, line := range strings.Split(body, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "--") || trimmed == "" {
			continue
		}
		current.WriteString(line)
		current.WriteString("\n")
		if strings.HasSuffix(trimmed, ";") {
			statement := strings.TrimSpace(current.String())
			statement = strings.TrimSuffix(statement, ";")
			if statement != "" {
				statements = append(statements, statement)
			}
			current.Reset()
		}
	}
	if tail := strings.TrimSpace(current.String()); tail != "" {
		statements = append(statements, strings.TrimSuffix(tail, ";"))
	}
	return statements
}
