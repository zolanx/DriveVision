alter table plugin_installation
  add column if not exists status text not null default 'installed',
  add column if not exists uninstalled_at timestamptz,
  add column if not exists data_purged_at timestamptz,
  add column if not exists version text not null default '1.0.0',
  add column if not exists manifest jsonb not null default '{}'::jsonb,
  add column if not exists source text not null default 'builtin';

alter table plugin_installation
  drop constraint if exists plugin_installation_status_check;

alter table plugin_installation
  add constraint plugin_installation_status_check
  check (status in ('installed', 'uninstalled'));

create table plugin_kv (
  plugin_id text not null,
  collection text not null,
  key text not null,
  value jsonb not null,
  value_bytes integer not null default 0 check (value_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (plugin_id, collection, key),
  check (plugin_id ~ '^[a-z][a-z0-9_-]{0,63}$'),
  check (collection ~ '^[a-z][a-z0-9._-]{0,63}$'),
  check (key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$')
);

create index plugin_kv_collection_updated_idx
  on plugin_kv (plugin_id, collection, updated_at desc);

create trigger plugin_kv_updated_at before update on plugin_kv
for each row execute function set_updated_at();

create table plugin_secret (
  plugin_id text not null,
  key text not null,
  value_encrypted text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (plugin_id, key),
  check (plugin_id ~ '^[a-z][a-z0-9_-]{0,63}$'),
  check (key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$')
);

create trigger plugin_secret_updated_at before update on plugin_secret
for each row execute function set_updated_at();

create table plugin_audit (
  id bigint generated always as identity primary key,
  plugin_id text not null,
  action text not null,
  actor text not null default 'admin',
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (plugin_id ~ '^[a-z][a-z0-9_-]{0,63}$')
);

create index plugin_audit_plugin_created_idx
  on plugin_audit (plugin_id, created_at desc);

with migrated as (
  select
    'douban-wish'::text as plugin_id,
    'records'::text as collection,
    user_id || ':' || douban_id as key,
    jsonb_build_object(
      'id', id::text,
      'userId', user_id,
      'doubanId', douban_id,
      'userName', user_name,
      'title', title,
      'link', link,
      'pubDate', pub_date,
      'status', status,
      'attempts', attempts,
      'lastError', last_error,
      'metadataSource', metadata_source,
      'externalId', external_id,
      'mediaType', media_type,
      'seasonNumber', season_number,
      'resolvedTitle', resolved_title,
      'subscriptionId', subscription_id,
      'lastAttemptAt', last_attempt_at
    ) as value
  from douban_wish_record
  where exists (
    select 1
    from plugin_installation
    where plugin_id = 'douban-wish' and status = 'installed'
  )
)
insert into plugin_kv (
  plugin_id, collection, key, value, value_bytes, created_at, updated_at
)
select
  plugin_id,
  collection,
  key,
  value,
  octet_length(value::text),
  now(),
  now()
from migrated
on conflict (plugin_id, collection, key) do nothing;

drop table douban_wish_record;
