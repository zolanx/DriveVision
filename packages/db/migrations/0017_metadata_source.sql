alter table media_item
  add column if not exists metadata_source text not null default 'tmdb',
  add column if not exists external_id text;

update media_item
set external_id = tmdb_id::text
where external_id is null;

alter table media_item
  alter column external_id set not null,
  alter column tmdb_id drop not null;

create unique index if not exists media_item_source_identity_idx
  on media_item (metadata_source, media_type, external_id);

alter table media_item
  add constraint media_item_metadata_identity_check
  check (
    metadata_source ~ '^[a-z][a-z0-9_-]{0,63}$'
    and btrim(external_id) <> ''
  );
