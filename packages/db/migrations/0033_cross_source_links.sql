create table media_external_link (
  id bigint generated always as identity primary key,
  metadata_source text not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  external_id text not null,
  canonical_metadata_source text,
  canonical_external_id text,
  canonical_media_item_id bigint references media_item(id) on delete set null,
  link_status text not null default 'unlinked'
    check (link_status in ('linked', 'unlinked', 'conflict')),
  match_method text
    check (
      match_method is null
      or match_method in ('tmdb_id', 'title_year', 'manual_rematch', 'migration')
    ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (metadata_source, media_type, external_id),
  check (
    metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
    and btrim(external_id) <> ''
  ),
  check (
    canonical_metadata_source is null
    or canonical_metadata_source = 'tmdb'
  ),
  check (
    canonical_external_id is null
    or btrim(canonical_external_id) <> ''
  ),
  check (
    link_status <> 'linked'
    or (
      canonical_metadata_source is not null
      and canonical_external_id is not null
    )
  )
);

create index media_external_link_canonical_idx
  on media_external_link (
    canonical_metadata_source, media_type, canonical_external_id
  )
  where link_status = 'linked';

create trigger media_external_link_updated_at
before update on media_external_link
for each row execute function set_updated_at();

create table media_season_link (
  id bigint generated always as identity primary key,
  media_external_link_id bigint not null
    references media_external_link(id) on delete cascade,
  source_season_number integer not null check (source_season_number > 0),
  canonical_season_number integer not null check (canonical_season_number > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (
    media_external_link_id,
    source_season_number,
    canonical_season_number
  )
);

create index media_season_link_canonical_idx
  on media_season_link (canonical_season_number);

create table subscription_source (
  id bigint generated always as identity primary key,
  subscription_id bigint not null
    references subscription(id) on delete cascade,
  metadata_source text not null,
  media_type text not null check (media_type in ('movie', 'tv')),
  external_id text not null,
  source_season_number integer not null default 0,
  subscriber_source text not null,
  subscriber_name text,
  created_at timestamptz not null default now(),
  unique (
    subscription_id,
    metadata_source,
    media_type,
    external_id,
    source_season_number
  ),
  check (
    metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
    and btrim(external_id) <> ''
  ),
  check (
    (media_type = 'movie' and source_season_number = 0)
    or (media_type = 'tv' and source_season_number > 0)
  ),
  check (subscriber_source ~ '^[a-z][a-z0-9_-]{0,63}$'),
  check (subscriber_name is null or btrim(subscriber_name) <> ''),
  check (
    subscriber_source = 'system'
    or btrim(coalesce(subscriber_name, '')) <> ''
  )
);

create index subscription_source_identity_lookup_idx
  on subscription_source (metadata_source, media_type, external_id);

create table link_conflict (
  id bigint generated always as identity primary key,
  media_external_link_id bigint
    references media_external_link(id) on delete cascade,
  kind text not null
    check (kind in ('season_mapping', 'subscription_settings', 'legacy_merge')),
  status text not null default 'open'
    check (status in ('open', 'resolved')),
  detail jsonb not null default '{}'::jsonb,
  resolution jsonb,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index link_conflict_open_idx
  on link_conflict (media_external_link_id, created_at)
  where status = 'open';
create index link_conflict_status_idx
  on link_conflict (status, created_at desc);

create trigger link_conflict_updated_at
before update on link_conflict
for each row execute function set_updated_at();

create table audit_log (
  id bigint generated always as identity primary key,
  entity_type text not null,
  entity_id text not null,
  action text not null
    check (action in ('subscribe', 'cancel', 'rematch', 'merge', 'resolve_conflict')),
  actor text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_log_entity_idx
  on audit_log (entity_type, entity_id, created_at desc);
create index audit_log_created_idx
  on audit_log (created_at desc);

insert into subscription_source (
  subscription_id,
  metadata_source,
  media_type,
  external_id,
  source_season_number,
  subscriber_source,
  subscriber_name,
  created_at
)
select
  id,
  metadata_source,
  media_type,
  external_id,
  season_number,
  subscriber_source,
  subscriber_name,
  created_at
from subscription
on conflict (
  subscription_id,
  metadata_source,
  media_type,
  external_id,
  source_season_number
) do nothing;

create temporary table duplicate_subscription_ids on commit drop as
with ranked as (
  select
    id,
    first_value(id) over (
      partition by metadata_source, media_type, external_id, season_number
      order by
        case when status = 'active' then 0 else 1 end,
        updated_at desc,
        id desc
    ) as keep_id,
    row_number() over (
      partition by metadata_source, media_type, external_id, season_number
      order by
        case when status = 'active' then 0 else 1 end,
        updated_at desc,
        id desc
    ) as position
  from subscription
  where status in ('active', 'completed')
)
select id, keep_id
from ranked
where position > 1;

insert into subscription_source (
  subscription_id,
  metadata_source,
  media_type,
  external_id,
  source_season_number,
  subscriber_source,
  subscriber_name,
  created_at
)
select
  keep_id,
  s.metadata_source,
  s.media_type,
  s.external_id,
  s.season_number,
  s.subscriber_source,
  s.subscriber_name,
  s.created_at
from subscription s
join duplicate_subscription_ids d on d.id = s.id
on conflict (
  subscription_id,
  metadata_source,
  media_type,
  external_id,
  source_season_number
) do nothing;

update inspection_task task
set subscription_id = duplicate.keep_id
from duplicate_subscription_ids duplicate
where task.subscription_id = duplicate.id
  and not exists (
    select 1
    from inspection_task kept
    where kept.run_id = task.run_id
      and kept.subscription_id = duplicate.keep_id
  );

delete from inspection_task task
using duplicate_subscription_ids duplicate
where task.subscription_id = duplicate.id;

delete from subscription target
using duplicate_subscription_ids duplicate
where target.id = duplicate.id;

drop index if exists subscription_active_source_unique;
create unique index if not exists subscription_current_source_unique
  on subscription (metadata_source, media_type, external_id, season_number)
  where status in ('active', 'completed');
