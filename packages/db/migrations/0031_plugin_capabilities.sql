create table if not exists plugin_capability (
  capability_id text primary key,
  plugin_id text not null references plugin_installation(plugin_id) on delete cascade,
  type text not null
    check (type in (
      'cloud-client',
      'metadata-provider',
      'notification-channel',
      'task',
      'service'
    )),
  label text not null,
  description text not null default '',
  descriptor jsonb not null default '{}'::jsonb,
  status text not null default 'active'
    check (status in ('active', 'retired')),
  plugin_version text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (capability_id ~ '^[a-z][a-z0-9_.-]{0,127}$')
);

create index if not exists plugin_capability_plugin_idx
  on plugin_capability (plugin_id);
create index if not exists plugin_capability_type_status_idx
  on plugin_capability (type, status);

drop trigger if exists plugin_capability_updated_at on plugin_capability;
create trigger plugin_capability_updated_at
before update on plugin_capability
for each row execute function set_updated_at();

alter table notification_channel
  add column if not exists capability_id text;

update notification_channel
set capability_id = kind
where capability_id is null;

create index if not exists notification_channel_capability_idx
  on notification_channel (capability_id);
