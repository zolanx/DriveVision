create table tmdb_cache (
  cache_key text primary key,
  media_type text not null check (media_type in ('movie', 'tv')),
  tmdb_id bigint not null,
  season_number integer,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index tmdb_cache_expires_idx on tmdb_cache (expires_at);
create index tmdb_cache_media_idx on tmdb_cache (media_type, tmdb_id);

create trigger tmdb_cache_updated_at before update on tmdb_cache
for each row execute function set_updated_at();
