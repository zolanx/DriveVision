alter table plugin_installation
  add column if not exists package_hash text,
  add column if not exists package_path text;
