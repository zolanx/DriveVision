package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/zolanx/drivevision/internal/store"
)

var importOrder = []string{
	"app_setting", "users", "media_item", "cloud_account", "subscription", "episode",
	"cloud_file", "coverage_record", "metadata_cache", "inspection_run",
	"inspection_task", "candidate", "transfer_task", "dead_link", "organize_task",
	"reconcile_task", "media_task", "media_external_link", "media_season_link",
	"subscription_source", "link_conflict", "audit_log", "notification",
	"notification_channel", "notification_delivery", "plugin_installation",
	"plugin_kv", "plugin_secret", "plugin_audit", "plugin_capability",
	"plugin_repository", "lock",
}

type importReport struct {
	Source      string           `json:"source"`
	Target      string           `json:"target"`
	StartedAt   time.Time        `json:"startedAt"`
	FinishedAt  time.Time        `json:"finishedAt"`
	DryRun      bool             `json:"dryRun"`
	Tables      []importTableRow `json:"tables"`
	TotalRows   int64            `json:"totalRows"`
	Mismatches  []string         `json:"mismatches,omitempty"`
	CompletedOK bool             `json:"completedOk"`
}

type importTableRow struct {
	Name   string `json:"name"`
	Source int64  `json:"source"`
	Target int64  `json:"target"`
	Status string `json:"status"`
}

func runImport(args []string) error {
	flags := flag.NewFlagSet("import", flag.ContinueOnError)
	from := flags.String("from", "", "源数据库：PostgreSQL URL 或 SQLite 文件路径")
	to := flags.String("to", "", "目标数据库：PostgreSQL URL 或 SQLite 文件路径")
	dryRun := flags.Bool("dry-run", false, "只检查源库和目标库，不写入")
	force := flags.Bool("force", false, "清空目标库后导入")
	reportPath := flags.String("report", "", "导入报告 JSON 路径")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if strings.TrimSpace(*from) == "" || strings.TrimSpace(*to) == "" {
		return errors.New("必须同时提供 --from 和 --to")
	}
	report := importReport{Source: *from, Target: *to, StartedAt: time.Now().UTC(), DryRun: *dryRun}

	sourceDB, sourceDialect, err := openImportDatabase(*from)
	if err != nil {
		return fmt.Errorf("打开源数据库: %w", err)
	}
	sourceSQL, _ := sourceDB.DB()
	defer sourceSQL.Close()

	targetDialect := importDialect(*to)
	var targetDB *gorm.DB
	if !*dryRun || targetDialect == "postgres" || sqliteFileExists(*to) {
		targetDB, targetDialect, err = openImportDatabase(*to)
		if err != nil {
			return fmt.Errorf("打开目标数据库: %w", err)
		}
		targetSQL, _ := targetDB.DB()
		defer targetSQL.Close()
	}

	if !*dryRun {
		targetStore := &store.Store{DB: targetDB, Dialect: targetDialect}
		if err := targetStore.Migrate(context.Background()); err != nil {
			return fmt.Errorf("初始化目标库: %w", err)
		}
	}

	tables, err := importTables(sourceDB, sourceDialect, targetDB, targetDialect, *dryRun)
	if err != nil {
		return err
	}
	if targetDB != nil {
		nonEmpty, err := targetHasRows(targetDB, targetDialect, tables)
		if err != nil {
			return err
		}
		if nonEmpty && !*dryRun {
			if !*force {
				return errors.New("目标库已有数据；确认覆盖请加 --force")
			}
			if err := clearTarget(context.Background(), targetDB, targetDialect, tables); err != nil {
				return fmt.Errorf("清空目标库: %w", err)
			}
		}
	}

	report.Tables = make([]importTableRow, 0, len(tables))
	for _, table := range tables {
		count, err := countRows(sourceDB, table)
		if err != nil {
			return fmt.Errorf("统计源表 %s: %w", table, err)
		}
		row := importTableRow{Name: table, Source: count, Status: "pending"}
		if *dryRun {
			row.Status = "dry-run"
			report.Tables = append(report.Tables, row)
			report.TotalRows += count
			continue
		}
		copied, err := copyTable(context.Background(), sourceDB, sourceDialect, targetDB, targetDialect, table)
		if err != nil {
			return fmt.Errorf("复制表 %s: %w", table, err)
		}
		targetCount, err := countRows(targetDB, table)
		if err != nil {
			return fmt.Errorf("校验目标表 %s: %w", table, err)
		}
		row.Target = targetCount
		row.Status = "ok"
		if targetCount != count {
			row.Status = "mismatch"
			report.Mismatches = append(report.Mismatches, fmt.Sprintf("%s: 源 %d 行，目标 %d 行", table, count, targetCount))
		}
		report.Tables = append(report.Tables, row)
		report.TotalRows += copied
	}
	report.FinishedAt = time.Now().UTC()
	report.CompletedOK = len(report.Mismatches) == 0

	encoded, _ := json.MarshalIndent(report, "", "  ")
	if *reportPath != "" {
		if err := os.WriteFile(*reportPath, encoded, 0o644); err != nil {
			return err
		}
	}
	fmt.Println(string(encoded))
	if !report.CompletedOK {
		return errors.New("导入校验失败")
	}
	return nil
}

