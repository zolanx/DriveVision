package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Store) ListPluginInstallations(ctx context.Context) ([]PluginInstallation, error) {
	var rows []PluginInstallation
	if err := s.DB.WithContext(ctx).
		Where("status = ?", "installed").
		Order("plugin_id").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Store) GetPluginInstallation(ctx context.Context, pluginID string) (*PluginInstallation, error) {
	var row PluginInstallation
	if err := s.DB.WithContext(ctx).
		Where("plugin_id = ?", pluginID).
		First(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) SavePluginInstallation(ctx context.Context, row *PluginInstallation) error {
	now := time.Now().UTC()
	if row.CreatedAt.IsZero() {
		row.CreatedAt = now
	}
	row.UpdatedAt = now
	if row.Config == "" {
		row.Config = "{}"
	}
	if row.SourceMetadata == "" {
		row.SourceMetadata = "{}"
	}
	if row.LastRunSummary == "" {
		row.LastRunSummary = "{}"
	}
	return s.DB.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "plugin_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"enabled", "config", "status", "uninstalled_at", "version",
			"manifest", "source", "source_metadata", "package_hash",
			"package_path", "updated_at",
		}),
	}).Create(row).Error
}

func (s *Store) SetPluginEnabled(ctx context.Context, pluginID string, enabled bool) error {
	return s.DB.WithContext(ctx).
		Model(&PluginInstallation{}).
		Where("plugin_id = ? AND status = 'installed'", pluginID).
		Updates(map[string]any{"enabled": enabled, "updated_at": time.Now().UTC()}).Error
}

func (s *Store) DeletePluginInstallation(ctx context.Context, pluginID string) error {
	return s.DB.WithContext(ctx).
		Where("plugin_id = ?", pluginID).
		Delete(&PluginInstallation{}).Error
}

func (s *Store) MarkPluginRun(ctx context.Context, pluginID, status, message string) error {
	now := time.Now().UTC()
	return s.DB.WithContext(ctx).
		Model(&PluginInstallation{}).
		Where("plugin_id = ?", pluginID).
		Updates(map[string]interface{}{
			"last_run_at":      now,
			"last_run_status":  status,
			"last_run_message": message,
			"updated_at":       now,
		}).Error
}

func (s *Store) SetPluginRunning(ctx context.Context, pluginID string, running bool) error {
	var value any
	if running {
		value = time.Now().UTC()
	}
	return s.DB.WithContext(ctx).
		Model(&PluginInstallation{}).
		Where("plugin_id = ?", pluginID).
		Updates(map[string]any{"running_since": value, "updated_at": time.Now().UTC()}).Error
}

func (s *Store) InsertPluginAudit(ctx context.Context, pluginID, action, detail string) error {
	now := time.Now().UTC()
	return s.DB.WithContext(ctx).Create(&PluginAudit{
		PluginID:  pluginID,
		Action:    action,
		Actor:     "admin",
		Detail:    detail,
		CreatedAt: now,
	}).Error
}

func (s *Store) ListPluginAudit(ctx context.Context, pluginID string, limit int) ([]PluginAudit, error) {
	var rows []PluginAudit
	query := s.DB.WithContext(ctx).Order("created_at desc").Limit(limit)
	if pluginID != "" {
		query = query.Where("plugin_id = ?", pluginID)
	}
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Store) PutPluginKV(ctx context.Context, pluginID, collection, key string, value any) error {
	body, err := json.Marshal(value)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	row := PluginKV{
		PluginID: pluginID, Collection: collection, Key: key,
		Value: string(body), ValueBytes: len(body), CreatedAt: now, UpdatedAt: now,
	}
	return s.DB.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "plugin_id"}, {Name: "collection"}, {Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value", "value_bytes", "updated_at"}),
	}).Create(&row).Error
}

func (s *Store) GetPluginKV(ctx context.Context, pluginID, collection, key string) (json.RawMessage, error) {
	var row PluginKV
	if err := s.DB.WithContext(ctx).
		Where("plugin_id = ? AND collection = ? AND key = ?", pluginID, collection, key).
		First(&row).Error; err != nil {
		return nil, err
	}
	return json.RawMessage(row.Value), nil
}

