package plugins

import (
	"encoding/json"
	"testing"
)

func TestCloudClientManifestMustDeclareDescriptor(t *testing.T) {
	var missing Manifest
	if err := json.Unmarshal([]byte(`{
  "schemaVersion": 1, "id": "third-cloud", "name": "Third", "version": "1.0.0",
  "apiVersion": "1.0", "runtime": "wasm", "activation": "toggle",
  "type": "cloud-client", "entry": "plugin.wasm",
  "permissions": {"cloudClient": true}
}`), &missing); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if err := missing.Validate(); err == nil {
		t.Fatal("cloud-client manifest without descriptor should fail validation")
	}

	var valid Manifest
	if err := json.Unmarshal([]byte(`{
  "schemaVersion": 1, "id": "third-cloud", "name": "Third", "version": "1.0.0",
  "apiVersion": "1.0", "runtime": "wasm", "activation": "toggle",
  "type": "cloud-client", "entry": "plugin.wasm",
  "permissions": {"cloudClient": true},
  "cloudClient": {
    "available": true, "loginMethods": ["cookie"], "credentialTypes": ["cookie"],
    "shareHosts": ["third.example.com"], "capabilities": {"shareLink": true}
  }
}`), &valid); err != nil {
		t.Fatalf("unmarshal valid manifest: %v", err)
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid cloud-client manifest rejected: %v", err)
	}
}
