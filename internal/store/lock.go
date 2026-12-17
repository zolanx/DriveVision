package store

import (
	"context"
	"time"
)

// AcquireLock takes a lease-backed lock. Both PostgreSQL and SQLite support
// ON CONFLICT, and the second statement only wins when the previous owner's
// lease has expired (or the same owner is refreshing it).
func (s *Store) AcquireLock(ctx context.Context, name, owner string, ttl time.Duration) (bool, error) {
	now := time.Now().UTC()
	expires := now.Add(ttl)

	insert := s.DB.WithContext(ctx).Exec(
		`INSERT INTO lock (name, owner, expires_at) VALUES (?, ?, ?)
		 ON CONFLICT (name) DO NOTHING`,
		name, owner, expires,
	)
	if insert.Error != nil {
		return false, insert.Error
	}
	if insert.RowsAffected == 1 {
		return true, nil
	}

	update := s.DB.WithContext(ctx).Exec(
		`UPDATE lock SET owner = ?, expires_at = ?
		 WHERE name = ? AND (expires_at < ? OR owner = ?)`,
		owner, expires, name, now, owner,
	)
	if update.Error != nil {
		return false, update.Error
	}
	return update.RowsAffected == 1, nil
}

func (s *Store) ReleaseLock(ctx context.Context, name, owner string) error {
	return s.DB.WithContext(ctx).Exec(
		`DELETE FROM lock WHERE name = ? AND owner = ?`, name, owner,
	).Error
}