func (s *Store) ListPluginKV(ctx context.Context, pluginID, collection string, limit, offset int) ([]PluginKV, error) {
	var rows []PluginKV
	query := s.DB.WithContext(ctx).Where("plugin_id = ?", pluginID)
	if collection != "" {
		query = query.Where("collection = ?", collection)
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	if err := query.Order("collection, key").Limit(limit).Offset(offset).Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Store) DeletePluginKV(ctx context.Context, pluginID, collection, key string) error {
	query := s.DB.WithContext(ctx).Where("plugin_id = ?", pluginID)
	if collection != "" {
		query = query.Where("collection = ?", collection)
	}
	if key != "" {
		query = query.Where("key = ?", key)
	}
	return query.Delete(&PluginKV{}).Error
}

func (s *Store) ClearPluginData(ctx context.Context, pluginID string) error {
	if err := s.DB.WithContext(ctx).Where("plugin_id = ?", pluginID).Delete(&PluginKV{}).Error; err != nil {
		return err
	}
	return s.DB.WithContext(ctx).Where("plugin_id = ?", pluginID).Delete(&PluginSecret{}).Error
}

func (s *Store) ClearPluginKV(ctx context.Context, pluginID string) error {
	return s.DB.WithContext(ctx).Where("plugin_id = ?", pluginID).Delete(&PluginKV{}).Error
}

func (s *Store) ClearPluginSecrets(ctx context.Context, pluginID string) error {
	return s.DB.WithContext(ctx).Where("plugin_id = ?", pluginID).Delete(&PluginSecret{}).Error
}

func (s *Store) PluginKVUsage(ctx context.Context, pluginID string) (int64, int64, error) {
	type usage struct {
		Count int64
		Bytes int64
	}
	var value usage
	err := s.DB.WithContext(ctx).Model(&PluginKV{}).
		Select("count(*) as count, coalesce(sum(value_bytes), 0) as bytes").
		Where("plugin_id = ?", pluginID).
		Scan(&value).Error
	return value.Count, value.Bytes, err
}

func (s *Store) PutPluginSecret(ctx context.Context, pluginID, key, encrypted string) error {
	now := time.Now().UTC()
	row := PluginSecret{PluginID: pluginID, Key: key, ValueEncrypted: encrypted, CreatedAt: now, UpdatedAt: now}
	return s.DB.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "plugin_id"}, {Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value_encrypted", "updated_at"}),
	}).Create(&row).Error
}

func (s *Store) GetPluginSecret(ctx context.Context, pluginID, key string) (string, error) {
	var row PluginSecret
	if err := s.DB.WithContext(ctx).
		Where("plugin_id = ? AND key = ?", pluginID, key).
		First(&row).Error; err != nil {
		return "", err
	}
	return row.ValueEncrypted, nil
}

func (s *Store) DeletePluginSecret(ctx context.Context, pluginID, key string) error {
	return s.DB.WithContext(ctx).
		Where("plugin_id = ? AND key = ?", pluginID, key).
		Delete(&PluginSecret{}).Error
}

func (s *Store) ReplacePluginConfig(ctx context.Context, pluginID, config string) error {
	return s.DB.WithContext(ctx).Model(&PluginInstallation{}).
		Where("plugin_id = ?", pluginID).
		Updates(map[string]any{"config": config, "updated_at": time.Now().UTC()}).Error
}

func (s *Store) ReplacePluginCapabilities(ctx context.Context, pluginID, pluginVersion string, values []PluginCapability) error {
	return s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("plugin_id = ?", pluginID).Delete(&PluginCapability{}).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		for index := range values {
			values[index].PluginID = pluginID
			values[index].PluginVersion = pluginVersion
			values[index].Status = "active"
			values[index].CreatedAt = now
			values[index].UpdatedAt = now
		}
		if len(values) == 0 {
			return nil
		}
		return tx.Create(&values).Error
	})
}

