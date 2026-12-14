create table media_task (
  id bigint generated always as identity primary key,
  parent_id bigint references media_task(id) on delete cascade,
  media_item_id bigint not null references media_item(id) on delete cascade,
  metadata_source text not null,
  external_id text not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  title text not null,
  kind text not null check (
    kind in ('work', 'scan', 'cleanup', 'dedupe', 'rename')
  ),
  status text not null default 'queued' check (
    status in ('queued', 'running', 'succeeded', 'partial_failed', 'failed', 'cancelled')
  ),
  selected_steps text[] not null default '{}'::text[],
  stats jsonb not null default '{}'::jsonb,
  summary text not null default '',
  error_code text,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (parent_id is null or parent_id <> id),
  check (parent_id is null or kind <> 'work')
);

create index media_task_created_idx on media_task (created_at desc);
create index media_task_status_idx on media_task (status, created_at desc);
create index media_task_parent_idx on media_task (parent_id);
create index media_task_media_idx on media_task (media_item_id, created_at desc);

create trigger media_task_updated_at before update on media_task
for each row execute function set_updated_at();
