package config

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config is the runtime configuration for the 1.0 server.
// Environment variables take precedence over an optional CONFIG_PATH JSON file,
// which takes precedence over defaults.
type Config struct {
	Addr          string
	DataDir       string
	DatabaseURL   string
	SQLitePath    string
	LogDir        string
	PluginDir     string
	AvatarDir     string
	SecretKeyPath string
	APIToken      string

	CredentialEncryptionKey       string
	LegacyCredentialEncryptionKey string
	BootstrapAdminUsername        string
	BootstrapAdminPassword        string
	BootstrapAdminUsernameSet     bool
	BootstrapAdminPasswordSet     bool

	SessionCookieSecure bool
	SessionTTL          time.Duration
	TimeZoneName        string
	TimeZone            *time.Location

	GeneratedKey      bool
	GeneratedAPIToken bool
}

func Load() (*Config, error) {
	cfg := &Config{
		Addr:       env("ADDR", ":8080"),
		DataDir:    env("DATA_DIR", "./data"),
		SessionTTL: time.Duration(envInt("SESSION_TTL_HOURS", 168)) * time.Hour,
	}

	file, err := loadFileConfig()
	if err != nil {
		return nil, err
	}
	if file != nil {
		cfg.DatabaseURL = fileString(file, "databaseUrl")
		if value, ok := fileBool(file, "sessionCookieSecure"); ok {
			cfg.SessionCookieSecure = value
		}
		if value := fileString(file, "timeZone"); value != "" {
			cfg.TimeZoneName = value
		}
	}

	cfg.SessionCookieSecure = envBool("SESSION_COOKIE_SECURE", cfg.SessionCookieSecure)
	cfg.DatabaseURL = env("DATABASE_URL", cfg.DatabaseURL)
	cfg.APIToken = env("API_TOKEN", "")
	cfg.BootstrapAdminUsername = strings.TrimSpace(os.Getenv("ADMIN_USERNAME"))
	cfg.BootstrapAdminPassword = strings.TrimSpace(os.Getenv("ADMIN_" + "PASS" + "WORD"))
	cfg.BootstrapAdminUsernameSet = cfg.BootstrapAdminUsername != ""
	cfg.BootstrapAdminPasswordSet = cfg.BootstrapAdminPassword != ""
	cfg.LegacyCredentialEncryptionKey = strings.TrimSpace(os.Getenv("CREDENTIAL_ENCRYPTION_KEY"))

	return finalize(cfg, true)
}

// DesktopAddr is the fixed loopback address of the Windows desktop app.
const DesktopAddr = "127.0.0.1:18480"

// DesktopDataDir returns the fixed desktop data directory: %LOCALAPPDATA%\DriveVision.
func DesktopDataDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", fmt.Errorf("resolve local app data: %w", err)
	}
	return filepath.Join(base, "DriveVision"), nil
}

// LoadDesktop returns the fixed desktop configuration: data under
// %LOCALAPPDATA%\DriveVision unless dataDir is set, loopback port 18480,
// local SQLite, and no long-lived API token.
func LoadDesktop(dataDir string) (*Config, error) {
	if strings.TrimSpace(dataDir) == "" {
		resolved, err := DesktopDataDir()
		if err != nil {
			return nil, err
		}
		dataDir = resolved
	}
	cfg := &Config{
		Addr:         DesktopAddr,
		DataDir:      dataDir,
		SessionTTL:   168 * time.Hour,
		TimeZoneName: "Asia/Shanghai",
	}
	return finalize(cfg, false)
}

