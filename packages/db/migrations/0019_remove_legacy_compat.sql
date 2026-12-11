alter table media_item
  drop column if exists tmdb_id,
  drop column if exists category_id;

alter table media_item
  rename column tmdb_status to metadata_status;

drop table if exists library_category;

alter table subscription
  drop column if exists tmdb_id;

alter table episode
  drop column if exists tmdb_id;

alter table coverage_record
  drop column if exists tmdb_id;

alter table organize_task
  drop column if exists tmdb_id;

alter table reconcile_task
  drop column if exists tmdb_id;

drop table if exists tmdb_cache;

create table metadata_cache (
  cache_key text primary key,
  metadata_source text not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  external_id text not null,
  season_number integer,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
    and btrim(external_id) <> ''
  )
);

create index metadata_cache_expires_idx
  on metadata_cache (expires_at);
create index metadata_cache_source_identity_idx
  on metadata_cache (metadata_source, media_type, external_id, season_number);

create trigger metadata_cache_updated_at before update on metadata_cache
for each row execute function set_updated_at();

delete from app_setting
where key in (
  'tmdbApiKeyEncrypted',
  'tmdbApiServer',
  'tmdbImageBaseUrl',
  'tmdbLanguage',
  'tmdbCacheTtlHours',
  'modelBaseUrl',
  'modelId',
  'modelApiKeyEncrypted',
  'namingFields',
  'namingSeparator',
  'namingTemplate',
  'notificationBaseUrl',
  'strmBaseUrl',
  'searchBudget'
);
