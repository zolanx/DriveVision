alter table inspection_task
  drop constraint if exists inspection_task_subscription_id_fkey;

alter table inspection_task
  add constraint inspection_task_subscription_id_fkey
  foreign key (subscription_id) references subscription(id) on delete cascade;

create index if not exists inspection_task_subscription_idx
  on inspection_task (subscription_id);
