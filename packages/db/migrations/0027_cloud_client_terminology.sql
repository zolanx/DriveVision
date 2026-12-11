alter table provider_account rename to cloud_account;
alter table provider_file rename to cloud_file;

alter table cloud_account rename column provider to cloud_client_id;
alter table cloud_file rename column provider_account_id to cloud_account_id;
alter table subscription rename column target_provider_account_id to target_cloud_account_id;
alter table coverage_record rename column provider_account_id to cloud_account_id;
alter table coverage_record rename column provider_file_id to cloud_file_id;
alter table transfer_task rename column provider_account_id to cloud_account_id;
alter table candidate rename column provider to cloud_client_id;
alter table dead_link rename column provider to cloud_client_id;

alter index if exists provider_account_external_idx
  rename to cloud_account_external_idx;
alter index if exists provider_account_provider_status_idx
  rename to cloud_account_client_status_idx;
alter index if exists provider_file_media_idx
  rename to cloud_file_media_idx;
alter index if exists provider_file_strm_state_idx
  rename to cloud_file_strm_state_idx;

alter trigger provider_account_updated_at on cloud_account
  rename to cloud_account_updated_at;
alter trigger provider_file_updated_at on cloud_file
  rename to cloud_file_updated_at;

do $$
declare
  item record;
begin
  for item in
    select *
    from (values
      ('cloud_account', 'provider_account_credential_type_check', 'cloud_account_credential_type_check'),
      ('cloud_account', 'provider_account_status_check', 'cloud_account_status_check'),
      ('cloud_file', 'provider_file_provider_account_id_fkey', 'cloud_file_cloud_account_fkey'),
      ('cloud_file', 'provider_file_provider_account_id_remote_file_id_key', 'cloud_file_cloud_account_id_remote_file_id_key'),
      ('coverage_record', 'coverage_record_provider_account_id_fkey', 'coverage_record_cloud_account_fkey'),
      ('coverage_record', 'coverage_record_provider_file_id_fkey', 'coverage_record_cloud_file_fkey'),
      ('subscription', 'subscription_target_provider_account_id_fkey', 'subscription_target_cloud_account_fkey'),
      ('transfer_task', 'transfer_task_provider_account_id_fkey', 'transfer_task_cloud_account_fkey'),
      ('transfer_task', 'transfer_task_inspection_task_id_candidate_id_provider_account_id_key', 'transfer_task_inspection_task_id_candidate_id_cloud_account_id_key')
    ) as mapping(table_name, old_name, new_name)
  loop
    if exists (
      select 1
      from pg_constraint constraint_row
      join pg_class relation on relation.oid = constraint_row.conrelid
      where relation.relname = item.table_name
        and constraint_row.conname = item.old_name
    ) then
      execute format(
        'alter table %I rename constraint %I to %I',
        item.table_name,
        item.old_name,
        item.new_name
      );
    end if;
  end loop;
end $$;

alter table candidate drop constraint if exists candidate_provider_check;
alter table candidate
  add constraint candidate_cloud_client_check
  check (cloud_client_id ~ '^[a-z][a-z0-9_-]{0,63}$');

alter table coverage_record drop constraint if exists coverage_record_state_check;
update coverage_record set state = 'ahead' where state = 'provider_ahead';
alter table coverage_record
  add constraint coverage_record_state_check
  check (state in ('ingested', 'ahead'));

update app_setting
set value_json = jsonb_build_object(
  'cloudClientOrder', value_json->'providerOrder',
  'accountOrder', value_json->'accountOrder'
)
where key = 'driveOrder'
  and value_json ? 'providerOrder';

update subscription
set drive_order = jsonb_build_object(
  'cloudClientOrder', drive_order->'providerOrder',
  'accountOrder', drive_order->'accountOrder'
)
where drive_order ? 'providerOrder';

insert into plugin_installation (
  plugin_id, enabled, config, status, version, manifest, source
)
values
  ('pan115', true, '{}'::jsonb, 'installed', '1.0.0', '{}'::jsonb, 'builtin'),
  ('quark', true, '{}'::jsonb, 'installed', '1.0.0', '{}'::jsonb, 'builtin'),
  ('uc', true, '{}'::jsonb, 'installed', '1.0.0', '{}'::jsonb, 'builtin'),
  ('guangya', false, '{}'::jsonb, 'installed', '1.0.0', '{}'::jsonb, 'builtin'),
  ('tianyi', false, '{}'::jsonb, 'installed', '1.0.0', '{}'::jsonb, 'builtin'),
  ('pan123', false, '{}'::jsonb, 'installed', '1.0.0', '{}'::jsonb, 'builtin')
on conflict (plugin_id) do nothing;

alter table cloud_account
  add constraint cloud_account_cloud_client_fkey
  foreign key (cloud_client_id)
  references plugin_installation(plugin_id)
  on delete restrict;
