package desktop

import (
	"testing"
	"time"
)

func TestBootstrapCodeIsOneTime(t *testing.T) {
	bootstrap, err := NewBootstrap(time.Minute)
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	code := bootstrap.Code()
	if code == "" {
		t.Fatal("bootstrap code is empty")
	}
	if bootstrap.Redeem("wrong") {
		t.Fatal("wrong code was accepted")
	}
	if !bootstrap.Redeem(code) {
		t.Fatal("valid code was rejected")
	}
	if bootstrap.Redeem(code) {
		t.Fatal("code was accepted twice")
	}
	if bootstrap.Code() != "" {
		t.Fatal("code still available after redeem")
	}
}

func TestBootstrapCodeExpires(t *testing.T) {
	now := time.Unix(1000, 0)
	bootstrap, err := newBootstrap(time.Minute, func() time.Time { return now })
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	code := bootstrap.Code()
	now = now.Add(2 * time.Minute)
	if bootstrap.Redeem(code) {
		t.Fatal("expired code was accepted")
	}
}

func TestBootstrapRequiresPositiveTTL(t *testing.T) {
	if _, err := NewBootstrap(0); err == nil {
		t.Fatal("expected error for zero ttl")
	}
}

func TestBootstrapRefreshIssuesFreshCode(t *testing.T) {
	now := time.Unix(1000, 0)
	bootstrap, err := newBootstrap(time.Minute, func() time.Time { return now })
	if err != nil {
		t.Fatalf("new bootstrap: %v", err)
	}
	old := bootstrap.Code()
	now = now.Add(2 * time.Minute)
	if err := bootstrap.Refresh(); err != nil {
		t.Fatalf("refresh bootstrap: %v", err)
	}
	fresh := bootstrap.Code()
	if fresh == "" || fresh == old {
		t.Fatalf("refreshed code = %q, want a new code", fresh)
	}
	if bootstrap.Redeem(old) {
		t.Fatal("old code was accepted after refresh")
	}
	if !bootstrap.Redeem(fresh) {
		t.Fatal("refreshed code was rejected")
	}
}
