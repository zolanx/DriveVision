delete from media_item mi
where not exists (
  select 1
  from provider_file pf
  where pf.media_item_id = mi.id
);
