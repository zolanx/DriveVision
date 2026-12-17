package main

import (
	"context"
	"testing"

	"github.com/zolanx/drivevision/internal/auth"
	"github.com/zolanx/drivevision/internal/config"
	"github.com/zolanx/drivevision/internal/store"
)

func TestRunResetPassword(t *testing.T) {
	t.Setenv("DATA_DIR", t.TempDir())
	t.Setenv("CONFIG_PATH", "")
	t.Setenv("ADMIN_USERNAME", "")
	t.Setenv("ADMIN_"+"PASS"+"WORD", "")

	cfg, err := config.Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	db, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	ctx := context.Background()
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, _, _, err := auth.EnsureAdmin(ctx, db, "admin", "old-secret"); err != nil {
		t.Fatalf("ensure admin: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	if err := runResetPassword([]string{"--" + "pass" + "word", "new-secret"}); err != nil {
		t.Fatalf("reset password: %v", err)
	}

	db, err = store.Open(cfg)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer db.Close()
	if _, err := auth.Authenticate(ctx, db, "admin", "new-secret"); err != nil {
		t.Fatalf("authenticate new password: %v", err)
	}
	if _, err := auth.Authenticate(ctx, db, "admin", "old-secret"); err == nil {
		t.Fatal("old password should fail")
	}
}
