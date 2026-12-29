package domain

import (
	"time"

	"github.com/zolanx/drivevision/internal/offline"
)

type NamingPart struct {
	Type  string `json:"type"`
	Value string `json:"value"`
}

type ModelConfig struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	BaseURL          string `json:"baseUrl"`
	ModelID          string `json:"modelId"`
	APIKey           string `json:"apiKey,omitempty"`
	APIKeyConfigured bool   `json:"apiKeyConfigured"`
	ClearAPIKey      bool   `json:"clearApiKey,omitempty"`
	BuiltIn          bool   `json:"builtIn"`
	Free             bool   `json:"free"`
}

type MetadataConfigField struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"`
	Secret   bool     `json:"secret"`
	Required bool     `json:"required"`
	Default  any      `json:"defaultValue,omitempty"`
	Help     string   `json:"help,omitempty"`
	Options  []string `json:"options,omitempty"`
}

type MetadataProviderView struct {
	ID               string                `json:"id"`
	Name             string                `json:"name"`
	Description      string                `json:"description"`
	Version          string                `json:"version"`
	Required         bool                  `json:"required"`
	CanDisable       bool                  `json:"canDisable"`
	Capabilities     map[string]bool       `json:"capabilities"`
	Fields           []MetadataConfigField `json:"fields"`
	Values           map[string]any        `json:"values"`
	SecretConfigured map[string]bool       `json:"secretConfigured"`
}

type Settings struct {
	OfflineDownload        OfflineSettings        `json:"offlineDownload"`
	AppBaseURL             string                 `json:"appBaseUrl"`
	LibraryRoot            string                 `json:"libraryRoot"`
	StrmEnabled            bool                   `json:"strmEnabled"`
	StrmRoot               string                 `json:"strmRoot"`
	StrmPlaybackMode       string                 `json:"strmPlaybackMode"`
	TimeZoneName           string                 `json:"timeZone"`
	CustomDirectoryRules   string                 `json:"customDirectoryRules"`
	RestrictedRatingScope  string                 `json:"restrictedRatingScope"`
	InspectionTimes        []string               `json:"inspectionTimes"`
	InspectionConcurrency  int                    `json:"inspectionConcurrency"`
	ModelConfigs           []ModelConfig          `json:"modelConfigs"`
	ActiveModelID          string                 `json:"activeModelId"`
	DefaultMetadataSource  string                 `json:"defaultMetadataSource"`
	SearchMetadataSources  []string               `json:"searchMetadataSources"`
	MetadataProviders      []MetadataProviderView `json:"metadataProviders"`
	SubtitleLanguages      []string               `json:"subtitleLanguages"`
	SourcePreferences      []string               `json:"sourcePreferences"`
	FolderNamingParts      []NamingPart           `json:"folderNamingParts"`
	MovieNamingParts       []NamingPart           `json:"movieNamingParts"`
	NamingParts            []NamingPart           `json:"namingParts"`
	EpisodePadding         int                    `json:"episodePadding"`
	EpisodePaddingFields   []string               `json:"episodePaddingFields"`
	RetryDelaysSeconds     []int                  `json:"retryDelaysSeconds"`
	ProxyURL               string                 `json:"proxyUrl"`
	ProxyUsername          string                 `json:"proxyUsername"`
	ProxyPassword          string                 `json:"-"`
	ProxyPasswordSet       bool                   `json:"proxyPasswordSet"`
	GitHubProxyMode        string                 `json:"githubProxyMode"`
	GitHubProxyURL         string                 `json:"githubProxyUrl"`
	GitHubProxyUsername    string                 `json:"githubProxyUsername"`
	GitHubProxyPassword    string                 `json:"-"`
	GitHubProxyPasswordSet bool                   `json:"githubProxyPasswordSet"`
	ProxyNoProxy           string                 `json:"proxyNoProxy"`

	MetadataProviderIDs     []string                     `json:"-"`
	MetadataProviderConfigs map[string]map[string]any    `json:"-"`
	MetadataProviderSecrets map[string]map[string]string `json:"-"`
}

type MetadataSummary struct {
	Source        string  `json:"source"`
	ExternalID    string  `json:"externalId"`
	MediaType     string  `json:"mediaType"`
	Title         string  `json:"title"`
	OriginalTitle string  `json:"originalTitle"`
	Year          *int    `json:"year"`
	Overview      string  `json:"overview"`
	PosterPath    *string `json:"posterPath"`
	BackdropPath  *string `json:"backdropPath"`
	GenreIDs      []int   `json:"genreIds"`
	Popularity    float64 `json:"popularity"`
	VoteAverage   float64 `json:"voteAverage"`
}