func (s *Store) ListPluginCapabilities(ctx context.Context, capabilityType string) ([]PluginCapability, error) {
	var rows []PluginCapability
	query := s.DB.WithContext(ctx).Where("status = ?", "active")
	if capabilityType != "" {
		query = query.Where("type = ?", capabilityType)
	}
	if err := query.Order("capability_id").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Store) ListPluginCapabilitiesByPlugin(ctx context.Context, pluginID string) ([]PluginCapability, error) {
	var rows []PluginCapability
	if err := s.DB.WithContext(ctx).
		Where("plugin_id = ?", pluginID).
		Order("capability_id").
		Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Store) RestorePluginCapabilities(ctx context.Context, pluginID string, values []PluginCapability) error {
	return s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("plugin_id = ?", pluginID).Delete(&PluginCapability{}).Error; err != nil {
			return err
		}
		if len(values) == 0 {
			return nil
		}
		for index := range values {
			values[index].PluginID = pluginID
		}
		return tx.Create(&values).Error
	})
}

func (s *Store) ListPluginRepositories(ctx context.Context) ([]PluginRepository, error) {
	var rows []PluginRepository
	if err := s.DB.WithContext(ctx).Order("updated_at desc").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (s *Store) GetPluginRepository(ctx context.Context, id int64) (*PluginRepository, error) {
	var row PluginRepository
	if err := s.DB.WithContext(ctx).Where("id = ?", id).First(&row).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) SavePluginRepository(ctx context.Context, row *PluginRepository) error {
	now := time.Now().UTC()
	if row.ID == 0 {
		row.CreatedAt = now
	}
	row.UpdatedAt = now
	return s.DB.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "owner"}, {Name: "repo"}},
		DoUpdates: clause.AssignmentColumns([]string{"url", "index_json", "fetched_at", "fetch_error", "updated_at"}),
	}).Create(row).Error
}

func (s *Store) DeletePluginRepository(ctx context.Context, id int64) error {
	return s.DB.WithContext(ctx).Where("id = ?", id).Delete(&PluginRepository{}).Error
}

func (s *Store) SetPluginRepositoryFetchSuccess(ctx context.Context, id int64, indexJSON string, fetchedAt time.Time) error {
	return s.DB.WithContext(ctx).Model(&PluginRepository{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"index_json": indexJSON, "fetched_at": fetchedAt, "fetch_error": nil, "failed_at": nil, "updated_at": fetchedAt,
		}).Error
}

func (s *Store) SetPluginRepositoryFetchUncached(ctx context.Context, id int64, fetchedAt time.Time) error {
	return s.DB.WithContext(ctx).Model(&PluginRepository{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"index_json": nil, "fetched_at": nil, "fetch_error": nil, "failed_at": nil, "updated_at": fetchedAt,
		}).Error
}

func (s *Store) SetPluginRepositoryFetchFailure(ctx context.Context, id int64, message string, failedAt time.Time) error {
	return s.DB.WithContext(ctx).Model(&PluginRepository{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"index_json": nil, "fetched_at": nil, "fetch_error": message, "failed_at": failedAt, "updated_at": failedAt,
		}).Error
}

func (s *Store) ClearPluginRepositoryCaches(ctx context.Context) error {
	return s.DB.WithContext(ctx).Model(&PluginRepository{}).
		Where("1 = 1").
		Updates(map[string]any{
			"index_json": nil, "fetched_at": nil,
		}).Error
}

func JSONString(value any) string {
	body, err := json.Marshal(value)
	if err != nil {
		return "{}"
	}
	return string(body)
}

func JSONMap(value string) map[string]any {
	var output map[string]any
	if err := json.Unmarshal([]byte(value), &output); err != nil {
		return map[string]any{}
	}
	return output
}

func JSONAny(value string) any {
	var output any
	if err := json.Unmarshal([]byte(value), &output); err != nil {
		return nil
	}
	return output
}

func Quote(value string) string { return fmt.Sprintf("%q", value) }
