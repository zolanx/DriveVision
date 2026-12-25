package store

import "time"

type AppSetting struct {
	Key       string    `gorm:"column:key;primaryKey"`
	ValueJSON string    `gorm:"column:value_json"`
	CreatedAt time.Time `gorm:"column:created_at"`
	UpdatedAt time.Time `gorm:"column:updated_at"`
}

func (AppSetting) TableName() string { return "app_setting" }

type User struct {
	ID             int64     `gorm:"column:id;primaryKey;autoIncrement"`
	Username       string    `gorm:"column:username"`
	Nickname       string    `gorm:"column:nickname"`
	Email          string    `gorm:"column:email"`
	AvatarFile     string    `gorm:"column:avatar_file"`
	PasswordHash   string    `gorm:"column:password_hash"`
	Role           string    `gorm:"column:role"`
	Status         string    `gorm:"column:status"`
	SessionVersion int64     `gorm:"column:session_version;default:1"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (User) TableName() string { return "users" }

type CloudAccount struct {
	ID                  int64      `gorm:"column:id;primaryKey;autoIncrement"`
	CloudClientID       string     `gorm:"column:cloud_client_id"`
	ExternalAccountID   *string    `gorm:"column:external_account_id"`
	DisplayName         string     `gorm:"column:display_name"`
	CredentialType      string     `gorm:"column:credential_type"`
	CredentialEncrypted string     `gorm:"column:credential_encrypted"`
	Status              string     `gorm:"column:status"`
	QuotaTotal          *int64     `gorm:"column:quota_total"`
	QuotaUsed           *int64     `gorm:"column:quota_used"`
	LastCheckedAt       *time.Time `gorm:"column:last_checked_at"`
	CreatedAt           time.Time  `gorm:"column:created_at"`
	UpdatedAt           time.Time  `gorm:"column:updated_at"`
}

func (CloudAccount) TableName() string { return "cloud_account" }

type MediaItem struct {
	ID                  int64     `gorm:"column:id;primaryKey;autoIncrement"`
	MetadataSource      string    `gorm:"column:metadata_source"`
	ExternalID          string    `gorm:"column:external_id"`
	MediaType           string    `gorm:"column:media_type"`
	Title               string    `gorm:"column:title"`
	OriginalTitle       *string   `gorm:"column:original_title"`
	Year                *int      `gorm:"column:year"`
	PosterPath          *string   `gorm:"column:poster_path"`
	BackdropPath        *string   `gorm:"column:backdrop_path"`
	Overview            string    `gorm:"column:overview"`
	Genres              string    `gorm:"column:genres"`
	Status              string    `gorm:"column:status"`
	MetadataStatus      string    `gorm:"column:metadata_status"`
	ReleaseDate         *string   `gorm:"column:release_date"`
	Runtime             *int      `gorm:"column:runtime"`
	VoteAverage         float64   `gorm:"column:vote_average"`
	CustomDirectoryPath *string   `gorm:"column:custom_directory_path"`
	OriginalLanguage    *string   `gorm:"column:original_language"`
	CountryCodes        string    `gorm:"column:country_codes"`
	Certifications      string    `gorm:"column:certifications"`
	IsRestricted        bool      `gorm:"column:is_restricted"`
	CreatedAt           time.Time `gorm:"column:created_at"`
	UpdatedAt           time.Time `gorm:"column:updated_at"`
}

func (MediaItem) TableName() string { return "media_item" }

type Subscription struct {
	ID                   int64     `gorm:"column:id;primaryKey;autoIncrement"`
	MetadataSource       string    `gorm:"column:metadata_source"`
	ExternalID           string    `gorm:"column:external_id"`
	MediaType            string    `gorm:"column:media_type"`
	SeasonNumber         int       `gorm:"column:season_number"`
	Title                string    `gorm:"column:title"`
	Year                 *int      `gorm:"column:year"`
	TargetCloudAccountID *int64    `gorm:"column:target_cloud_account_id"`
	Status               string    `gorm:"column:status"`
	CompletionMode       string    `gorm:"column:completion_mode"`
	SubscriberSource     string    `gorm:"column:subscriber_source"`
	SubscriberName       *string   `gorm:"column:subscriber_name"`
	MediaItemID          *int64    `gorm:"column:media_item_id"`
	CreatedAt            time.Time `gorm:"column:created_at"`
	UpdatedAt            time.Time `gorm:"column:updated_at"`
}

func (Subscription) TableName() string { return "subscription" }

type Episode struct {
	ID             int64     `gorm:"column:id;primaryKey;autoIncrement"`
	MetadataSource string    `gorm:"column:metadata_source"`
	ExternalID     string    `gorm:"column:external_id"`
	MediaItemID    *int64    `gorm:"column:media_item_id"`
	SeasonNumber   int       `gorm:"column:season_number"`
	EpisodeNumber  int       `gorm:"column:episode_number"`
	Title          string    `gorm:"column:title"`
	Overview       string    `gorm:"column:overview"`
	AirDate        *string   `gorm:"column:air_date"`
	Runtime        *int      `gorm:"column:runtime"`
	StillPath      *string   `gorm:"column:still_path"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (Episode) TableName() string { return "episode" }

type CloudFile struct {
	ID              int64      `gorm:"column:id;primaryKey;autoIncrement"`
	CloudAccountID  int64      `gorm:"column:cloud_account_id"`
	RemoteFileID    string     `gorm:"column:remote_file_id"`
	RemotePath      string     `gorm:"column:remote_path"`
	MediaItemID     int64      `gorm:"column:media_item_id"`
	SeasonNumber    int        `gorm:"column:season_number"`
	EpisodeNumber   int        `gorm:"column:episode_number"`
	Size            *int64     `gorm:"column:size"`
	State           string     `gorm:"column:state"`
	StrmState       string     `gorm:"column:strm_state"`
	StrmPath        *string    `gorm:"column:strm_path"`
	StrmGeneratedAt *time.Time `gorm:"column:strm_generated_at"`
	StrmError       *string    `gorm:"column:strm_error"`
	CreatedAt       time.Time  `gorm:"column:created_at"`
	UpdatedAt       time.Time  `gorm:"column:updated_at"`
}

func (CloudFile) TableName() string { return "cloud_file" }

type CoverageRecord struct {
	ID             int64     `gorm:"column:id;primaryKey;autoIncrement"`
	MetadataSource string    `gorm:"column:metadata_source"`
	MediaType      string    `gorm:"column:media_type"`
	ExternalID     string    `gorm:"column:external_id"`
	MediaItemID    *int64    `gorm:"column:media_item_id"`
	SeasonNumber   int       `gorm:"column:season_number"`
	EpisodeNumber  int       `gorm:"column:episode_number"`
	CloudAccountID int64     `gorm:"column:cloud_account_id"`
	CloudFileID    int64     `gorm:"column:cloud_file_id"`
	State          string    `gorm:"column:state"`
	VerifiedAt     time.Time `gorm:"column:verified_at"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (CoverageRecord) TableName() string { return "coverage_record" }

type MetadataCache struct {
	CacheKey       string    `gorm:"column:cache_key;primaryKey"`
	MetadataSource string    `gorm:"column:metadata_source"`
	MediaType      string    `gorm:"column:media_type"`
	ExternalID     string    `gorm:"column:external_id"`
	SeasonNumber   *int      `gorm:"column:season_number"`
	Payload        string    `gorm:"column:payload"`
	FetchedAt      time.Time `gorm:"column:fetched_at"`
	ExpiresAt      time.Time `gorm:"column:expires_at"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (MetadataCache) TableName() string { return "metadata_cache" }

type InspectionRun struct {
	ID           int64      `gorm:"column:id;primaryKey;autoIncrement"`
	Trigger      string     `gorm:"column:trigger_kind"`
	Scope        string     `gorm:"column:scope"`
	Status       string     `gorm:"column:status"`
	StartedAt    *time.Time `gorm:"column:started_at"`
	FinishedAt   *time.Time `gorm:"column:finished_at"`
	ErrorCode    *string    `gorm:"column:error_code"`
	ErrorMessage *string    `gorm:"column:error_message"`
	CreatedAt    time.Time  `gorm:"column:created_at"`
	UpdatedAt    time.Time  `gorm:"column:updated_at"`
}

func (InspectionRun) TableName() string { return "inspection_run" }

type InspectionTask struct {
	ID             int64      `gorm:"column:id;primaryKey;autoIncrement"`
	RunID          int64      `gorm:"column:run_id"`
	SubscriptionID int64      `gorm:"column:subscription_id"`
	Status         string     `gorm:"column:status"`
	Attempts       int        `gorm:"column:attempts"`
	NextAttemptAt  *time.Time `gorm:"column:next_attempt_at"`
	ErrorCode      *string    `gorm:"column:error_code"`
	ErrorMessage   *string    `gorm:"column:error_message"`
	CreatedAt      time.Time  `gorm:"column:created_at"`
	UpdatedAt      time.Time  `gorm:"column:updated_at"`
}

func (InspectionTask) TableName() string { return "inspection_task" }

type Candidate struct {
	ID                  int64     `gorm:"column:id;primaryKey;autoIncrement"`
	InspectionTaskID    int64     `gorm:"column:inspection_task_id"`
	CloudClientID       string    `gorm:"column:cloud_client_id"`
	ShareURLEncrypted   string    `gorm:"column:share_url_encrypted"`
	ShareURLHash        string    `gorm:"column:share_url_hash"`
	AccessCodeEncrypted *string   `gorm:"column:access_code_encrypted"`
	Title               string    `gorm:"column:title"`
	Size                *int64    `gorm:"column:size"`
	EpisodeRange        *string   `gorm:"column:episode_range"`
	Status              string    `gorm:"column:status"`
	RawJSON             *string   `gorm:"column:raw_json"`
	CreatedAt           time.Time `gorm:"column:created_at"`
	UpdatedAt           time.Time `gorm:"column:updated_at"`
}

func (Candidate) TableName() string { return "candidate" }

type TransferTask struct {
	ID                 int64     `gorm:"column:id;primaryKey;autoIncrement"`
	InspectionTaskID   int64     `gorm:"column:inspection_task_id"`
	CandidateID        int64     `gorm:"column:candidate_id"`
	CloudAccountID     int64     `gorm:"column:cloud_account_id"`
	StagingPath        string    `gorm:"column:staging_path"`
	TargetPath         string    `gorm:"column:target_path"`
	Status             string    `gorm:"column:status"`
	Attempts           int       `gorm:"column:attempts"`
	ErrorCode          *string   `gorm:"column:error_code"`
	ErrorMessage       *string   `gorm:"column:error_message"`
	RemoteTaskID       *string   `gorm:"column:remote_task_id"`
	TransferredFileIDs string    `gorm:"column:transferred_file_ids"`
	CreatedAt          time.Time `gorm:"column:created_at"`
	UpdatedAt          time.Time `gorm:"column:updated_at"`
}

func (TransferTask) TableName() string { return "transfer_task" }

type DeadLink struct {
	ID            int64     `gorm:"column:id;primaryKey;autoIncrement"`
	CloudClientID string    `gorm:"column:cloud_client_id"`
	URLHash       string    `gorm:"column:url_hash"`
	FirstSeen     time.Time `gorm:"column:first_seen"`
	LastSeen      time.Time `gorm:"column:last_seen"`
	FailCount     int       `gorm:"column:fail_count"`
	Status        string    `gorm:"column:status"`
	CreatedAt     time.Time `gorm:"column:created_at"`
	UpdatedAt     time.Time `gorm:"column:updated_at"`
}

func (DeadLink) TableName() string { return "dead_link" }

type OrganizeTask struct {
	ID               int64      `gorm:"column:id;primaryKey;autoIncrement"`
	MediaItemID      int64      `gorm:"column:media_item_id"`
	MetadataSource   string     `gorm:"column:metadata_source"`
	ExternalID       string     `gorm:"column:external_id"`
	MediaType        string     `gorm:"column:media_type"`
	Title            string     `gorm:"column:title"`
	Status           string     `gorm:"column:status"`
	AccountsScanned  int        `gorm:"column:accounts_scanned"`
	FoldersScanned   int        `gorm:"column:folders_scanned"`
	MissingFolders   int        `gorm:"column:missing_folders"`
	RenamedVideos    int        `gorm:"column:renamed_videos"`
	RenamedSubtitles int        `gorm:"column:renamed_subtitles"`
	FailedCount      int        `gorm:"column:failed_count"`
	ErrorCode        *string    `gorm:"column:error_code"`
	ErrorMessage     *string    `gorm:"column:error_message"`
	StartedAt        *time.Time `gorm:"column:started_at"`
	FinishedAt       *time.Time `gorm:"column:finished_at"`
	CreatedAt        time.Time  `gorm:"column:created_at"`
	UpdatedAt        time.Time  `gorm:"column:updated_at"`
}

func (OrganizeTask) TableName() string { return "organize_task" }

type ReconcileTask struct {
	ID              int64      `gorm:"column:id;primaryKey;autoIncrement"`
	MediaItemID     int64      `gorm:"column:media_item_id"`
	MetadataSource  string     `gorm:"column:metadata_source"`
	ExternalID      string     `gorm:"column:external_id"`
	MediaType       string     `gorm:"column:media_type"`
	Title           string     `gorm:"column:title"`
	Status          string     `gorm:"column:status"`
	AccountsScanned int        `gorm:"column:accounts_scanned"`
	FoldersScanned  int        `gorm:"column:folders_scanned"`
	MissingFolders  int        `gorm:"column:missing_folders"`
	PresentFiles    int        `gorm:"column:present_files"`
	RemovedFiles    int        `gorm:"column:removed_files"`
	CoverageUpdated int        `gorm:"column:coverage_updated"`
	CoverageRemoved int        `gorm:"column:coverage_removed"`
	FailedCount     int        `gorm:"column:failed_count"`
	ErrorCode       *string    `gorm:"column:error_code"`
	ErrorMessage    *string    `gorm:"column:error_message"`
	StartedAt       *time.Time `gorm:"column:started_at"`
	FinishedAt      *time.Time `gorm:"column:finished_at"`
	CreatedAt       time.Time  `gorm:"column:created_at"`
	UpdatedAt       time.Time  `gorm:"column:updated_at"`
}

func (ReconcileTask) TableName() string { return "reconcile_task" }

type MediaTask struct {
	ID             int64      `gorm:"column:id;primaryKey;autoIncrement"`
	ParentID       *int64     `gorm:"column:parent_id"`
	MediaItemID    int64      `gorm:"column:media_item_id"`
	MetadataSource string     `gorm:"column:metadata_source"`
	ExternalID     string     `gorm:"column:external_id"`
	MediaType      string     `gorm:"column:media_type"`
	Title          string     `gorm:"column:title"`
	Kind           string     `gorm:"column:kind"`
	Status         string     `gorm:"column:status"`
	SelectedSteps  string     `gorm:"column:selected_steps"`
	Stats          string     `gorm:"column:stats"`
	Summary        string     `gorm:"column:summary"`
	ErrorCode      *string    `gorm:"column:error_code"`
	ErrorMessage   *string    `gorm:"column:error_message"`
	StartedAt      *time.Time `gorm:"column:started_at"`
	FinishedAt     *time.Time `gorm:"column:finished_at"`
	CreatedAt      time.Time  `gorm:"column:created_at"`
	UpdatedAt      time.Time  `gorm:"column:updated_at"`
}

func (MediaTask) TableName() string { return "media_task" }

type MediaExternalLink struct {
	ID                      int64     `gorm:"column:id;primaryKey;autoIncrement"`
	MetadataSource          string    `gorm:"column:metadata_source"`
	MediaType               string    `gorm:"column:media_type"`
	ExternalID              string    `gorm:"column:external_id"`
	CanonicalMetadataSource *string   `gorm:"column:canonical_metadata_source"`
	CanonicalExternalID     *string   `gorm:"column:canonical_external_id"`
	CanonicalMediaItemID    *int64    `gorm:"column:canonical_media_item_id"`
	LinkStatus              string    `gorm:"column:link_status"`
	MatchMethod             *string   `gorm:"column:match_method"`
	CreatedAt               time.Time `gorm:"column:created_at"`
	UpdatedAt               time.Time `gorm:"column:updated_at"`
}

func (MediaExternalLink) TableName() string { return "media_external_link" }

type MediaSeasonLink struct {
	ID                    int64     `gorm:"column:id;primaryKey;autoIncrement"`
	MediaExternalLinkID   int64     `gorm:"column:media_external_link_id"`
	SourceSeasonNumber    int       `gorm:"column:source_season_number"`
	CanonicalSeasonNumber int       `gorm:"column:canonical_season_number"`
	CreatedAt             time.Time `gorm:"column:created_at"`
	UpdatedAt             time.Time `gorm:"column:updated_at"`
}

func (MediaSeasonLink) TableName() string { return "media_season_link" }

type SubscriptionSource struct {
	ID                 int64     `gorm:"column:id;primaryKey;autoIncrement"`
	SubscriptionID     int64     `gorm:"column:subscription_id"`
	MetadataSource     string    `gorm:"column:metadata_source"`
	MediaType          string    `gorm:"column:media_type"`
	ExternalID         string    `gorm:"column:external_id"`
	SourceSeasonNumber int       `gorm:"column:source_season_number"`
	SubscriberSource   string    `gorm:"column:subscriber_source"`
	SubscriberName     *string   `gorm:"column:subscriber_name"`
	CreatedAt          time.Time `gorm:"column:created_at"`
	UpdatedAt          time.Time `gorm:"column:updated_at"`
}

func (SubscriptionSource) TableName() string { return "subscription_source" }

type LinkConflict struct {
	ID                  int64      `gorm:"column:id;primaryKey;autoIncrement"`
	MediaExternalLinkID *int64     `gorm:"column:media_external_link_id"`
	Kind                string     `gorm:"column:kind"`
	Status              string     `gorm:"column:status"`
	Detail              string     `gorm:"column:detail"`
	Resolution          *string    `gorm:"column:resolution"`
	ResolvedAt          *time.Time `gorm:"column:resolved_at"`
	CreatedAt           time.Time  `gorm:"column:created_at"`
	UpdatedAt           time.Time  `gorm:"column:updated_at"`
}

func (LinkConflict) TableName() string { return "link_conflict" }

type AuditLog struct {
	ID         int64     `gorm:"column:id;primaryKey;autoIncrement"`
	EntityType string    `gorm:"column:entity_type"`
	EntityID   string    `gorm:"column:entity_id"`
	Action     string    `gorm:"column:action"`
	Actor      string    `gorm:"column:actor"`
	Detail     string    `gorm:"column:detail"`
	CreatedAt  time.Time `gorm:"column:created_at"`
}

func (AuditLog) TableName() string { return "audit_log" }

type Notification struct {
	ID        int64      `gorm:"column:id;primaryKey;autoIncrement"`
	EventCode string     `gorm:"column:event_code"`
	Severity  string     `gorm:"column:severity"`
	Title     string     `gorm:"column:title"`
	Body      string     `gorm:"column:body"`
	LinkPath  *string    `gorm:"column:link_path"`
	Metadata  string     `gorm:"column:metadata"`
	DedupeKey *string    `gorm:"column:dedupe_key"`
	ReadAt    *time.Time `gorm:"column:read_at"`
	CreatedAt time.Time  `gorm:"column:created_at"`
	UpdatedAt time.Time  `gorm:"column:updated_at"`
}

func (Notification) TableName() string { return "notification" }

type NotificationChannel struct {
	ID              int64     `gorm:"column:id;primaryKey;autoIncrement"`
	Kind            string    `gorm:"column:kind"`
	Name            string    `gorm:"column:name"`
	Enabled         bool      `gorm:"column:enabled"`
	ConfigEncrypted string    `gorm:"column:config_encrypted"`
	EventCodes      string    `gorm:"column:event_codes"`
	CapabilityID    *string   `gorm:"column:capability_id"`
	CreatedAt       time.Time `gorm:"column:created_at"`
	UpdatedAt       time.Time `gorm:"column:updated_at"`
}

func (NotificationChannel) TableName() string { return "notification_channel" }

type NotificationDelivery struct {
	ID             int64      `gorm:"column:id;primaryKey;autoIncrement"`
	NotificationID int64      `gorm:"column:notification_id"`
	ChannelID      int64      `gorm:"column:channel_id"`
	Status         string     `gorm:"column:status"`
	Attempts       int        `gorm:"column:attempts"`
	NextAttemptAt  *time.Time `gorm:"column:next_attempt_at"`
	ErrorCode      *string    `gorm:"column:error_code"`
	ErrorMessage   *string    `gorm:"column:error_message"`
	SentAt         *time.Time `gorm:"column:sent_at"`
	CreatedAt      time.Time  `gorm:"column:created_at"`
	UpdatedAt      time.Time  `gorm:"column:updated_at"`
}

func (NotificationDelivery) TableName() string { return "notification_delivery" }

type PluginInstallation struct {
	PluginID       string     `gorm:"column:plugin_id;primaryKey"`
	Enabled        bool       `gorm:"column:enabled"`
	Config         string     `gorm:"column:config"`
	Status         string     `gorm:"column:status"`
	InstalledAt    time.Time  `gorm:"column:installed_at"`
	UninstalledAt  *time.Time `gorm:"column:uninstalled_at"`
	Version        string     `gorm:"column:version"`
	Manifest       string     `gorm:"column:manifest"`
	Source         string     `gorm:"column:source"`
	SourceMetadata string     `gorm:"column:source_metadata"`
	PackageHash    *string    `gorm:"column:package_hash"`
	PackagePath    *string    `gorm:"column:package_path"`
	DataPurgedAt   *time.Time `gorm:"column:data_purged_at"`
	LastRunAt      *time.Time `gorm:"column:last_run_at"`
	LastRunStatus  *string    `gorm:"column:last_run_status"`
	LastRunMessage *string    `gorm:"column:last_run_message"`
	LastRunSummary string     `gorm:"column:last_run_summary"`
	RunningSince   *time.Time `gorm:"column:running_since"`
	CreatedAt      time.Time  `gorm:"column:created_at"`
	UpdatedAt      time.Time  `gorm:"column:updated_at"`
}

func (PluginInstallation) TableName() string { return "plugin_installation" }

type PluginKV struct {
	PluginID   string    `gorm:"column:plugin_id;primaryKey"`
	Collection string    `gorm:"column:collection;primaryKey"`
	Key        string    `gorm:"column:key;primaryKey"`
	Value      string    `gorm:"column:value"`
	ValueBytes int       `gorm:"column:value_bytes"`
	CreatedAt  time.Time `gorm:"column:created_at"`
	UpdatedAt  time.Time `gorm:"column:updated_at"`
}

func (PluginKV) TableName() string { return "plugin_kv" }

type PluginSecret struct {
	PluginID       string    `gorm:"column:plugin_id;primaryKey"`
	Key            string    `gorm:"column:key;primaryKey"`
	ValueEncrypted string    `gorm:"column:value_encrypted"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (PluginSecret) TableName() string { return "plugin_secret" }

type PluginAudit struct {
	ID        int64     `gorm:"column:id;primaryKey;autoIncrement"`
	PluginID  string    `gorm:"column:plugin_id"`
	Action    string    `gorm:"column:action"`
	Actor     string    `gorm:"column:actor"`
	Detail    string    `gorm:"column:detail"`
	CreatedAt time.Time `gorm:"column:created_at"`
}

func (PluginAudit) TableName() string { return "plugin_audit" }

type PluginCapability struct {
	CapabilityID  string    `gorm:"column:capability_id;primaryKey"`
	PluginID      string    `gorm:"column:plugin_id"`
	Type          string    `gorm:"column:type"`
	Label         string    `gorm:"column:label"`
	Description   string    `gorm:"column:description"`
	Descriptor    string    `gorm:"column:descriptor"`
	Status        string    `gorm:"column:status"`
	PluginVersion string    `gorm:"column:plugin_version"`
	CreatedAt     time.Time `gorm:"column:created_at"`
	UpdatedAt     time.Time `gorm:"column:updated_at"`
}

func (PluginCapability) TableName() string { return "plugin_capability" }

type PluginRepository struct {
	ID         int64      `gorm:"column:id;primaryKey;autoIncrement"`
	Owner      string     `gorm:"column:owner"`
	Repo       string     `gorm:"column:repo"`
	URL        string     `gorm:"column:url"`
	IndexJSON  *string    `gorm:"column:index_json"`
	FetchedAt  *time.Time `gorm:"column:fetched_at"`
	FetchError *string    `gorm:"column:fetch_error"`
	FailedAt   *time.Time `gorm:"column:failed_at"`
	CreatedAt  time.Time  `gorm:"column:created_at"`
	UpdatedAt  time.Time  `gorm:"column:updated_at"`
}

func (PluginRepository) TableName() string { return "plugin_repository" }

type LibraryImport struct {
	ID               int64      `gorm:"column:id;primaryKey;autoIncrement"`
	CloudAccountID   int64      `gorm:"column:cloud_account_id"`
	CloudClientID    string     `gorm:"column:cloud_client_id"`
	FolderID         string     `gorm:"column:folder_id"`
	FolderPath       string     `gorm:"column:folder_path"`
	FolderName       string     `gorm:"column:folder_name"`
	MigrateFiles     bool       `gorm:"column:migrate_files"`
	RenameFiles      bool       `gorm:"column:rename_files"`
	AddSubscriptions bool       `gorm:"column:add_subscriptions"`
	Status           string     `gorm:"column:status"`
	Stats            string     `gorm:"column:stats"`
	Summary          string     `gorm:"column:summary"`
	ErrorCode        *string    `gorm:"column:error_code"`
	ErrorMessage     *string    `gorm:"column:error_message"`
	StartedAt        *time.Time `gorm:"column:started_at"`
	FinishedAt       *time.Time `gorm:"column:finished_at"`
	CreatedAt        time.Time  `gorm:"column:created_at"`
	UpdatedAt        time.Time  `gorm:"column:updated_at"`
}

func (LibraryImport) TableName() string { return "library_import" }

type LibraryImportItem struct {
	ID             int64     `gorm:"column:id;primaryKey;autoIncrement"`
	ImportID       int64     `gorm:"column:import_id"`
	CloudAccountID int64     `gorm:"column:cloud_account_id"`
	FileID         string    `gorm:"column:file_id"`
	ParentID       string    `gorm:"column:parent_id"`
	FileName       string    `gorm:"column:file_name"`
	WorkKey        string    `gorm:"column:work_key"`
	SourcePath     string    `gorm:"column:source_path"`
	CurrentPath    string    `gorm:"column:current_path"`
	TargetPath     string    `gorm:"column:target_path"`
	Size           int64     `gorm:"column:size"`
	IsSubtitle     bool      `gorm:"column:is_subtitle"`
	VideoItemID    *int64    `gorm:"column:video_item_id"`
	MediaType      string    `gorm:"column:media_type"`
	SeasonNumber   int       `gorm:"column:season_number"`
	EpisodeNumber  int       `gorm:"column:episode_number"`
	MatchMode      string    `gorm:"column:match_mode"`
	MatchStatus    string    `gorm:"column:match_status"`
	MetadataSource string    `gorm:"column:metadata_source"`
	ExternalID     string    `gorm:"column:external_id"`
	Title          string    `gorm:"column:title"`
	OriginalTitle  string    `gorm:"column:original_title"`
	Year           *int      `gorm:"column:year"`
	Candidates     string    `gorm:"column:candidates"`
	MatchReason    string    `gorm:"column:match_reason"`
	State          string    `gorm:"column:state"`
	TargetFileID   string    `gorm:"column:target_file_id"`
	CopyStarted    bool      `gorm:"column:copy_started"`
	Migrated       bool      `gorm:"column:migrated"`
	Renamed        bool      `gorm:"column:renamed"`
	SourceDeleted  bool      `gorm:"column:source_deleted"`
	Registered     bool      `gorm:"column:registered"`
	Subscribed     bool      `gorm:"column:subscribed"`
	ErrorMessage   *string   `gorm:"column:error_message"`
	CreatedAt      time.Time `gorm:"column:created_at"`
	UpdatedAt      time.Time `gorm:"column:updated_at"`
}

func (LibraryImportItem) TableName() string { return "library_import_item" }