type MetadataSeason struct {
	SeasonNumber int     `json:"seasonNumber"`
	Title        string  `json:"title"`
	Overview     string  `json:"overview"`
	AirDate      *string `json:"airDate"`
	EpisodeCount int     `json:"episodeCount"`
	PosterPath   *string `json:"posterPath"`
}

type MetadataEpisode struct {
	SeasonNumber  int     `json:"seasonNumber"`
	EpisodeNumber int     `json:"episodeNumber"`
	Title         string  `json:"title"`
	Overview      string  `json:"overview"`
	AirDate       *string `json:"airDate"`
	Runtime       *int    `json:"runtime"`
	StillPath     *string `json:"stillPath"`
}

type Genre struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

type Certification struct {
	Country     string  `json:"country"`
	Rating      string  `json:"rating"`
	Language    *string `json:"language"`
	ReleaseType *int    `json:"releaseType"`
	Source      string  `json:"source"`
}

type EpisodeAir struct {
	SeasonNumber  int     `json:"seasonNumber"`
	EpisodeNumber int     `json:"episodeNumber"`
	Title         string  `json:"title"`
	AirDate       *string `json:"airDate"`
}

type CreditPerson struct {
	ID         *string `json:"id"`
	Name       string  `json:"name"`
	Role       *string `json:"role"`
	AvatarPath *string `json:"avatarPath"`
}

type Credits struct {
	Directors []CreditPerson `json:"directors"`
	Writers   []CreditPerson `json:"writers"`
	Cast      []CreditPerson `json:"cast"`
}

type MetadataDetail struct {
	MetadataSummary
	Genres           []Genre          `json:"genres"`
	Status           string           `json:"status"`
	ReleaseDate      *string          `json:"releaseDate"`
	Runtime          *int             `json:"runtime"`
	NumberOfSeasons  int              `json:"numberOfSeasons"`
	Seasons          []MetadataSeason `json:"seasons"`
	OriginalLanguage *string          `json:"originalLanguage"`
	Countries        []string         `json:"countries"`
	Certifications   []Certification  `json:"certifications"`
	Restricted       bool             `json:"restricted"`
	NextEpisodeToAir *EpisodeAir      `json:"nextEpisodeToAir"`
	LastEpisodeToAir *EpisodeAir      `json:"lastEpisodeToAir"`
	RatingCount      int              `json:"ratingCount"`
	Credits          *Credits         `json:"credits,omitempty"`
}

type DiscoverGroup struct {
	Key   string            `json:"key"`
	Title string            `json:"title"`
	Items []MetadataSummary `json:"items"`
}

type ExploreQuery struct {
	Filters map[string][]string `json:"filters"`
	Page    int                 `json:"page"`
}

type ExplorePage struct {
	Items        []MetadataSummary `json:"items"`
	Page         int               `json:"page"`
	TotalPages   int               `json:"totalPages"`
	TotalResults int               `json:"totalResults"`
}

type ExploreOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type ExploreFilter struct {
	Key      string          `json:"key"`
	Label    string          `json:"label"`
	Type     string          `json:"type"`
	Options  []ExploreOption `json:"options,omitempty"`
	Required bool            `json:"required,omitempty"`
	AllLabel string          `json:"allLabel,omitempty"`
	Min      *float64        `json:"min,omitempty"`
	Max      *float64        `json:"max,omitempty"`
	Step     float64         `json:"step,omitempty"`
	Prefix   string          `json:"prefix,omitempty"`
}

type ExploreOptions struct {
	Filters  []ExploreFilter     `json:"filters"`
	Defaults map[string][]string `json:"defaults"`
}

type ExploreSource struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type ExploreSourcesResult struct {
	Sources       []ExploreSource `json:"sources"`
	DefaultSource string          `json:"defaultSource"`
}

type CloudAccountView struct {
	OfflineDownload         offline.Capabilities  `json:"offlineDownload"`
	ID                      int64                 `json:"id"`
	CloudClientID           string                `json:"cloudClientId"`
	CloudClientName         string                `json:"cloudClientName"`
	CloudClientMark         string                `json:"cloudClientMark"`
	CloudClientAccent       string                `json:"cloudClientAccent"`
	ClientEnabled           bool                  `json:"clientEnabled"`
	ClientAvailable         bool                  `json:"clientAvailable"`
	CredentialType          string                `json:"credentialType"`
	DisplayName             string                `json:"displayName"`
	MaskedAccountID         string                `json:"maskedAccountId"`
	Status                  string                `json:"status"`
	EffectiveStatus         string                `json:"effectiveStatus"`
	QuotaTotal              *int64                `json:"quotaTotal"`
	QuotaUsed               *int64                `json:"quotaUsed"`
	LastCheckedAt           string                `json:"lastCheckedAt"`
	CreatedAt               string                `json:"createdAt"`
	ActiveSubscriptionCount int                   `json:"activeSubscriptionCount"`
	FileCount               int                   `json:"fileCount"`
	FileCapabilities        CloudFileCapabilities `json:"fileCapabilities"`
}

