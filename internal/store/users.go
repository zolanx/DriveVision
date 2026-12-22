package store

import (
	"context"
	"time"

	"gorm.io/gorm"
)

func (s *Store) CountUsers(ctx context.Context) (int64, error) {
	var count int64
	err := s.DB.WithContext(ctx).Model(&User{}).Count(&count).Error
	return count, err
}

func (s *Store) GetUserByUsername(ctx context.Context, username string) (*User, error) {
	var user User
	if err := s.DB.WithContext(ctx).Where("username = ?", username).First(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Store) GetUserByID(ctx context.Context, id int64) (*User, error) {
	var user User
	if err := s.DB.WithContext(ctx).First(&user, id).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Store) FirstActiveAdmin(ctx context.Context) (*User, error) {
	var user User
	if err := s.DB.WithContext(ctx).
		Where("role = ? AND status = ?", "admin", "active").
		Order("id ASC").
		First(&user).Error; err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Store) ListUsers(ctx context.Context) ([]User, error) {
	var users []User
	err := s.DB.WithContext(ctx).Order("id ASC").Find(&users).Error
	return users, err
}

func (s *Store) CreateUser(ctx context.Context, user *User) error {
	now := time.Now().UTC()
	if user.CreatedAt.IsZero() {
		user.CreatedAt = now
	}
	user.UpdatedAt = now
	return s.DB.WithContext(ctx).Create(user).Error
}

func (s *Store) UpdateUserPassword(ctx context.Context, id int64, hash string) error {
	result := s.DB.WithContext(ctx).Model(&User{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"password_hash": hash,
			"session_version":            gorm.Expr("session_version + 1"),
			"updated_at":                 time.Now().UTC(),
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (s *Store) UpdateUserProfile(ctx context.Context, id int64, username, nickname, email, avatarFile string) error {
	result := s.DB.WithContext(ctx).Model(&User{}).
		Where("id = ?", id).
		Updates(map[string]any{
			"username":    username,
			"nickname":    nickname,
			"email":       email,
			"avatar_file": avatarFile,
			"updated_at":  time.Now().UTC(),
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}