func openImportDatabase(address string) (*gorm.DB, string, error) {
	address = strings.TrimSpace(address)
	dialect := importDialect(address)
	var dialector gorm.Dialector
	if dialect == "postgres" {
		dialector = postgres.Open(address)
	} else {
		path := sqliteFilePath(address)
		if directory := filepath.Dir(path); directory != "." && directory != "" {
			if err := os.MkdirAll(directory, 0o755); err != nil {
				return nil, "", err
			}
		}
		dialector = sqlite.Open(fmt.Sprintf(
			"file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(0)",
			filepath.ToSlash(path),
		))
	}
	db, err := gorm.Open(dialector, &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		return nil, "", err
	}
	sqlDB, err := db.DB()
	if err != nil {
		return nil, "", err
	}
	if dialect == "sqlite" {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := sqlDB.Ping(); err != nil {
		return nil, "", err
	}
	return db, dialect, nil
}

func importDialect(address string) string {
	address = strings.TrimSpace(address)
	if strings.HasPrefix(address, "postgres://") || strings.HasPrefix(address, "postgresql://") {
		return "postgres"
	}
	return "sqlite"
}

func sqliteFilePath(address string) string {
	path := strings.TrimSpace(address)
	path = strings.TrimPrefix(path, "file:")
	if index := strings.IndexByte(path, '?'); index >= 0 {
		path = path[:index]
	}
	return path
}

func sqliteFileExists(address string) bool {
	if importDialect(address) != "sqlite" {
		return true
	}
	info, err := os.Stat(sqliteFilePath(address))
	return err == nil && !info.IsDir()
}

func importTables(source *gorm.DB, sourceDialect string, target *gorm.DB, targetDialect string, includeMissingTarget bool) ([]string, error) {
	sourceTables, err := listTables(source, sourceDialect)
	if err != nil {
		return nil, err
	}
	targetTables := []string{}
	if target != nil {
		targetTables, err = listTables(target, targetDialect)
		if err != nil {
			return nil, err
		}
	}
	available := map[string]bool{}
	for _, table := range targetTables {
		available[table] = true
	}
	ordered := []string{}
	seen := map[string]bool{}
	for _, table := range importOrder {
		if contains(sourceTables, table) && (available[table] || includeMissingTarget) && !seen[table] {
			ordered = append(ordered, table)
			seen[table] = true
		}
	}
	extra := []string{}
	for _, table := range sourceTables {
		if seen[table] || table == "schema_migrations" || strings.HasPrefix(table, "sqlite_") {
			continue
		}
		if !available[table] {
			continue
		}
		extra = append(extra, table)
	}
	sort.Strings(extra)
	return append(ordered, extra...), nil
}

func listTables(db *gorm.DB, dialect string) ([]string, error) {
	tables := []string{}
	var err error
	if dialect == "postgres" {
		err = db.Raw("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'").
			Scan(&tables).Error
	} else {
		err = db.Raw("SELECT name FROM sqlite_master WHERE type = 'table'").Scan(&tables).Error
	}
	if err != nil {
		return nil, err
	}
	return tables, nil
}

func targetHasRows(db *gorm.DB, dialect string, tables []string) (bool, error) {
	for _, table := range tables {
		count, err := countRows(db, table)
		if err != nil {
			return false, err
		}
		if count > 0 {
			return true, nil
		}
	}
	return false, nil
}

func clearTarget(ctx context.Context, db *gorm.DB, dialect string, tables []string) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for index := len(tables) - 1; index >= 0; index-- {
			table := quoteIdentifier(dialect, tables[index])
			statement := "DELETE FROM " + table
			if dialect == "postgres" {
				statement = "TRUNCATE TABLE " + table + " CASCADE"
			}
			if err := tx.Exec(statement).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func copyTable(ctx context.Context, source *gorm.DB, sourceDialect string, target *gorm.DB, targetDialect, table string) (int64, error) {
	selectSQL, err := sourceSelectSQL(source, sourceDialect, table)
	if err != nil {
		return 0, err
	}
	rows, err := source.Raw(selectSQL).Rows()
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return 0, err
	}
	if len(columns) == 0 {
		return 0, nil
	}
	columnKinds, err := targetColumnKinds(target, targetDialect, table)
	if err != nil {
		return 0, err
	}
	selected := make([]int, 0, len(columns))
	insertColumns := make([]string, 0, len(columns))
	for index, column := range columns {
		if _, ok := columnKinds[column]; !ok {
			continue
		}
		selected = append(selected, index)
		insertColumns = append(insertColumns, column)
	}
	if len(insertColumns) == 0 {
		return 0, nil
	}
	placeholders := make([]string, len(insertColumns))
	for index := range placeholders {
		placeholders[index] = "?"
	}
	quoted := make([]string, len(insertColumns))
	for index, column := range insertColumns {
		quoted[index] = quoteIdentifier(targetDialect, column)
	}
	statement := fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s)",
		quoteIdentifier(targetDialect, table), strings.Join(quoted, ", "), strings.Join(placeholders, ", "))

	var copied int64
	err = target.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for rows.Next() {
			values := make([]any, len(columns))
			pointers := make([]any, len(columns))
			for index := range values {
				pointers[index] = &values[index]
			}
			if err := rows.Scan(pointers...); err != nil {
				return err
			}
			insertValues := make([]any, 0, len(selected))
			for _, index := range selected {
				value := values[index]
				if raw, ok := value.([]byte); ok {
					values[index] = string(raw)
					value = values[index]
				}
				converted, err := convertImportValue(value, columnKinds[columns[index]])
				if err != nil {
					return fmt.Errorf("转换 %s.%s: %w", table, columns[index], err)
				}
				insertValues = append(insertValues, converted)
			}
			if err := tx.Exec(statement, insertValues...).Error; err != nil {
				return fmt.Errorf("insert: %w", err)
			}
			copied++
		}
		return rows.Err()
	})
	return copied, err
}

