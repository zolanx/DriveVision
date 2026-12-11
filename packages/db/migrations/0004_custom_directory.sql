alter table media_item
  add column if not exists custom_directory_path text,
  add column if not exists original_language text,
  add column if not exists country_codes text[] not null default '{}'::text[],
  add column if not exists certifications jsonb not null default '[]'::jsonb,
  add column if not exists is_restricted boolean not null default false;

update media_item mi
set custom_directory_path = lc.path_segment
from library_category lc
where mi.category_id = lc.id
  and mi.custom_directory_path is null;

alter table media_item
  add constraint media_item_custom_directory_path_check
  check (
    custom_directory_path is null
    or (
      custom_directory_path <> ''
      and custom_directory_path not like '/%'
      and custom_directory_path not like '%/'
      and custom_directory_path not like '%//%'
      and custom_directory_path !~ '(^|/)\.{1,2}(/|$)'
    )
  );

insert into app_setting (key, value_json)
values (
  'customDirectoryRules',
  to_jsonb($rules$动漫:
  genre_ids: "16"

电影:
  media_type: "movie"

电视剧:
  media_type: "tv"
$rules$::text)
)
on conflict (key) do nothing;