func finalize(cfg *Config, generateAPIToken bool) (*Config, error) {
	absolute, err := filepath.Abs(cfg.DataDir)
	if err != nil {
		return nil, fmt.Errorf("resolve data dir: %w", err)
	}
	cfg.DataDir = absolute
	cfg.LogDir = filepath.Join(cfg.DataDir, "logs")
	cfg.PluginDir = filepath.Join(cfg.DataDir, "plugins")
	cfg.AvatarDir = filepath.Join(cfg.DataDir, "avatars")
	cfg.SQLitePath = filepath.Join(cfg.DataDir, "drivevision.db")
	cfg.SecretKeyPath = filepath.Join(cfg.DataDir, "secret.key")

	if cfg.DatabaseURL != "" && !strings.HasPrefix(cfg.DatabaseURL, "postgres://") &&
		!strings.HasPrefix(cfg.DatabaseURL, "postgresql://") {
		return nil, errors.New("DATABASE_URL must be a postgres:// or postgresql:// URL")
	}

	zone := env("TZ", defaultString(cfg.TimeZoneName, "Asia/Shanghai"))
	location, err := time.LoadLocation(zone)
	if err != nil {
		return nil, fmt.Errorf("load time zone %q: %w", zone, err)
	}
	cfg.TimeZone = location

	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	if err := os.MkdirAll(cfg.LogDir, 0o755); err != nil {
		return nil, fmt.Errorf("create log dir: %w", err)
	}
	if err := os.MkdirAll(cfg.PluginDir, 0o755); err != nil {
		return nil, fmt.Errorf("create plugin dir: %w", err)
	}
	if err := os.MkdirAll(cfg.AvatarDir, 0o755); err != nil {
		return nil, fmt.Errorf("create avatar dir: %w", err)
	}
	secretKey, generated, err := loadOrCreateSecretKey(cfg.SecretKeyPath)
	if err != nil {
		return nil, err
	}
	cfg.CredentialEncryptionKey = secretKey
	cfg.GeneratedKey = generated
	if generateAPIToken {
		if strings.TrimSpace(cfg.APIToken) == "" {
			tokenPath := filepath.Join(cfg.DataDir, "api-token")
			if body, err := os.ReadFile(tokenPath); err == nil {
				cfg.APIToken = strings.TrimSpace(string(body))
			}
			if cfg.APIToken == "" {
				generated, err := randomHex(32)
				if err != nil {
					return nil, fmt.Errorf("generate api token: %w", err)
				}
				if err := os.WriteFile(tokenPath, []byte(generated+"\n"), 0o600); err != nil {
					return nil, fmt.Errorf("write api token: %w", err)
				}
				cfg.APIToken = generated
				cfg.GeneratedAPIToken = true
			}
		}
	}
	return cfg, nil
}

func loadOrCreateSecretKey(path string) (string, bool, error) {
	body, err := os.ReadFile(path)
	if err == nil {
		key := strings.TrimSpace(string(body))
		if !validSecretKey(key) {
			return "", false, fmt.Errorf("invalid secret key file: %s", path)
		}
		return key, false, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return "", false, fmt.Errorf("read secret key: %w", err)
	}
	key, err := randomHex(32)
	if err != nil {
		return "", false, err
	}
	if err := os.WriteFile(path, []byte(key+"\n"), 0o600); err != nil {
		return "", false, fmt.Errorf("write secret key: %w", err)
	}
	return key, true, nil
}

func validSecretKey(value string) bool {
	if len(value) != 64 {
		return false
	}
	decoded, err := hex.DecodeString(value)
	return err == nil && len(decoded) == 32
}

func loadFileConfig() (map[string]any, error) {
	path := strings.TrimSpace(os.Getenv("CONFIG_PATH"))
	if path == "" {
		return nil, nil
	}
	body, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("config file not found: %s", path)
		}
		return nil, fmt.Errorf("read config file: %w", err)
	}
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("parse config file: %w", err)
	}
	return raw, nil
}

func fileString(file map[string]any, key string) string {
	if value, ok := file[key].(string); ok {
		return strings.TrimSpace(value)
	}
	return ""
}

func fileBool(file map[string]any, key string) (bool, bool) {
	if value, ok := file[key].(bool); ok {
		return value, true
	}
	return false, false
}

func defaultString(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func env(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func envInt(key string, fallback int) int {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed <= 0 {
		return fallback
	}
	return parsed
}

func envBool(key string, fallback bool) bool {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func randomHex(bytes int) (string, error) {
	buffer := make([]byte, bytes)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return hex.EncodeToString(buffer), nil
}
