alter table plugin_installation
  add column if not exists source_metadata jsonb not null default '{}'::jsonb;

create table if not exists plugin_repository (
  id bigint generated always as identity primary key,
  owner text not null,
  repo text not null,
  url text not null,
  index_json jsonb,
  fetched_at timestamptz,
  fetch_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner, repo),
  check (owner ~ '^[A-Za-z0-9_.-]+$'),
  check (repo ~ '^[A-Za-z0-9_.-]+$'),
  check (url ~ '^https://github\.com/')
);

create index if not exists plugin_repository_updated_idx
  on plugin_repository (updated_at desc);

drop trigger if exists plugin_repository_updated_at on plugin_repository;
create trigger plugin_repository_updated_at
before update on plugin_repository
for each row execute function set_updated_at();

insert into plugin_installation (
  plugin_id, enabled, config, status, version, manifest, source, source_metadata
)
values (
  'douban-wish',
  false,
  '{"cron":"*/30 * * * *","days":7,"users":[],"notify":false}'::jsonb,
  'installed',
  '2.0.0',
  '{}'::jsonb,
  'builtin',
  '{}'::jsonb
)
on conflict (plugin_id) do update
set status = 'installed',
    uninstalled_at = null,
    enabled = case
      when plugin_installation.status = 'uninstalled' then false
      else plugin_installation.enabled
    end,
    updated_at = now();

insert into app_setting (key, value_json)
values ('wecomNotificationRetentionDays', '30'::jsonb)
on conflict (key) do nothing;
