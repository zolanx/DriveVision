CREATE TABLE IF NOT EXISTS library_import (
  id BIGSERIAL PRIMARY KEY,
  cloud_account_id BIGINT NOT NULL,
  cloud_client_id TEXT NOT NULL DEFAULT '',
  folder_id TEXT NOT NULL DEFAULT '',
  folder_path TEXT NOT NULL DEFAULT '',
  folder_name TEXT NOT NULL DEFAULT '',
  migrate_files BOOLEAN NOT NULL DEFAULT FALSE,
  rename_files BOOLEAN NOT NULL DEFAULT FALSE,
  add_subscriptions BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'queued',
  stats TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL DEFAULT '',
  error_code TEXT,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_library_import_account_status ON library_import(cloud_account_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_import_active_account ON library_import(cloud_account_id) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS library_import_item (
  id BIGSERIAL PRIMARY KEY,
  import_id BIGINT NOT NULL,
  cloud_account_id BIGINT NOT NULL,
  file_id TEXT NOT NULL,
  parent_id TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  work_key TEXT NOT NULL DEFAULT '',
  source_path TEXT NOT NULL DEFAULT '',
  current_path TEXT NOT NULL DEFAULT '',
  target_path TEXT NOT NULL DEFAULT '',
  size BIGINT NOT NULL DEFAULT 0,
  is_subtitle BOOLEAN NOT NULL DEFAULT FALSE,
  video_item_id BIGINT,
  media_type TEXT NOT NULL DEFAULT '',
  season_number INTEGER NOT NULL DEFAULT 0,
  episode_number INTEGER NOT NULL DEFAULT 0,
  match_mode TEXT NOT NULL DEFAULT '',
  match_status TEXT NOT NULL DEFAULT 'pending',
  metadata_source TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  original_title TEXT NOT NULL DEFAULT '',
  year INTEGER,
  candidates TEXT NOT NULL DEFAULT '[]',
  match_reason TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',
  migrated BOOLEAN NOT NULL DEFAULT FALSE,
  renamed BOOLEAN NOT NULL DEFAULT FALSE,
  registered BOOLEAN NOT NULL DEFAULT FALSE,
  subscribed BOOLEAN NOT NULL DEFAULT FALSE,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_library_import_item_file ON library_import_item(import_id, file_id);
CREATE INDEX IF NOT EXISTS idx_library_import_item_import ON library_import_item(import_id);
