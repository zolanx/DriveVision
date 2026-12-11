create function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table provider_account (
  id bigint generated always as identity primary key,
  provider text not null,
  external_account_id text,
  display_name text not null,
  credential_type text not null default 'cookie' check (credential_type in ('cookie')),
  credential_encrypted text not null,
  status text not null default 'connected' check (status in ('connected', 'expired', 'disabled')),
  quota_total bigint,
  quota_used bigint,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (quota_total is null or quota_total >= 0),
  check (quota_used is null or quota_used >= 0)
);
create unique index provider_account_external_idx
  on provider_account (provider, external_account_id)
  where external_account_id is not null;

create table library_category (
  id bigint generated always as identity primary key,
  key text not null unique,
  name text not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  path_segment text not null,
  enabled boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (path_segment <> '' and path_segment not like '%/%' and path_segment not like '%..%')
);

create table media_item (
  id bigint generated always as identity primary key,
  tmdb_id bigint not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  title text not null,
  original_title text,
  year integer,
  category_id bigint references library_category(id) on delete restrict,
  poster_path text,
  backdrop_path text,
  overview text not null default '',
  genres jsonb not null default '[]'::jsonb,
  status text not null default 'subscribed' check (status in ('unreleased', 'subscribed', 'available')),
  tmdb_status text not null default '',
  release_date date,
  runtime integer,
  vote_average numeric(3, 1) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tmdb_id, media_type)
);

create table subscription (
  id bigint generated always as identity primary key,
  tmdb_id bigint not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  season_number integer not null default 0,
  title text not null,
  year integer,
  target_provider_account_id bigint references provider_account(id) on delete restrict,
  status text not null default 'active' check (status in ('active', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (media_type = 'movie' and season_number = 0)
    or (media_type = 'tv' and season_number > 0)
  )
);
create unique index subscription_active_unique
  on subscription (tmdb_id, media_type, season_number)
  where status = 'active';
create index subscription_status_idx on subscription (status);

create table episode (
  id bigint generated always as identity primary key,
  tmdb_id bigint not null,
  season_number integer not null check (season_number > 0),
  episode_number integer not null check (episode_number > 0),
  title text not null,
  overview text not null default '',
  air_date date,
  runtime integer,
  still_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tmdb_id, season_number, episode_number)
);
create index episode_air_date_idx on episode (tmdb_id, air_date);

create table provider_file (
  id bigint generated always as identity primary key,
  provider_account_id bigint not null references provider_account(id) on delete restrict,
  remote_file_id text not null,
  remote_path text not null,
  media_item_id bigint not null references media_item(id) on delete cascade,
  season_number integer not null default 0,
  episode_number integer not null default 0,
  size bigint,
  state text not null default 'present' check (state in ('present', 'deleted', 'missing')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_account_id, remote_file_id)
);
create index provider_file_media_idx on provider_file (media_item_id);

create table coverage_record (
  id bigint generated always as identity primary key,
  tmdb_id bigint not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  season_number integer not null default 0,
  episode_number integer not null default 0,
  provider_account_id bigint not null references provider_account(id) on delete restrict,
  provider_file_id bigint not null references provider_file(id) on delete restrict,
  state text not null default 'ingested' check (state in ('ingested', 'provider_ahead')),
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tmdb_id, media_type, season_number, episode_number)
);
create index coverage_state_idx on coverage_record (state);

create table inspection_run (
  id bigint generated always as identity primary key,
  trigger text not null check (trigger in ('manual', 'scheduled')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'partial_failed', 'failed')),
  started_at timestamptz,
  finished_at timestamptz,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index inspection_run_running_unique
  on inspection_run ((status))
  where status = 'running';
create index inspection_run_status_idx on inspection_run (status, created_at desc);

create table inspection_task (
  id bigint generated always as identity primary key,
  run_id bigint not null references inspection_run(id) on delete cascade,
  subscription_id bigint not null references subscription(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'running', 'retry_wait', 'succeeded', 'skipped', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  error_code text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (run_id, subscription_id)
);
create index inspection_task_queue_idx on inspection_task (status, next_attempt_at);

create table candidate (
  id bigint generated always as identity primary key,
  inspection_task_id bigint not null references inspection_task(id) on delete cascade,
  provider text not null default 'quark' check (provider = 'quark'),
  share_url_encrypted text not null,
  share_url_hash text not null,
  password_encrypted text,
  title text not null,
  size bigint,
  episode_range text,
  status text not null default 'found' check (status in ('found', 'selected', 'transferred', 'rejected', 'expired')),
  raw_json jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (inspection_task_id, share_url_hash)
);
create index candidate_task_idx on candidate (inspection_task_id, status);

create table transfer_task (
  id bigint generated always as identity primary key,
  inspection_task_id bigint not null references inspection_task(id) on delete cascade,
  candidate_id bigint not null references candidate(id) on delete restrict,
  provider_account_id bigint not null references provider_account(id) on delete restrict,
  staging_path text not null,
  target_path text not null,
  status text not null default 'pending' check (status in ('pending', 'transferring', 'verifying', 'retry_wait', 'succeeded', 'failed')),
  attempts integer not null default 0,
  error_code text,
  error_message text,
  remote_task_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (inspection_task_id, candidate_id, provider_account_id)
);
create index transfer_task_queue_idx on transfer_task (status, created_at);

create table dead_link (
  id bigint generated always as identity primary key,
  provider text not null,
  url_hash text not null,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  fail_count integer not null default 1,
  status text not null default 'dead' check (status in ('dead', 'revived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, url_hash)
);

create table app_setting (
  id bigint generated always as identity primary key,
  key text not null unique,
  value_json jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger provider_account_updated_at before update on provider_account
for each row execute function set_updated_at();
create trigger library_category_updated_at before update on library_category
for each row execute function set_updated_at();
create trigger media_item_updated_at before update on media_item
for each row execute function set_updated_at();
create trigger subscription_updated_at before update on subscription
for each row execute function set_updated_at();
create trigger episode_updated_at before update on episode
for each row execute function set_updated_at();
create trigger provider_file_updated_at before update on provider_file
for each row execute function set_updated_at();
create trigger coverage_record_updated_at before update on coverage_record
for each row execute function set_updated_at();
create trigger inspection_run_updated_at before update on inspection_run
for each row execute function set_updated_at();
create trigger inspection_task_updated_at before update on inspection_task
for each row execute function set_updated_at();
create trigger candidate_updated_at before update on candidate
for each row execute function set_updated_at();
create trigger transfer_task_updated_at before update on transfer_task
for each row execute function set_updated_at();
create trigger dead_link_updated_at before update on dead_link
for each row execute function set_updated_at();
create trigger app_setting_updated_at before update on app_setting
for each row execute function set_updated_at();
