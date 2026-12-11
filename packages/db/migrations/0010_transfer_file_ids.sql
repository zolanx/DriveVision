alter table transfer_task
  add column transferred_file_ids text[] not null default '{}';
