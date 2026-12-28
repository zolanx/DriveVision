package cloudprovider

import (
	"context"

	"github.com/zolanx/drivevision/internal/offline"
)

// OfflineProvider extends Provider. Each advertised protocol must implement create
// and status. The remaining actions are resolve, cancel and remove.
type OfflineProvider interface {
	OfflineCapabilities() offline.Capabilities
	Offline(ctx context.Context, credential, action string, req offline.Request) (offline.Result, error)
}
