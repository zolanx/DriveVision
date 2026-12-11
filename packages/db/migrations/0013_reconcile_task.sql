create table reconcile_task (
  id bigint generated always as identity primary key,
  media_item_id bigint not null references media_item(id) on delete cascade,
  tmdb_id bigint not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  title text not null,
  status text not null default 'running'
    check (status in ('running', 'succeeded', 'partial_failed', 'failed', 'cancelled')),
  accounts_scanned integer not null default 0 check (accounts_scanned >= 0),
  folders_scanned integer not null default 0 check (folders_scanned >= 0),
  missing_folders integer not null default 0 check (missing_folders >= 0),
  present_files integer not null default 0 check (present_files >= 0),
  coverage_updated integer not null default 0 check (coverage_updated >= 0),
  coverage_removed integer not null default 0 check (coverage_removed >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  error_code text,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index reconcile_task_created_idx on reconcile_task (created_at desc);
create index reconcile_task_status_idx on reconcile_task (status, created_at desc);

create trigger reconcile_task_updated_at before update on reconcile_task
for each row execute function set_updated_at();