func sourceSelectSQL(source *gorm.DB, dialect, table string) (string, error) {
	statement := "SELECT * FROM " + quoteIdentifier(dialect, table)
	if dialect != "postgres" {
		return statement, nil
	}
	type columnInfo struct {
		Name     string
		DataType string
	}
	var columns []columnInfo
	err := source.Raw(
		`SELECT column_name AS name, data_type AS data_type
		 FROM information_schema.columns
		 WHERE table_schema = current_schema() AND table_name = ?
		 ORDER BY ordinal_position`, table,
	).Scan(&columns).Error
	if err != nil || len(columns) == 0 {
		return statement, err
	}
	expressions := make([]string, 0, len(columns))
	hasArray := false
	for _, column := range columns {
		quoted := quoteIdentifier("postgres", column.Name)
		if strings.EqualFold(column.DataType, "ARRAY") {
			hasArray = true
			expressions = append(expressions, fmt.Sprintf("array_to_json(%s)::text AS %s", quoted, quoted))
			continue
		}
		expressions = append(expressions, quoted)
	}
	if !hasArray {
		return statement, nil
	}
	return "SELECT " + strings.Join(expressions, ", ") + " FROM " + quoteIdentifier("postgres", table), nil
}

type importColumnKind int

const (
	importColumnRaw importColumnKind = iota
	importColumnBool
)

func targetColumnKinds(target *gorm.DB, dialect, table string) (map[string]importColumnKind, error) {
	kinds := map[string]importColumnKind{}
	columns, err := target.Migrator().ColumnTypes(table)
	if err != nil {
		return nil, fmt.Errorf("读取目标表 %s 列类型: %w", table, err)
	}
	for _, column := range columns {
		kinds[column.Name()] = importColumnRaw
		if dialect != "postgres" {
			continue
		}
		switch strings.ToLower(column.DatabaseTypeName()) {
		case "bool", "boolean":
			kinds[column.Name()] = importColumnBool
		}
	}
	return kinds, nil
}

func convertImportValue(value any, kind importColumnKind) (any, error) {
	if value == nil || kind != importColumnBool {
		return value, nil
	}
	switch typed := value.(type) {
	case bool:
		return typed, nil
	case int:
		return typed != 0, nil
	case int8:
		return typed != 0, nil
	case int16:
		return typed != 0, nil
	case int32:
		return typed != 0, nil
	case int64:
		return typed != 0, nil
	case uint:
		return typed != 0, nil
	case uint8:
		return typed != 0, nil
	case uint16:
		return typed != 0, nil
	case uint32:
		return typed != 0, nil
	case uint64:
		return typed != 0, nil
	case float32:
		return typed != 0, nil
	case float64:
		return typed != 0, nil
	case string:
		return parseImportBool(typed)
	default:
		return nil, fmt.Errorf("不支持的值类型 %T", value)
	}
}

func parseImportBool(value string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "t", "true", "yes", "on":
		return true, nil
	case "0", "f", "false", "no", "off":
		return false, nil
	default:
		return false, fmt.Errorf("无法转换为布尔值: %q", value)
	}
}

func countRows(db *gorm.DB, table string) (int64, error) {
	var count int64
	err := db.Raw("SELECT COUNT(*) FROM " + quoteIdentifier("sqlite", table)).Scan(&count).Error
	return count, err
}

func quoteIdentifier(dialect, value string) string {
	if dialect == "postgres" {
		return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
	}
	return `"` + strings.ReplaceAll(value, `"`, `""`) + `"`
}

func contains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
