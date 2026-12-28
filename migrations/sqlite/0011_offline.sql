-- Offline workflow tables. Retain account and subscription snapshots when parent records are removed.
CREATE TABLE IF NOT EXISTS offline_batch (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL,
    subscription_id INTEGER NOT NULL,
    inspection_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    duplicate TEXT NOT NULL,
    target_path TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    finished_at DATETIME,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS offline_item (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES offline_batch(id),
    account_id INTEGER NOT NULL,
    subscription_id INTEGER NOT NULL,
    inspection_id INTEGER NOT NULL,
    size INTEGER NOT NULL,
    mode TEXT NOT NULL,
    duplicate TEXT NOT NULL,
    protocol TEXT NOT NULL,
    resource_key TEXT NOT NULL,
    url_encrypted TEXT NOT NULL,
    name TEXT NOT NULL,
    sources TEXT NOT NULL,
    metadata_source TEXT NOT NULL,
    media_type TEXT NOT NULL,
    external_id TEXT NOT NULL,
    episodes TEXT NOT NULL,
    target_path TEXT NOT NULL,
    staging_path TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    status TEXT NOT NULL,
    remote_status TEXT NOT NULL,
    error_code TEXT NOT NULL,
    error_message TEXT NOT NULL,
    stop_reason TEXT NOT NULL,
    lease_token TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    episode_number INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    progress REAL,
    speed INTEGER,
    remaining_seconds INTEGER,
    next_attempt_at DATETIME,
    deadline_at DATETIME,
    lease_until DATETIME,
    finished_at DATETIME,
    remote_created BOOLEAN NOT NULL,
    record_removed BOOLEAN NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS offline_file (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES offline_item(id),
    cloud_file_id INTEGER NOT NULL,
    size INTEGER NOT NULL,
    file_id TEXT NOT NULL,
    name TEXT NOT NULL,
    source_path TEXT NOT NULL,
    target_path TEXT NOT NULL,
    target_file_id TEXT NOT NULL,
    state TEXT NOT NULL,
    metadata_source TEXT NOT NULL,
    media_type TEXT NOT NULL,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    error_message TEXT NOT NULL,
    replacement_ids TEXT NOT NULL,
    candidates TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    episode_number INTEGER NOT NULL,
    is_subtitle BOOLEAN NOT NULL,
    registered BOOLEAN NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS offline_target (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES offline_item(id),
    metadata_source TEXT NOT NULL,
    media_type TEXT NOT NULL,
    external_id TEXT NOT NULL,
    season_number INTEGER NOT NULL,
    episode_number INTEGER NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
);

CREATE TABLE IF NOT EXISTS offline_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL REFERENCES offline_batch(id),
    item_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS offline_request ON offline_batch(request_id);
CREATE INDEX IF NOT EXISTS offline_batch_items ON offline_item(batch_id, id);
CREATE INDEX IF NOT EXISTS offline_due ON offline_item(next_attempt_at, account_id) WHERE finished_at IS NULL;
CREATE INDEX IF NOT EXISTS offline_account ON offline_item(account_id, status);
CREATE INDEX IF NOT EXISTS offline_remote ON offline_item(account_id, remote_id);
CREATE UNIQUE INDEX IF NOT EXISTS offline_active_resource ON offline_item(resource_key) WHERE finished_at IS NULL AND resource_key <> '';
CREATE INDEX IF NOT EXISTS offline_targets ON offline_target(media_type, external_id, season_number, episode_number);
CREATE INDEX IF NOT EXISTS offline_item_targets ON offline_target(item_id);
CREATE INDEX IF NOT EXISTS offline_files ON offline_file(item_id, state);
CREATE INDEX IF NOT EXISTS offline_logs ON offline_log(batch_id, id);
