CREATE TABLE IF NOT EXISTS app_setting (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_account (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cloud_client_id TEXT NOT NULL,
  external_account_id TEXT,
  display_name TEXT NOT NULL,
  credential_type TEXT NOT NULL DEFAULT 'cookie',
  credential_encrypted TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected',
  quota_total INTEGER,
  quota_used INTEGER,
  last_checked_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_account_external_idx ON cloud_account (cloud_client_id, external_account_id);

CREATE TABLE IF NOT EXISTS media_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metadata_source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  title TEXT NOT NULL,
  original_title TEXT,
  year INTEGER,
  poster_path TEXT,
  backdrop_path TEXT,
  overview TEXT NOT NULL DEFAULT '',
  genres TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'subscribed',
  metadata_status TEXT NOT NULL DEFAULT '',
  release_date TEXT,
  runtime INTEGER,
  vote_average REAL NOT NULL DEFAULT 0,
  custom_directory_path TEXT,
  original_language TEXT,
  country_codes TEXT NOT NULL DEFAULT '[]',
  certifications TEXT NOT NULL DEFAULT '[]',
  is_restricted INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS media_item_source_identity_idx ON media_item (metadata_source, media_type, external_id);

CREATE TABLE IF NOT EXISTS subscription (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metadata_source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  season_number INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  year INTEGER,
  target_cloud_account_id INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  completion_mode TEXT NOT NULL DEFAULT 'automatic',
  subscriber_source TEXT NOT NULL DEFAULT 'system',
  subscriber_name TEXT,
  media_item_id INTEGER,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_current_source_unique ON subscription (metadata_source, media_type, external_id, season_number, status) WHERE status IN ('active','completed');
CREATE INDEX IF NOT EXISTS subscription_status_idx ON subscription (status);

CREATE TABLE IF NOT EXISTS episode (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metadata_source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_item_id INTEGER,
  season_number INTEGER NOT NULL,
  episode_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  overview TEXT NOT NULL DEFAULT '',
  air_date TEXT,
  runtime INTEGER,
  still_path TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS episode_source_identity_idx ON episode (metadata_source, external_id, season_number, episode_number);

CREATE TABLE IF NOT EXISTS cloud_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cloud_account_id INTEGER NOT NULL,
  remote_file_id TEXT NOT NULL,
  remote_path TEXT NOT NULL,
  media_item_id INTEGER NOT NULL,
  season_number INTEGER NOT NULL DEFAULT 0,
  episode_number INTEGER NOT NULL DEFAULT 0,
  size INTEGER,
  state TEXT NOT NULL DEFAULT 'present',
  strm_state TEXT NOT NULL DEFAULT 'pending',
  strm_path TEXT,
  strm_generated_at DATETIME,
  strm_error TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_file_account_remote_idx ON cloud_file (cloud_account_id, remote_file_id);
CREATE INDEX IF NOT EXISTS cloud_file_media_idx ON cloud_file (media_item_id);

CREATE TABLE IF NOT EXISTS coverage_record (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metadata_source TEXT NOT NULL,
  media_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_item_id INTEGER,
  season_number INTEGER NOT NULL DEFAULT 0,
  episode_number INTEGER NOT NULL DEFAULT 0,
  cloud_account_id INTEGER NOT NULL,
  cloud_file_id INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'ingested',
  verified_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS coverage_record_source_identity_idx ON coverage_record (metadata_source, media_type, external_id, season_number, episode_number);

CREATE TABLE IF NOT EXISTS metadata_cache (
  cache_key TEXT PRIMARY KEY,
  metadata_source TEXT NOT NULL,
  media_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  season_number INTEGER,
  payload TEXT NOT NULL,
  fetched_at DATETIME NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS metadata_cache_expires_idx ON metadata_cache (expires_at);

CREATE TABLE IF NOT EXISTS inspection_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_kind TEXT NOT NULL DEFAULT 'manual',
  scope TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'queued',
  started_at DATETIME,
  finished_at DATETIME,
  error_code TEXT,
  error_message TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS inspection_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  subscription_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at DATETIME,
  error_code TEXT,
  error_message TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS inspection_task_queue_idx ON inspection_task (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS candidate (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_task_id INTEGER NOT NULL,
  cloud_client_id TEXT NOT NULL,
  share_url_encrypted TEXT NOT NULL,
  share_url_hash TEXT NOT NULL,
  access_code_encrypted TEXT,
  title TEXT NOT NULL,
  size INTEGER,
  episode_range TEXT,
  status TEXT NOT NULL DEFAULT 'found',
  raw_json TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS transfer_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_task_id INTEGER NOT NULL,
  candidate_id INTEGER NOT NULL,
  cloud_account_id INTEGER NOT NULL,
  staging_path TEXT NOT NULL,
  target_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  remote_task_id TEXT,
  transferred_file_ids TEXT NOT NULL DEFAULT '[]',
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS dead_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cloud_client_id TEXT NOT NULL,
  url_hash TEXT NOT NULL,
  first_seen DATETIME NOT NULL,
  last_seen DATETIME NOT NULL,
  fail_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'dead',
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS organize_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL,
  metadata_source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  accounts_scanned INTEGER NOT NULL DEFAULT 0,
  folders_scanned INTEGER NOT NULL DEFAULT 0,
  missing_folders INTEGER NOT NULL DEFAULT 0,
  renamed_videos INTEGER NOT NULL DEFAULT 0,
  renamed_subtitles INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  started_at DATETIME,
  finished_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS reconcile_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_item_id INTEGER NOT NULL,
  metadata_source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  accounts_scanned INTEGER NOT NULL DEFAULT 0,
  folders_scanned INTEGER NOT NULL DEFAULT 0,
  missing_folders INTEGER NOT NULL DEFAULT 0,
  present_files INTEGER NOT NULL DEFAULT 0,
  removed_files INTEGER NOT NULL DEFAULT 0,
  coverage_updated INTEGER NOT NULL DEFAULT 0,
  coverage_removed INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  started_at DATETIME,
  finished_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS media_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER,
  media_item_id INTEGER NOT NULL,
  metadata_source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  selected_steps TEXT NOT NULL DEFAULT '[]',
  stats TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL DEFAULT '',
  error_code TEXT,
  error_message TEXT,
  started_at DATETIME,
  finished_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS media_task_created_idx ON media_task (created_at);

CREATE TABLE IF NOT EXISTS media_external_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metadata_source TEXT NOT NULL,
  media_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  canonical_metadata_source TEXT,
  canonical_external_id TEXT,
  canonical_media_item_id INTEGER,
  link_status TEXT NOT NULL DEFAULT 'unlinked',
  match_method TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS media_external_link_identity_idx ON media_external_link (metadata_source, media_type, external_id);

CREATE TABLE IF NOT EXISTS media_season_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_external_link_id INTEGER NOT NULL,
  source_season_number INTEGER NOT NULL,
  canonical_season_number INTEGER NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS subscription_source (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscription_id INTEGER NOT NULL,
  metadata_source TEXT NOT NULL,
  media_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_season_number INTEGER NOT NULL DEFAULT 0,
  subscriber_source TEXT NOT NULL,
  subscriber_name TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_source_identity_idx ON subscription_source (subscription_id, metadata_source, media_type, external_id, source_season_number);

CREATE TABLE IF NOT EXISTS link_conflict (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_external_link_id INTEGER,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  detail TEXT NOT NULL DEFAULT '{}',
  resolution TEXT,
  resolved_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS notification (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_code TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link_path TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  dedupe_key TEXT,
  read_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_dedupe_unique ON notification (dedupe_key);
CREATE INDEX IF NOT EXISTS notification_created_idx ON notification (created_at);

CREATE TABLE IF NOT EXISTS notification_channel (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_encrypted TEXT NOT NULL,
  event_codes TEXT NOT NULL DEFAULT '[]',
  capability_id TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id INTEGER NOT NULL,
  channel_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at DATETIME,
  error_code TEXT,
  error_message TEXT,
  sent_at DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_installation (
  plugin_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  config TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'installed',
  installed_at DATETIME NOT NULL,
  uninstalled_at DATETIME,
  version TEXT NOT NULL,
  manifest TEXT NOT NULL,
  source TEXT NOT NULL,
  source_metadata TEXT NOT NULL DEFAULT '{}',
  package_hash TEXT,
  package_path TEXT,
  data_purged_at DATETIME,
  last_run_at DATETIME,
  last_run_status TEXT,
  last_run_message TEXT,
  last_run_summary TEXT NOT NULL DEFAULT '{}',
  running_since DATETIME,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_kv (
  plugin_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  value_bytes INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (plugin_id, collection, key)
);

CREATE TABLE IF NOT EXISTS plugin_secret (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_encrypted TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (plugin_id, key)
);

CREATE TABLE IF NOT EXISTS plugin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'admin',
  detail TEXT NOT NULL DEFAULT '{}',
  created_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_capability (
  capability_id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  descriptor TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  plugin_version TEXT NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_repository (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  url TEXT NOT NULL,
  index_json TEXT,
  fetched_at DATETIME,
  fetch_error TEXT,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS lock (
  name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at DATETIME NOT NULL
);
