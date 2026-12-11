delete from plugin_kv kv
where not exists (
  select 1 from plugin_installation installation
  where installation.plugin_id = kv.plugin_id
);

delete from plugin_secret secret
where not exists (
  select 1 from plugin_installation installation
  where installation.plugin_id = secret.plugin_id
);
