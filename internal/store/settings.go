package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Store) GetSetting(ctx context.Context, key string) (string, error) {
	var row AppSetting
	err := s.DB.WithContext(ctx).Where("key = ?", key).First(&row).Error
	if err != nil {
		return "", err
	}
	return row.ValueJSON, nil
}

func (s *Store) GetSettingMap(ctx context.Context, key string) (map[string]any, error) {
	raw, err := s.GetSetting(ctx, key)
	if err != nil {
		return nil, err
	}
	var value map[string]any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return nil, fmt.Errorf("decode setting %s: %w", key, err)
	}
	return value, nil
}

func (s *Store) PutSetting(ctx context.Context, key, value string) error {
	now := time.Now().UTC()
	row := AppSetting{Key: key, ValueJSON: value, CreatedAt: now, UpdatedAt: now}
	return s.DB.WithContext(ctx).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value_json", "updated_at"}),
	}).Create(&row).Error
}

func (s *Store) PutSettingValue(ctx context.Context, key string, value any) error {
	body, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return s.PutSetting(ctx, key, string(body))
}

func (s *Store) DeleteSetting(ctx context.Context, key string) error {
	return s.DB.WithContext(ctx).Where("key = ?", key).Delete(&AppSetting{}).Error
}

func (s *Store) ClearLegacyResourceSettings(ctx context.Context) error {
	keys := []string{
		"panSouEnabled",
		"panSouBaseUrl",
		"jyingEnabled",
		"jyingApiKey",
		"jyingApiKeyConfigured",
		"jyingApiKeyEncrypted",
	}
	return s.DB.WithContext(ctx).Where("key IN ?", keys).Delete(&AppSetting{}).Error
}

func (s *Store) AllSettings(ctx context.Context) (map[string]json.RawMessage, error) {
	var rows []AppSetting
	if err := s.DB.WithContext(ctx).Find(&rows).Error; err != nil {
		return nil, err
	}
	output := make(map[string]json.RawMessage, len(rows))
	for _, row := range rows {
		output[row.Key] = json.RawMessage(row.ValueJSON)
	}
	return output, nil
}

func IsNotFound(err error) bool {
	return err == gorm.ErrRecordNotFound
}
