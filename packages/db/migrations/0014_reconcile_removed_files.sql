alter table reconcile_task
  add column removed_files integer not null default 0 check (removed_files >= 0);
