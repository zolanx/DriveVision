create table notification (
  id bigint generated always as identity primary key,
  event_code text not null,
  severity text not null check (severity in ('info', 'warning', 'error')),
  title text not null,
  body text not null,
  link_path text,
  metadata jsonb not null default '{}'::jsonb,
  dedupe_key text,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index notification_dedupe_unique
  on notification (dedupe_key)
  where dedupe_key is not null;
create index notification_created_idx on notification (created_at desc);
create index notification_unread_idx
  on notification (created_at desc)
  where read_at is null;

create table notification_channel (
  id bigint generated always as identity primary key,
  kind text not null,
  name text not null,
  enabled boolean not null default true,
  config_encrypted text not null,
  event_codes text[] not null default '{}'::text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index notification_channel_enabled_idx on notification_channel (enabled);

create table notification_delivery (
  id bigint generated always as identity primary key,
  notification_id bigint not null references notification(id) on delete cascade,
  channel_id bigint not null references notification_channel(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'succeeded', 'failed', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  error_code text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (notification_id, channel_id)
);
create index notification_delivery_due_idx
  on notification_delivery (status, next_attempt_at);
create index notification_delivery_channel_idx
  on notification_delivery (channel_id, created_at desc);

create trigger notification_updated_at before update on notification
for each row execute function set_updated_at();
create trigger notification_channel_updated_at before update on notification_channel
for each row execute function set_updated_at();
create trigger notification_delivery_updated_at before update on notification_delivery
for each row execute function set_updated_at();
