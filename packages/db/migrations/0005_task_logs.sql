create table organize_task (
  id bigint generated always as identity primary key,
  media_item_id bigint not null references media_item(id) on delete cascade,
  tmdb_id bigint not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  title text not null,
  status text not null default 'running'
    check (status in ('running', 'succeeded', 'partial_failed', 'failed')),
  accounts_scanned integer not null default 0 check (accounts_scanned >= 0),
  folders_scanned integer not null default 0 check (folders_scanned >= 0),
  missing_folders integer not null default 0 check (missing_folders >= 0),
  renamed_videos integer not null default 0 check (renamed_videos >= 0),
  renamed_subtitles integer not null default 0 check (renamed_subtitles >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  error_code text,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index organize_task_created_idx on organize_task (created_at desc);
create index organize_task_status_idx on organize_task (status, created_at desc);

create trigger organize_task_updated_at before update on organize_task
for each row execute function set_updated_at();
