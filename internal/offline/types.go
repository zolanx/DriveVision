// Package offline defines the cloud client contract for remote downloads.
package offline

import "slices"

// Protocols lists only protocols with both create and status support.
type Capabilities struct {
	Protocols     []string `json:"protocols"`
	FileSelection bool     `json:"fileSelection"`
	Progress      bool     `json:"progress"`
	Cancel        bool     `json:"cancel"`
	RemoveTask    bool     `json:"removeTask"`
}

func (c Capabilities) Supports(protocol string) bool {
	return (protocol == "ed2k" || protocol == "magnet") && slices.Contains(c.Protocols, protocol)
}

type Request struct {
	ResolvedResourceID string   `json:"-"`
	Protocol           string   `json:"protocol,omitempty"`
	URL                string   `json:"url,omitempty"`
	TargetPath         string   `json:"targetPath,omitempty"`
	RemoteID           string   `json:"remoteId,omitempty"`
	FileIDs            []string `json:"fileIds,omitempty"`
}

type Result struct {
	UpdatedCredential  string   `json:"-"`
	ResolvedResourceID string   `json:"-"`
	RemoteID           string   `json:"remoteId,omitempty"`
	Status             string   `json:"status,omitempty"`
	Message            string   `json:"message,omitempty"`
	Progress           *float64 `json:"progress,omitempty"`
	Speed              *int64   `json:"speed,omitempty"`
	RemainingSeconds   *int64   `json:"remainingSeconds,omitempty"`
	Files              []File   `json:"files,omitempty"`
}

type File struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Size int64  `json:"size"`
}
