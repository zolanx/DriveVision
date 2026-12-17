package domain

import (
	"context"
	"testing"
)

func TestSaveSettingsModelAPIKeyClearAndPreserve(t *testing.T) {
	service, _, _ := notificationTestService(t)
	ctx := context.Background()
	modelID := "custom-model"

	save := func(apiKey string, clear bool) *Settings {
		t.Helper()
		updated, err := service.SaveSettings(ctx, map[string]any{
			"modelConfigs": []map[string]any{{
				"id": modelID, "name": "Custom", "baseUrl": "https://example.com/v1",
				"modelId": "custom-1", "apiKey": apiKey, "clearApiKey": clear,
			}},
		})
		if err != nil {
			t.Fatalf("save settings: %v", err)
		}
		return updated
	}

	updated := save("secret-key", false)
	model := findModelConfig(updated.ModelConfigs, modelID)
	if model == nil || model.APIKey != "secret-key" || !model.APIKeyConfigured {
		t.Fatalf("api key was not saved: %+v", model)
	}

	updated = save("", false)
	model = findModelConfig(updated.ModelConfigs, modelID)
	if model == nil || model.APIKey != "secret-key" || !model.APIKeyConfigured {
		t.Fatalf("api key was not preserved: %+v", model)
	}

	updated = save("", true)
	model = findModelConfig(updated.ModelConfigs, modelID)
	if model == nil || model.APIKey != "" || model.APIKeyConfigured {
		t.Fatalf("api key was not cleared: %+v", model)
	}
}

func findModelConfig(models []ModelConfig, id string) *ModelConfig {
	for index := range models {
		if models[index].ID == id {
			return &models[index]
		}
	}
	return nil
}