type CloudFileCapabilities struct {
	Browse       bool   `json:"browse"`
	Move         bool   `json:"move"`
	Copy         bool   `json:"copy"`
	Delete       bool   `json:"delete"`
	Rename       bool   `json:"rename"`
	BrowseReason string `json:"browseReason,omitempty"`
	MoveReason   string `json:"moveReason,omitempty"`
	CopyReason   string `json:"copyReason,omitempty"`
	DeleteReason string `json:"deleteReason,omitempty"`
	RenameReason string `json:"renameReason,omitempty"`
}

type CloudClientView struct {
	OfflineDownload       offline.Capabilities               `json:"offlineDownload"`
	ID                    string                             `json:"id"`
	Name                  string                             `json:"name"`
	Description           string                             `json:"description"`
	Available             bool                               `json:"available"`
	Enabled               bool                               `json:"enabled"`
	AccountCount          int                                `json:"accountCount"`
	ConnectedAccountCount int                                `json:"connectedAccountCount"`
	ExpiredAccountCount   int                                `json:"expiredAccountCount"`
	LoginMethods          []string                           `json:"loginMethods"`
	CredentialTypes       []string                           `json:"credentialTypes"`
	Capabilities          map[string]bool                    `json:"capabilities"`
	Accent                string                             `json:"accent"`
	Mark                  string                             `json:"mark"`
	ShareHosts            []string                           `json:"shareHosts"`
	QRClients             []CloudQRClientView                `json:"qrClients"`
	CredentialHints       map[string]CloudCredentialHintView `json:"credentialHints"`
}

type CloudQRClientView struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type CloudCredentialHintView struct {
	Label       string `json:"label"`
	Placeholder string `json:"placeholder"`
	Help        string `json:"help"`
}

type SubscriptionSeasonSummary struct {
	SeasonNumber         int     `json:"seasonNumber"`
	SubscriptionStatus   *string `json:"subscriptionStatus"`
	CompletionMode       *string `json:"completionMode"`
	TargetAccountID      *int64  `json:"targetAccountId"`
	TargetAccountName    *string `json:"targetAccountName"`
	SubscriberSource     *string `json:"subscriberSource"`
	SubscriberName       *string `json:"subscriberName"`
	TotalEpisodes        int     `json:"totalEpisodes"`
	AiredEpisodes        int     `json:"airedEpisodes"`
	CoveredEpisodes      int     `json:"coveredEpisodes"`
	CoveredAiredEpisodes int     `json:"coveredAiredEpisodes"`
	IgnoredEpisodes      int     `json:"ignoredEpisodes"`
	IgnoredAiredEpisodes int     `json:"ignoredAiredEpisodes"`
}

type AccountDistribution struct {
	AccountID   int64  `json:"accountId"`
	AccountName string `json:"accountName"`
	Episodes    int    `json:"episodes"`
}

type CatalogEntry struct {
	MediaItemID         *int64                      `json:"mediaItemId"`
	MetadataSource      string                      `json:"metadataSource"`
	ExternalID          string                      `json:"externalId"`
	MediaType           string                      `json:"mediaType"`
	Title               string                      `json:"title"`
	Year                *int                        `json:"year"`
	PosterPath          *string                     `json:"posterPath"`
	BackdropPath        *string                     `json:"backdropPath"`
	Overview            string                      `json:"overview"`
	DirectoryPath       string                      `json:"directoryPath"`
	DirectoryName       string                      `json:"directoryName"`
	Status              string                      `json:"status"`
	MetadataStatus      string                      `json:"metadataStatus"`
	ReleaseDate         *string                     `json:"releaseDate"`
	Seasons             []SubscriptionSeasonSummary `json:"seasons"`
	AccountDistribution []AccountDistribution       `json:"accountDistribution"`
	SubscriptionStatus  *string                     `json:"subscriptionStatus"`
	InLibrary           bool                        `json:"inLibrary"`
}

type EpisodeState struct {
	MetadataSource string  `json:"metadataSource"`
	ExternalID     string  `json:"externalId"`
	SeasonNumber   int     `json:"seasonNumber"`
	EpisodeNumber  int     `json:"episodeNumber"`
	Title          string  `json:"title"`
	AirDate        *string `json:"airDate"`
	Runtime        *int    `json:"runtime"`
	State          string  `json:"state"`
	AccountName    *string `json:"accountName"`
}

func NowUTC() time.Time { return time.Now().UTC() }
