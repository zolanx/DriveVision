package desktop

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const DefaultPort = 18480

type Config struct {
	Port               int               `json:"port"`
	Window             WindowState       `json:"window"`
	CloseHintShown     bool              `json:"closeHintShown"`
	ChecklistDismissed bool              `json:"checklistDismissed"`
	Notifications      NotificationPrefs `json:"notifications"`
}

type WindowState struct {
	HasBounds bool `json:"hasBounds"`
	Width     int  `json:"width,omitempty"`
	Height    int  `json:"height,omitempty"`
	X         int  `json:"x,omitempty"`
	Y         int  `json:"y,omitempty"`
	Maximised bool `json:"maximised,omitempty"`
}

func DefaultConfig() Config {
	return Config{Port: DefaultPort, Notifications: DefaultNotificationPrefs()}
}

func configPath(dataDir string) string {
	return filepath.Join(dataDir, "desktop.json")
}

func LoadConfig(dataDir string) (Config, error) {
	body, err := os.ReadFile(configPath(dataDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return DefaultConfig(), nil
		}
		return DefaultConfig(), fmt.Errorf("read desktop config: %w", err)
	}
	cfg := DefaultConfig()
	if err := json.Unmarshal(body, &cfg); err != nil {
		return DefaultConfig(), fmt.Errorf("parse desktop config: %w", err)
	}
	if err := ValidatePort(cfg.Port); err != nil {
		return DefaultConfig(), err
	}
	return cfg, nil
}

func SavePort(dataDir string, port int) error {
	if err := ValidatePort(port); err != nil {
		return err
	}
	return updateConfig(dataDir, func(cfg *Config) { cfg.Port = port })
}

func SaveWindowState(dataDir string, state WindowState) error {
	return updateConfig(dataDir, func(cfg *Config) { cfg.Window = state })
}

func SaveNotificationPrefs(dataDir string, prefs NotificationPrefs) error {
	return updateConfig(dataDir, func(cfg *Config) { cfg.Notifications = prefs })
}

func MarkCloseHintShown(dataDir string) error {
	return updateConfig(dataDir, func(cfg *Config) { cfg.CloseHintShown = true })
}

func MarkChecklistDismissed(dataDir string) error {
	return updateConfig(dataDir, func(cfg *Config) { cfg.ChecklistDismissed = true })
}

func updateConfig(dataDir string, mutate func(*Config)) error {
	cfg := DefaultConfig()
	if loaded, err := LoadConfig(dataDir); err == nil {
		cfg = loaded
	}
	mutate(&cfg)
	body, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	body = append(body, '\n')
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	path := configPath(dataDir)
	temp := path + ".tmp"
	if err := os.WriteFile(temp, body, 0o600); err != nil {
		return err
	}
	if err := os.Rename(temp, path); err != nil {
		_ = os.Remove(temp)
		return err
	}
	return nil
}

func ValidatePort(port int) error {
	if port < 1 || port > 65535 {
		return errors.New("端口必须在 1–65535 之间。")
	}
	return nil
}

func Addr(port int) string {
	return net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
}

func BaseURL(port int) string {
	return "http://" + Addr(port)
}

func PortFromAddr(addr string) (int, error) {
	_, portText, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return 0, err
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		return 0, fmt.Errorf("invalid port in %q", addr)
	}
	return port, nil
}

func PortAvailable(port int) bool {
	listener, err := net.Listen("tcp", Addr(port))
	if err != nil {
		return false
	}
	_ = listener.Close()
	return true
}
