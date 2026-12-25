package domain

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"sync"

	"github.com/zolanx/drivevision/internal/store"
)

var (
	cloudClientDefinitionsMu sync.RWMutex
	dynamicCloudClients      = map[string]CloudClientDefinition{}
)

type cloudClientPluginManifest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Type        string `json:"type"`
	Permissions struct {
		CloudClient bool `json:"cloudClient"`
		CloudFiles  bool `json:"cloudFiles"`
	} `json:"permissions"`
	CloudClient *struct {
		Available        bool            `json:"available"`
		LoginMethods     []string        `json:"loginMethods"`
		CredentialTypes  []string        `json:"credentialTypes"`
		ShareHosts       []string        `json:"shareHosts"`
		Capabilities     map[string]bool `json:"capabilities"`
		FileCapabilities map[string]bool `json:"fileCapabilities"`
		Mark             string          `json:"mark"`
		Accent           string          `json:"accent"`
	} `json:"cloudClient"`
}

func RefreshCloudClientDefinitions(ctx context.Context, db *store.Store) {
	if db == nil {
		return
	}
	rows, err := db.ListPluginInstallations(ctx)
	if err != nil {
		return
	}
	builtin := map[string]bool{}
	for _, definition := range builtinCloudClientDefinitions() {
		builtin[definition.ID] = true
	}
	next := map[string]CloudClientDefinition{}
	for _, row := range rows {
		if row.Status != "installed" || builtin[row.PluginID] {
			continue
		}
		var manifest cloudClientPluginManifest
		if json.Unmarshal([]byte(row.Manifest), &manifest) != nil ||
			manifest.Type != "cloud-client" || !manifest.Permissions.CloudClient ||
			manifest.CloudClient == nil || !manifest.CloudClient.Available {
			continue
		}
		descriptor := manifest.CloudClient
		loginMethods := append([]string(nil), descriptor.LoginMethods...)
		if len(loginMethods) == 0 {
			loginMethods = []string{"cookie"}
		}
		credentialTypes := append([]string(nil), descriptor.CredentialTypes...)
		if len(credentialTypes) == 0 {
			credentialTypes = []string{"cookie"}
		}
		shareHosts := make([]string, 0, len(descriptor.ShareHosts))
		for _, host := range descriptor.ShareHosts {
			if normalized := strings.ToLower(strings.TrimSpace(host)); normalized != "" {
				shareHosts = append(shareHosts, normalized)
			}
		}
		fileCapabilities := map[string]bool{}
		for _, capability := range []string{"browse", "move", "copy", "delete", "rename"} {
			if descriptor.FileCapabilities != nil {
				fileCapabilities[capability] = descriptor.FileCapabilities[capability]
			} else {
				fileCapabilities[capability] = manifest.Permissions.CloudFiles
			}
		}
		reasons := map[string]string{}
		for capability, enabled := range fileCapabilities {
			if !enabled {
				reasons[capability] = "该网盘客户端未声明此文件操作能力。"
			}
		}
		mark := strings.TrimSpace(descriptor.Mark)
		if mark == "" {
			runes := []rune(strings.TrimSpace(manifest.Name))
			if len(runes) > 0 {
				mark = string(runes[0])
			}
		}
		accent := strings.TrimSpace(descriptor.Accent)
		if accent == "" {
			accent = "#64748b"
		}
		next[row.PluginID] = CloudClientDefinition{
			ID: row.PluginID, Name: manifest.Name, Description: manifest.Description,
			Accent: accent, Mark: mark, ShareHosts: shareHosts,
			LoginMethods: loginMethods, CredentialTypes: credentialTypes,
			Capabilities: descriptor.Capabilities, FileCapabilities: fileCapabilities,
			FileCapabilityReasons: reasons, CredentialHint: "粘贴该网盘客户端提供的凭据",
		}
	}
	cloudClientDefinitionsMu.Lock()
	dynamicCloudClients = next
	cloudClientDefinitionsMu.Unlock()
}

func mergedCloudClientDefinitions(builtins []CloudClientDefinition) []CloudClientDefinition {
	cloudClientDefinitionsMu.RLock()
	extra := make([]CloudClientDefinition, 0, len(dynamicCloudClients))
	for _, definition := range dynamicCloudClients {
		extra = append(extra, definition)
	}
	cloudClientDefinitionsMu.RUnlock()
	sort.Slice(extra, func(left, right int) bool {
		if extra[left].Name == extra[right].Name {
			return extra[left].ID < extra[right].ID
		}
		return extra[left].Name < extra[right].Name
	})
	return append(builtins, extra...)
}
