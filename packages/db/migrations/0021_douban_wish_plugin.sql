create table plugin_installation (
  plugin_id text primary key,
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb,
  installed_at timestamptz not null default now(),
  last_run_at timestamptz,
  last_run_status text check (last_run_status in ('succeeded', 'partial_failed', 'failed')),
  last_run_message text,
  last_run_summary jsonb not null default '{}'::jsonb,
  running_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (plugin_id ~ '^[a-z][a-z0-9_-]{0,63}$')
);

create trigger plugin_installation_updated_at before update on plugin_installation
for each row execute function set_updated_at();

create table douban_wish_record (
  id bigint generated always as identity primary key,
  user_id text not null,
  douban_id text not null,
  user_name text,
  title text not null,
  link text,
  pub_date timestamptz,
  status text not null check (status in ('subscribed', 'existing', 'failed')),
  attempts integer not null default 1,
  last_error text,
  metadata_source text,
  external_id text,
  media_type text check (media_type in ('movie', 'tv')),
  season_number integer,
  resolved_title text,
  subscription_id bigint references subscription(id) on delete set null,
  last_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, douban_id),
  check (
    (metadata_source is null and external_id is null and media_type is null)
    or (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
      and media_type in ('movie', 'tv')
      and (
        (media_type = 'movie' and season_number = 0)
        or (media_type = 'tv' and season_number > 0 and season_number <= 100)
        or season_number is null
      )
    )
  )
);

create index douban_wish_record_status_idx
  on douban_wish_record (status, last_attempt_at desc);
create index douban_wish_record_pub_date_idx
  on douban_wish_record (pub_date desc);

create trigger douban_wish_record_updated_at before update on douban_wish_record
for each row execute function set_updated_at();
