insert into library_category (key, name, media_type, path_segment, enabled, sort_order)
values
  ('movie', '电影', 'movie', '电影', true, 10),
  ('tv', '电视剧', 'tv', '电视剧', true, 20),
  ('anime', '动漫', 'tv', '动漫', true, 30)
on conflict (key) do update
set name = excluded.name,
    media_type = excluded.media_type,
    path_segment = excluded.path_segment,
    enabled = excluded.enabled,
    sort_order = excluded.sort_order;

insert into app_setting (key, value_json)
values
  ('libraryRoot', '"/DriveVision"'::jsonb),
  ('inspectionTimes', '["03:00","15:00"]'::jsonb),
  ('inspectionConcurrency', '2'::jsonb),
  ('subtitleLanguages', '["zh-CN","zh-TW"]'::jsonb),
  ('sourcePreferences', '[]'::jsonb),
  ('namingTemplate', '"{title} - S{season}E{episode}"'::jsonb),
  ('retryDelaysSeconds', '[60,300,900]'::jsonb),
  ('searchBudget', '8'::jsonb),
  ('tmdbLanguage', '"zh-CN"'::jsonb)
on conflict (key) do nothing;
