package auth

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestIssueAndParse(t *testing.T) {
	manager := NewManager("test-secret", time.Hour)
	session, token, err := manager.Issue(1, "admin", 7)
	if err != nil {
		t.Fatalf("issue: %v", err)
	}
	parsed, err := manager.Parse(token)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if parsed.UserID != 1 || parsed.Username != "admin" || parsed.CSRF != session.CSRF || parsed.Version != 7 {
		t.Fatalf("unexpected session: %+v", parsed)
	}
}

func TestTamperedTokenIsRejected(t *testing.T) {
	manager := NewManager("test-secret", time.Hour)
	_, token, err := manager.Issue(1, "admin", 1)
	if err != nil {
		t.Fatalf("issue: %v", err)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		t.Fatalf("unexpected token format")
	}
	if _, err := manager.Parse(parts[0] + "x." + parts[1]); err == nil {
		t.Fatal("expected tampered token to fail")
	}
}

func TestExpiredTokenIsRejected(t *testing.T) {
	manager := NewManager("test-secret", time.Second)
	manager.clock = func() time.Time { return time.Unix(1000, 0) }
	_, token, err := manager.Issue(1, "admin", 1)
	if err != nil {
		t.Fatalf("issue: %v", err)
	}
	manager.clock = func() time.Time { return time.Unix(1002, 0) }
	if _, err := manager.Parse(token); err != ErrExpired {
		t.Fatalf("expected ErrExpired, got %v", err)
	}
}

func TestLegacyTokenDefaultsToVersionOne(t *testing.T) {
	manager := NewManager("test-secret", time.Hour)
	manager.clock = func() time.Time { return time.Unix(1000, 0) }
	payload, err := json.Marshal(map[string]any{
		"i": 1,
		"u": "admin",
		"c": "csrf-token",
		"e": 1000 + int64(time.Hour/time.Second),
	})
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	token := encoded + "." + manager.sign(encoded)
	parsed, err := manager.Parse(token)
	if err != nil {
		t.Fatalf("parse legacy token: %v", err)
	}
	if parsed.Version != 1 {
		t.Fatalf("legacy token version = %d, want 1", parsed.Version)
	}
}
