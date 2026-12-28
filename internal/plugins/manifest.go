package plugins

import (
	"errors"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/zolanx/drivevision/internal/offline"
)

var (
	pluginIDPattern  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	versionPattern   = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$`)
	capabilitySet    = map[string]bool{"cloud-client": true, "metadata-provider": true, "notification-channel": true, "task": true, "resource-source": true, "service": true}
	pluginTypeSet    = map[string]bool{"cloud-client": true, "metadata-provider": true, "notification-channel": true, "task": true, "subscription": true, "resource-source": true, "service": true}
	activationValues = map[string]bool{"required": true, "always-on": true, "toggle": true}
)

type Permissions struct {
	Network             []string `json:"network"`
	Storage             bool     `json:"storage"`
	Secrets             bool     `json:"secrets"`
	HTTP                bool     `json:"http"`
	Scheduler           bool     `json:"scheduler"`
	Notifications       []string `json:"notifications"`
	MetadataSources     []string `json:"metadataSources"`
	Subscriptions       bool     `json:"subscriptions"`
	CloudClient         bool     `json:"cloudClient"`
	CloudFiles          bool     `json:"cloudFiles"`
	ResourceSource      bool     `json:"resourceSource"`
	MetadataProvider    bool     `json:"metadataProvider"`
	NotificationChannel bool     `json:"notificationChannel"`
	Services            bool     `json:"services"`
	DataActions         bool     `json:"dataActions"`
}

type ConfigField struct {
	Key          string   `json:"key"`
	Label        string   `json:"label"`
	Type         string   `json:"type"`
	Secret       bool     `json:"secret"`
	Required     bool     `json:"required"`
	DefaultValue any      `json:"defaultValue"`
	Help         string   `json:"help"`
	Options      []string `json:"options,omitempty"`
}

type UIPage struct {
	Key   string `json:"key"`
	Title string `json:"title"`
	Icon  string `json:"icon"`
}

type UIConfig struct {
	Entry string   `json:"entry"`
	Pages []UIPage `json:"pages"`
}

type Manifest struct {
	SchemaVersion     int                  `json:"schemaVersion"`
	ID                string               `json:"id"`
	Name              string               `json:"name"`
	Description       string               `json:"description"`
	Version           string               `json:"version"`
	Author            string               `json:"author"`
	Icon              string               `json:"icon"`
	APIVersion        string               `json:"apiVersion"`
	Runtime           string               `json:"runtime"`
	Activation        string               `json:"activation"`
	Type              string               `json:"type"`
	Entry             string               `json:"entry"`
	Capabilities      []string             `json:"capabilities"`
	Permissions       Permissions          `json:"permissions"`
	CloudClient       *CloudClientManifest `json:"cloudClient,omitempty"`
	ConfigFields      []ConfigField        `json:"configFields"`
	UI                UIConfig             `json:"ui"`
	DataRetentionDays int                  `json:"dataRetentionDays"`
	DataView          bool                 `json:"dataView"`
	Purge             bool                 `json:"purge"`
	Reset             bool                 `json:"reset"`
	Homepage          string               `json:"homepage"`
}

type CloudClientManifest struct {
	OfflineDownload  *offline.Capabilities `json:"offlineDownload,omitempty"`
	Available        bool                  `json:"available"`
	LoginMethods     []string              `json:"loginMethods"`
	CredentialTypes  []string              `json:"credentialTypes"`
	ShareHosts       []string              `json:"shareHosts"`
	Capabilities     map[string]bool       `json:"capabilities"`
	FileCapabilities map[string]bool       `json:"fileCapabilities,omitempty"`
	Mark             string                `json:"mark"`
	Accent           string                `json:"accent"`
}

func (m Manifest) Validate() error {
	if m.SchemaVersion != 1 {
		return fmt.Errorf("manifest.schemaVersion must be 1")
	}
	if !pluginIDPattern.MatchString(m.ID) {
		return errors.New("manifest.id must match ^[a-z0-9][a-z0-9-]{0,63}$")
	}
	if strings.TrimSpace(m.Name) == "" {
		return errors.New("manifest.name is required")
	}
	if !versionPattern.MatchString(m.Version) {
		return errors.New("manifest.version must be a semantic version")
	}
	if m.APIVersion != "1.0" {
		return errors.New("manifest.apiVersion must be 1.0")
	}
	if m.Runtime != "wasm" {
		return errors.New("manifest.runtime must be wasm")
	}
	if !pluginTypeSet[m.Type] {
		return errors.New("manifest.type must be cloud-client, metadata-provider, notification-channel, task, subscription, resource-source or service")
	}
	if m.Type == "subscription" && !m.Permissions.Subscriptions {
		return errors.New("manifest.type subscription requires permissions.subscriptions")
	}
	if m.Type == "resource-source" && !m.Permissions.ResourceSource {
		return errors.New("manifest.type resource-source requires permissions.resourceSource")
	}
	if m.Type == "resource-source" && !m.HasCapability("resource-source") {
		return errors.New("manifest.type resource-source requires capability resource-source")
	}
	if m.Type == "cloud-client" && (!m.Permissions.CloudClient || m.CloudClient == nil || !m.CloudClient.Available) {
		return errors.New("manifest.type cloud-client requires permissions.cloudClient and an available cloudClient descriptor")
	}
	if m.CloudClient != nil && !m.Permissions.CloudClient {
		return errors.New("manifest cloudClient requires permissions.cloudClient")
	}
	if m.HasCapability("resource-source") && m.Type != "resource-source" {
		return errors.New("manifest capability resource-source requires type resource-source")
	}
	if m.HasCapability("resource-source") && !m.Permissions.ResourceSource {
		return errors.New("manifest capability resource-source requires permissions.resourceSource")
	}
	if !activationValues[m.Activation] {
		return errors.New("manifest.activation must be required, always-on or toggle")
	}
	if !safeRelative(m.Entry) || !strings.HasSuffix(m.Entry, ".wasm") {
		return errors.New("manifest.entry must be a relative .wasm path")
	}
	if m.UI.Entry != "" && (!safeRelative(m.UI.Entry) || !strings.HasSuffix(m.UI.Entry, ".html")) {
		return errors.New("manifest.ui.entry must be a relative .html path")
	}
	for _, capability := range m.Capabilities {
		if !capabilitySet[capability] {
			return fmt.Errorf("unknown capability %q", capability)
		}
	}
	for _, endpoint := range m.Permissions.Network {
		parsed, err := url.Parse(endpoint)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
			return fmt.Errorf("network permission must be an https URL: %q", endpoint)
		}
	}
	if m.DataRetentionDays < 0 {
		return errors.New("manifest.dataRetentionDays must not be negative")
	}
	if m.Homepage != "" {
		parsed, err := url.Parse(m.Homepage)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
			return fmt.Errorf("manifest.homepage must be an https URL: %q", m.Homepage)
		}
	}
	return nil
}

func (m Manifest) HasCapability(name string) bool {
	for _, capability := range m.Capabilities {
		if capability == name {
			return true
		}
	}
	return false
}

func safeRelative(value string) bool {
	if value == "" || strings.HasPrefix(value, "/") || strings.Contains(value, "\\") {
		return false
	}
	clean := path.Clean(value)
	return clean == value && clean != "." && !strings.HasPrefix(clean, "../")
}
