package domain

type OfflineSettings struct {
	Method       string `json:"method"`
	Protocol     string `json:"protocol"`
	TimeoutHours int    `json:"timeoutHours"`
	PollSeconds  int    `json:"pollSeconds"`
	Concurrency  int    `json:"concurrency"`
	Retries      int    `json:"retries"`
	AutoRemove   bool   `json:"autoRemove"`
}

type OfflineSubmitInput struct {
	RequestID      string             `json:"requestId"`
	Mode           string             `json:"mode"`
	Duplicate      string             `json:"duplicate"`
	TargetPath     string             `json:"targetPath"`
	AccountID      int64              `json:"accountId"`
	SubscriptionID int64              `json:"subscriptionId"`
	InspectionID   int64              `json:"-"`
	Items          []OfflineInputItem `json:"items"`
}

type OfflineInputItem struct {
	URL            string   `json:"url"`
	Name           string   `json:"name"`
	MetadataSource string   `json:"metadataSource"`
	MediaType      string   `json:"mediaType"`
	ExternalID     string   `json:"externalId"`
	SeasonNumber   int      `json:"seasonNumber"`
	EpisodeNumber  int      `json:"episodeNumber"`
	Episodes       []int    `json:"episodes"`
	Sources        []string `json:"sources"`
}

// OfflineOutcome is returned after checking the actual files. Registered
// permits record removal only after the library transaction has committed.
type OfflineOutcome struct {
	Status     string
	Message    string
	Registered bool
}
