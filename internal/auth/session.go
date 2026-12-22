package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	SessionCookie = "dv_session"
	CSRFCookie    = "dv_csrf"
)

var (
	ErrInvalidToken = errors.New("invalid session token")
	ErrExpired      = errors.New("session expired")
)

type Session struct {
	UserID   int64  `json:"i"`
	Username string `json:"u"`
	CSRF     string `json:"c"`
	Expires  int64  `json:"e"`
	Version  int64  `json:"v"`
}

type Manager struct {
	key   []byte
	ttl   time.Duration
	clock func() time.Time
}

func NewManager(secret string, ttl time.Duration) *Manager {
	sum := sha256.Sum256([]byte("drivevision/session/" + secret))
	return &Manager{key: sum[:], ttl: ttl, clock: time.Now}
}

func (m *Manager) Issue(userID int64, username string, version int64) (Session, string, error) {
	csrf, err := randomToken(16)
	if err != nil {
		return Session{}, "", err
	}
	return m.IssueWithCSRF(userID, username, csrf, version)
}

func (m *Manager) IssueWithCSRF(userID int64, username, csrf string, version int64) (Session, string, error) {
	if version <= 0 {
		version = 1
	}
	session := Session{
		UserID:   userID,
		Username: username,
		CSRF:     csrf,
		Expires:  m.clock().Add(m.ttl).Unix(),
		Version:  version,
	}
	payload, err := json.Marshal(session)
	if err != nil {
		return Session{}, "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	signature := m.sign(encoded)
	return session, encoded + "." + signature, nil
}

func (m *Manager) Parse(token string) (Session, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return Session{}, ErrInvalidToken
	}
	expected := m.sign(parts[0])
	if !hmac.Equal([]byte(expected), []byte(parts[1])) {
		return Session{}, ErrInvalidToken
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return Session{}, ErrInvalidToken
	}
	var session Session
	if err := json.Unmarshal(payload, &session); err != nil {
		return Session{}, ErrInvalidToken
	}
	if session.Version == 0 {
		session.Version = 1
	}
	if session.UserID <= 0 || session.Username == "" || session.CSRF == "" {
		return Session{}, ErrInvalidToken
	}
	if session.Version < 1 {
		return Session{}, ErrInvalidToken
	}
	if m.clock().Unix() >= session.Expires {
		return Session{}, ErrExpired
	}
	return session, nil
}

func (m *Manager) sign(payload string) string {
	mac := hmac.New(sha256.New, m.key)
	_, _ = mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func randomToken(size int) (string, error) {
	buffer := make([]byte, size)
	if _, err := rand.Read(buffer); err != nil {
		return "", fmt.Errorf("random token: %w", err)
	}
	return hex.EncodeToString(buffer), nil
}
