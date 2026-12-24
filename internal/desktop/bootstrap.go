package desktop

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"sync"
	"time"
)

// BootstrapTTL is how long the one-time desktop bootstrap code stays valid.
const BootstrapTTL = 2 * time.Minute

// Bootstrap holds a one-time, short-lived code that exchanges for an admin session.
type Bootstrap struct {
	mu      sync.Mutex
	code    string
	expires time.Time
	ttl     time.Duration
	now     func() time.Time
}

func NewBootstrap(ttl time.Duration) (*Bootstrap, error) {
	return newBootstrap(ttl, time.Now)
}

func newBootstrap(ttl time.Duration, now func() time.Time) (*Bootstrap, error) {
	if ttl <= 0 {
		return nil, fmt.Errorf("bootstrap ttl must be positive")
	}
	buffer := make([]byte, 24)
	if _, err := rand.Read(buffer); err != nil {
		return nil, fmt.Errorf("generate bootstrap code: %w", err)
	}
	return &Bootstrap{
		code:    hex.EncodeToString(buffer),
		expires: now().Add(ttl),
		ttl:     ttl,
		now:     now,
	}, nil
}

// Refresh issues a new one-time code with a full TTL. The host calls it right
// before loading a window so a tray-first launch does not reuse an expired or
// already redeemed code.
func (b *Bootstrap) Refresh() error {
	buffer := make([]byte, 24)
	if _, err := rand.Read(buffer); err != nil {
		return fmt.Errorf("generate bootstrap code: %w", err)
	}
	b.mu.Lock()
	b.code = hex.EncodeToString(buffer)
	b.expires = b.now().Add(b.ttl)
	b.mu.Unlock()
	return nil
}

func (b *Bootstrap) Code() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.code
}

func (b *Bootstrap) Redeem(code string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.code == "" {
		return false
	}
	if b.now().After(b.expires) {
		b.code = ""
		return false
	}
	if subtle.ConstantTimeCompare([]byte(code), []byte(b.code)) != 1 {
		return false
	}
	b.code = ""
	return true
}
