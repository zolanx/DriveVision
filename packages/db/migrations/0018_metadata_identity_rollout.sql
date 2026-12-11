alter table subscription
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text,
  add column if not exists media_item_id bigint references media_item(id) on delete set null;

update subscription
set external_id = tmdb_id::text
where external_id is null;

update subscription s
set media_item_id = mi.id
from media_item mi
where s.media_item_id is null
  and mi.metadata_source = s.metadata_source
  and mi.media_type = s.media_type
  and mi.external_id = s.external_id;

alter table subscription
  alter column external_id set not null,
  alter column tmdb_id drop not null,
  add constraint subscription_metadata_identity_check
    check (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
    );

drop index if exists subscription_active_unique;
create unique index subscription_active_source_unique
  on subscription (metadata_source, media_type, external_id, season_number)
  where status = 'active';
create index subscription_source_identity_idx
  on subscription (metadata_source, media_type, external_id);
create index subscription_media_item_idx
  on subscription (media_item_id)
  where media_item_id is not null;

alter table episode
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text,
  add column if not exists media_item_id bigint references media_item(id) on delete set null;

update episode
set external_id = tmdb_id::text
where external_id is null;

update episode e
set media_item_id = mi.id
from media_item mi
where e.media_item_id is null
  and mi.metadata_source = e.metadata_source
  and mi.media_type = 'tv'
  and mi.external_id = e.external_id;

alter table episode
  alter column external_id set not null,
  alter column tmdb_id drop not null,
  add constraint episode_metadata_identity_check
    check (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
    );

alter table episode
  drop constraint if exists episode_tmdb_id_season_number_episode_number_key;
drop index if exists episode_air_date_idx;
create unique index episode_source_identity_idx
  on episode (metadata_source, external_id, season_number, episode_number);
create index episode_air_date_source_idx
  on episode (metadata_source, external_id, air_date);
create index episode_media_item_idx
  on episode (media_item_id)
  where media_item_id is not null;

alter table coverage_record
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text,
  add column if not exists media_item_id bigint references media_item(id) on delete set null;

update coverage_record
set external_id = tmdb_id::text
where external_id is null;

update coverage_record c
set media_item_id = mi.id
from media_item mi
where c.media_item_id is null
  and mi.metadata_source = c.metadata_source
  and mi.media_type = c.media_type
  and mi.external_id = c.external_id;

alter table coverage_record
  alter column external_id set not null,
  alter column tmdb_id drop not null,
  add constraint coverage_record_metadata_identity_check
    check (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
    );

alter table coverage_record
  drop constraint if exists coverage_record_tmdb_id_media_type_season_number_episode_nu_key;
create unique index coverage_record_source_identity_idx
  on coverage_record (
    metadata_source, media_type, external_id, season_number, episode_number
  );
create index coverage_record_media_item_idx
  on coverage_record (media_item_id)
  where media_item_id is not null;

alter table tmdb_cache
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text;

update tmdb_cache
set external_id = tmdb_id::text
where external_id is null;

alter table tmdb_cache
  alter column external_id set not null,
  alter column tmdb_id drop not null,
  add constraint tmdb_cache_metadata_identity_check
    check (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
    );

drop index if exists tmdb_cache_media_idx;
create index tmdb_cache_source_media_idx
  on tmdb_cache (metadata_source, media_type, external_id, season_number);

alter table organize_task
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text;

update organize_task t
set external_id = coalesce(mi.external_id, t.tmdb_id::text),
    metadata_source = coalesce(mi.metadata_source, t.metadata_source)
from media_item mi
where t.media_item_id = mi.id
  and t.external_id is null;

update organize_task
set external_id = tmdb_id::text
where external_id is null;

alter table organize_task
  alter column external_id set not null,
  alter column tmdb_id drop not null,
  add constraint organize_task_metadata_identity_check
    check (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
    );

alter table reconcile_task
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text;

update reconcile_task t
set external_id = coalesce(mi.external_id, t.tmdb_id::text),
    metadata_source = coalesce(mi.metadata_source, t.metadata_source)
from media_item mi
where t.media_item_id = mi.id
  and t.external_id is null;

update reconcile_task
set external_id = tmdb_id::text
where external_id is null;

alter table reconcile_task
  alter column external_id set not null,
  alter column tmdb_id drop not null,
  add constraint reconcile_task_metadata_identity_check
    check (
      metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
      and btrim(external_id) <> ''
    );
