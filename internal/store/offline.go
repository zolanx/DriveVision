package store

import "time"

type OfflineBatch struct {
	ID             int64      `gorm:"column:id;primaryKey;autoIncrement"`
	AccountID      int64      `gorm:"column:account_id"`
	SubscriptionID int64      `gorm:"column:subscription_id"`
	InspectionID   int64      `gorm:"column:inspection_id"`
	RequestID      string     `gorm:"column:request_id"`
	Mode           string     `gorm:"column:mode"`
	Duplicate      string     `gorm:"column:duplicate"`
	TargetPath     string     `gorm:"column:target_path"`
	Status         string     `gorm:"column:status"`
	Summary        string     `gorm:"column:summary"`
	FinishedAt     *time.Time `gorm:"column:finished_at"`
	CreatedAt      time.Time  `gorm:"column:created_at"`
	UpdatedAt      time.Time  `gorm:"column:updated_at"`
}

func (OfflineBatch) TableName() string { return "offline_batch" }

type OfflineItem struct {
	ID               int64      `gorm:"column:id;primaryKey;autoIncrement"`
	BatchID          int64      `gorm:"column:batch_id"`
	AccountID        int64      `gorm:"column:account_id"`
	SubscriptionID   int64      `gorm:"column:subscription_id"`
	InspectionID     int64      `gorm:"column:inspection_id"`
	Size             int64      `gorm:"column:size"`
	Mode             string     `gorm:"column:mode"`
	Duplicate        string     `gorm:"column:duplicate"`
	Protocol         string     `gorm:"column:protocol"`
	ResourceKey      string     `gorm:"column:resource_key" json:"-"`
	URLEncrypted     string     `gorm:"column:url_encrypted" json:"-"`
	Name             string     `gorm:"column:name"`
	Sources          string     `gorm:"column:sources"`
	MetadataSource   string     `gorm:"column:metadata_source"`
	MediaType        string     `gorm:"column:media_type"`
	ExternalID       string     `gorm:"column:external_id"`
	Episodes         string     `gorm:"column:episodes"`
	TargetPath       string     `gorm:"column:target_path"`
	StagingPath      string     `gorm:"column:staging_path"`
	RemoteID         string     `gorm:"column:remote_id" json:"-"`
	Status           string     `gorm:"column:status"`
	RemoteStatus     string     `gorm:"column:remote_status"`
	ErrorCode        string     `gorm:"column:error_code"`
	ErrorMessage     string     `gorm:"column:error_message"`
	StopReason       string     `gorm:"column:stop_reason"`
	LeaseToken       string     `gorm:"column:lease_token" json:"-"`
	SeasonNumber     int        `gorm:"column:season_number"`
	EpisodeNumber    int        `gorm:"column:episode_number"`
	Attempts         int        `gorm:"column:attempts"`
	Progress         *float64   `gorm:"column:progress"`
	Speed            *int64     `gorm:"column:speed"`
	RemainingSeconds *int64     `gorm:"column:remaining_seconds"`
	NextAttemptAt    *time.Time `gorm:"column:next_attempt_at"`
	DeadlineAt       *time.Time `gorm:"column:deadline_at"`
	LeaseUntil       *time.Time `gorm:"column:lease_until"`
	FinishedAt       *time.Time `gorm:"column:finished_at"`
	RemoteCreated    bool       `gorm:"column:remote_created"`
	RecordRemoved    bool       `gorm:"column:record_removed"`
	CreatedAt        time.Time  `gorm:"column:created_at"`
	UpdatedAt        time.Time  `gorm:"column:updated_at"`
}

func (OfflineItem) TableName() string { return "offline_item" }

type OfflineFile struct {
	ID             int64     `gorm:"column:id;primaryKey;autoIncrement"`
	ItemID         int64     `gorm:"column:item_id"`
	CloudFileID    int64     `gorm:"column:cloud_file_id"`
	Size           int64     `gorm:"column:size"`
	FileID         string    `gorm:"column:file_id"`
	Name           string    `gorm:"column:name"`
	SourcePath     string    `gorm:"column:source_path"`
	TargetPath     string    `gorm:"column:target_path"`
	TargetFileID   string    `gorm:"column:target_file_id"`
	State          string    `gorm:"column:state"`
	MetadataSource string    `gorm:"column:metadata_source"`
	MediaType      string    `gorm:"column:media_type"`
	ExternalID     string    `gorm:"column:external_id"`
	Title          string    `gorm:"column:title"`
	ErrorMessage   string    `gorm:"column:error_message"`
	ReplacementIDs string    `gorm:"column:replacement_ids"`
	Candidates     string    `gorm:"column:candidates"`
	SeasonNumber   int       `gorm:"column:season_number"`
	EpisodeNumber  int       `gorm:"column:episode_number"`
	IsSubtitle     bool      `gorm:"column:is_subtitle"`
	Registered     bool      `gorm:"column:registered"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (OfflineFile) TableName() string { return "offline_file" }

type OfflineTarget struct {
	ID             int64     `gorm:"column:id;primaryKey;autoIncrement"`
	ItemID         int64     `gorm:"column:item_id"`
	MetadataSource string    `gorm:"column:metadata_source"`
	MediaType      string    `gorm:"column:media_type"`
	ExternalID     string    `gorm:"column:external_id"`
	SeasonNumber   int       `gorm:"column:season_number"`
	EpisodeNumber  int       `gorm:"column:episode_number"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (OfflineTarget) TableName() string { return "offline_target" }

type OfflineLog struct {
	ID        int64     `gorm:"column:id;primaryKey;autoIncrement"`
	BatchID   int64     `gorm:"column:batch_id"`
	ItemID    int64     `gorm:"column:item_id"`
	Status    string    `gorm:"column:status"`
	Message   string    `gorm:"column:message"`
	CreatedAt time.Time `gorm:"column:created_at"`
	UpdatedAt time.Time `gorm:"column:updated_at"`
}

func (OfflineLog) TableName() string { return "offline_log" }
