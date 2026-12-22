package auth

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func testUserStore(t *testing.T) *store.Store {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{DataDir: dir, SQLitePath: filepath.Join(dir, "test.db")}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func TestEnsureAdminAndAuthenticate(t *testing.T) {
	ctx := context.Background()
	db := testUserStore(t)
	user, created, generated, err := EnsureAdmin(ctx, db, "", "secret")
	if err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	if !created || generated != "" {
		t.Fatalf("created=%v generated=%v", created, generated)
	}
	if user.Username != "admin" || user.Role != "admin" || user.Status != "active" {
		t.Fatalf("unexpected user: %+v", user)
	}
	again, created, generated, err := EnsureAdmin(ctx, db, "other", "secret")
	if err != nil {
		t.Fatalf("ensure admin again: %v", err)
	}
	if again != nil || created || generated != "" {
		t.Fatalf("expected no second admin")
	}
	if _, err := Authenticate(ctx, db, "admin", "wrong"); err != ErrInvalidCredentials {
		t.Fatalf("wrong password error = %v", err)
	}
	got, err := Authenticate(ctx, db, "admin", "secret")
	if err != nil {
		t.Fatalf("authenticate: %v", err)
	}
	if got.ID != user.ID {
		t.Fatalf("user id = %d, want %d", got.ID, user.ID)
	}
	if got.SessionVersion != 1 {
		t.Fatalf("session version = %d, want 1", got.SessionVersion)
	}
}

func TestEnsureAdminGeneratesRandomPassword(t *testing.T) {
	ctx := context.Background()
	db := testUserStore(t)
	user, created, generated, err := EnsureAdmin(ctx, db, "", "")
	if err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	if !created || generated == "" {
		t.Fatalf("created=%v generated=%v", created, generated)
	}
	if user.Username != "admin" {
		t.Fatalf("username = %q, want admin", user.Username)
	}
	if user.PasswordHash == "" {
		t.Fatal("generated password was not hashed")
	}
	if !CheckPassword(user.PasswordHash, generated) {
		t.Fatal("generated password does not match the stored hash")
	}
}

func TestResetPassword(t *testing.T) {
	ctx := context.Background()
	db := testUserStore(t)
	if _, _, _, err := EnsureAdmin(ctx, db, "admin", "old-secret"); err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	user, generated, ok, err := ResetPassword(ctx, db, "", "")
	if err != nil {
		t.Fatalf("reset: %v", err)
	}
	if !ok || generated == "" {
		t.Fatalf("expected generated password")
	}
	if _, err := Authenticate(ctx, db, user.Username, generated); err != nil {
		t.Fatalf("authenticate new password: %v", err)
	}
	if _, err := Authenticate(ctx, db, user.Username, "old-secret"); err == nil {
		t.Fatal("old password should fail")
	}
	updated, err := db.GetUserByID(ctx, user.ID)
	if err != nil {
		t.Fatalf("reload user: %v", err)
	}
	if updated.SessionVersion != 2 {
		t.Fatalf("session version = %d, want 2", updated.SessionVersion)
	}
	if _, _, _, err := ResetPassword(ctx, db, "", "explicit-secret"); err != nil {
		t.Fatalf("reset explicit: %v", err)
	}
	if _, err := Authenticate(ctx, db, "admin", "explicit-secret"); err != nil {
		t.Fatalf("authenticate explicit: %v", err)
	}
	updated, err = db.GetUserByID(ctx, user.ID)
	if err != nil {
		t.Fatalf("reload user after second reset: %v", err)
	}
	if updated.SessionVersion != 3 {
		t.Fatalf("session version = %d, want 3", updated.SessionVersion)
	}
}

func TestResetPasswordRequiresUsernameForMultipleUsers(t *testing.T) {
	ctx := context.Background()
	db := testUserStore(t)
	if _, _, _, err := EnsureAdmin(ctx, db, "admin", "secret"); err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	hash, err := HashPassword("secret")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	if err := db.CreateUser(ctx, &store.User{Username: "second", PasswordHash: hash, Role: "admin", Status: "active"}); err != nil {
		t.Fatalf("create second: %v", err)
	}
	if _, _, _, err := ResetPassword(ctx, db, "", "new-secret"); err != ErrUsernameRequired {
		t.Fatalf("expected ErrUsernameRequired, got %v", err)
	}
	if _, _, _, err := ResetPassword(ctx, db, "second", "new-secret"); err != nil {
		t.Fatalf("reset second: %v", err)
	}
}
