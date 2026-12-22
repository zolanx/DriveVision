package plugins

import (
	"errors"
	"strings"
	"testing"

	"github.com/zolanx/drivevision/internal/domain"
)

func validTypedManifest() Manifest {
	return Manifest{
		SchemaVersion: 1,
		ID:            "sample-plugin",
		Name:          "Sample",
		Version:       "1.0.0",
		APIVersion:    "1.0",
		Runtime:       "wasm",
		Activation:    "toggle",
		Type:          "task",
		Entry:         "plugin.wasm",
	}
}

func TestManifestTypeValidation(t *testing.T) {
	missing := validTypedManifest()
	missing.Type = ""
	if err := missing.Validate(); err == nil || !strings.Contains(err.Error(), "manifest.type") {
		t.Fatalf("missing type error = %v", err)
	}

	unknown := validTypedManifest()
	unknown.Type = "subscription"
	if err := unknown.Validate(); err == nil || !strings.Contains(err.Error(), "permissions.subscriptions") {
		t.Fatalf("subscription without permission error = %v", err)
	}
	unknown.Permissions.Subscriptions = true
	if err := unknown.Validate(); err != nil {
		t.Fatalf("subscription manifest should validate: %v", err)
	}

	invalid := validTypedManifest()
	invalid.Type = "plugin"
	if err := invalid.Validate(); err == nil || !strings.Contains(err.Error(), "manifest.type") {
		t.Fatalf("unknown type error = %v", err)
	}
}

func TestBuiltinManifestsHaveValidTypes(t *testing.T) {
	for _, item := range builtinPlugins {
		manifest := builtinManifest(item)
		if !pluginTypeSet[manifest.Type] {
			t.Fatalf("builtin %s type = %q", item.id, manifest.Type)
		}
		if manifest.Type == "subscription" && !manifest.Permissions.Subscriptions {
			t.Fatalf("builtin %s subscription type requires permissions.subscriptions", item.id)
		}
		for _, capability := range manifest.Capabilities {
			if !capabilitySet[capability] {
				t.Fatalf("builtin %s capability = %q", item.id, capability)
			}
		}
	}
}

func TestDoubanWishUsesSubscriptionType(t *testing.T) {
	for _, item := range builtinPlugins {
		if item.id != doubanWishPluginID {
			continue
		}
		manifest := builtinManifest(item)
		if manifest.Type != "subscription" {
			t.Fatalf("douban-wish type = %q, want subscription", manifest.Type)
		}
		if !manifest.HasCapability("task") {
			t.Fatalf("douban-wish capabilities = %v, want task", manifest.Capabilities)
		}
		for _, field := range manifest.ConfigFields {
			if field.Key == "cron" && field.Type != "cron" {
				t.Fatalf("douban-wish cron field type = %q, want cron", field.Type)
			}
		}
		return
	}
	t.Fatal("douban-wish builtin missing")
}

func TestParseCapabilitiesRejectsUnknownType(t *testing.T) {
	_, err := parseCapabilities(map[string]any{
		"capabilities": []map[string]any{{"id": "sample.task", "type": "subscription"}},
	})
	if err == nil {
		t.Fatal("expected unknown capability type error")
	}
	rows, err := parseCapabilities(map[string]any{
		"capabilities": []map[string]any{{"id": "sample.task", "type": "task"}},
	})
	if err != nil {
		t.Fatalf("valid capability: %v", err)
	}
	if len(rows) != 1 || rows[0].Type != "task" {
		t.Fatalf("rows = %+v", rows)
	}
}

func TestValidateCronConfig(t *testing.T) {
	manifest := Manifest{ConfigFields: []ConfigField{
		{Key: "cron", Label: "执行周期", Type: "cron", Required: true},
		{Key: "note", Label: "备注", Type: "text"},
	}}
	if err := validateCronConfig(manifest, map[string]any{"cron": "*/30 * * * *"}); err != nil {
		t.Fatalf("valid cron rejected: %v", err)
	}
	invalidErr := validateCronConfig(manifest, map[string]any{"cron": "not a cron"})
	if invalidErr == nil {
		t.Fatal("invalid cron accepted")
	}
	var appErr *domain.AppError
	if !errors.As(invalidErr, &appErr) || appErr.Status != 400 {
		t.Fatalf("invalid cron error = %#v, want status 400", invalidErr)
	}
	if err := validateCronConfig(manifest, map[string]any{"cron": "@daily"}); err == nil {
		t.Fatal("descriptor cron accepted")
	}
	if err := validateCronConfig(manifest, map[string]any{"cron": ""}); err == nil {
		t.Fatal("empty required cron accepted")
	}
	if err := validateCronConfig(manifest, map[string]any{"note": "x"}); err == nil {
		t.Fatal("missing required cron accepted")
	}
}
