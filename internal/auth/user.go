package auth

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/bcrypt"

	"github.com/zolanx/drivevision/internal/store"
)

const bcryptCost = 12

var (
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrNoUsers            = errors.New("no users")
	ErrUsernameRequired   = errors.New("username required")
)

func HashPassword(plain string) (string, error) {
	if plain == "" {
		return "", errors.New("password is empty")
	}
	if len([]byte(plain)) > 72 {
		return "", errors.New("password must be at most 72 bytes")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(plain), bcryptCost)
	if err != nil {
		return "", fmt.Errorf("hash password: %w", err)
	}
	return string(hash), nil
}

func CheckPassword(hash, plain string) bool {
	if hash == "" || plain == "" {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(plain)) == nil
}

func DisplayName(user *store.User) string {
	if user == nil {
		return ""
	}
	if name := strings.TrimSpace(user.Nickname); name != "" {
		return name
	}
	return user.Username
}

// EnsureAdmin creates the first admin only when the users table is empty.
// The third return value is the generated plaintext password, empty when one was supplied.
func EnsureAdmin(ctx context.Context, db *store.Store, username, password string) (*store.User, bool, string, error) {
	count, err := db.CountUsers(ctx)
	if err != nil {
		return nil, false, "", err
	}
	if count > 0 {
		return nil, false, "", nil
	}
	username = strings.TrimSpace(username)
	if username == "" {
		username = "admin"
	}
	if len([]rune(username)) > 64 {
		return nil, false, "", errors.New("username must be at most 64 characters")
	}
	generated := ""
	if strings.TrimSpace(password) == "" {
		password, err = randomHex(12)
		if err != nil {
			return nil, false, "", err
		}
		generated = password
	}
	hash, err := HashPassword(password)
	if err != nil {
		return nil, false, "", err
	}
	user := &store.User{
		Username:       username,
		Nickname:       "",
		PasswordHash:   hash,
		Role:           "admin",
		Status:         "active",
		SessionVersion: 1,
	}
	if err := db.CreateUser(ctx, user); err != nil {
		return nil, false, "", err
	}
	return user, true, generated, nil
}

func Authenticate(ctx context.Context, db *store.Store, username, password string) (*store.User, error) {
	user, err := db.GetUserByUsername(ctx, strings.TrimSpace(username))
	if err != nil {
		return nil, ErrInvalidCredentials
	}
	if user.Status != "active" {
		return nil, ErrInvalidCredentials
	}
	if !CheckPassword(user.PasswordHash, password) {
		return nil, ErrInvalidCredentials
	}
	return user, nil
}

func ResetPassword(ctx context.Context, db *store.Store, username, password string) (*store.User, string, bool, error) {
	username = strings.TrimSpace(username)
	var user *store.User
	if username == "" {
		users, err := db.ListUsers(ctx)
		if err != nil {
			return nil, "", false, err
		}
		switch len(users) {
		case 0:
			return nil, "", false, ErrNoUsers
		case 1:
			user = &users[0]
		default:
			return nil, "", false, ErrUsernameRequired
		}
	} else {
		var err error
		user, err = db.GetUserByUsername(ctx, username)
		if err != nil {
			return nil, "", false, err
		}
	}
	generated := false
	if strings.TrimSpace(password) == "" {
		var err error
		password, err = randomHex(12)
		if err != nil {
			return nil, "", false, err
		}
		generated = true
	}
	hash, err := HashPassword(password)
	if err != nil {
		return nil, "", false, err
	}
	if err := db.UpdateUserPassword(ctx, user.ID, hash); err != nil {
		return nil, "", false, err
	}
	return user, password, generated, nil
}

func randomHex(size int) (string, error) {
	buffer := make([]byte, size)
	if _, err := rand.Read(buffer); err != nil {
		return "", fmt.Errorf("random value: %w", err)
	}
	return hex.EncodeToString(buffer), nil
}
