alter table inspection_run drop constraint if exists inspection_run_status_check;
alter table inspection_run add constraint inspection_run_status_check
  check (status in ('queued', 'running', 'succeeded', 'partial_failed', 'failed', 'cancelled'));

alter table inspection_task drop constraint if exists inspection_task_status_check;
alter table inspection_task add constraint inspection_task_status_check
  check (status in ('pending', 'running', 'retry_wait', 'succeeded', 'skipped', 'failed', 'cancelled'));

alter table transfer_task drop constraint if exists transfer_task_status_check;
alter table transfer_task add constraint transfer_task_status_check
  check (status in ('pending', 'transferring', 'verifying', 'retry_wait', 'succeeded', 'failed', 'cancelled'));

alter table organize_task drop constraint if exists organize_task_status_check;
alter table organize_task add constraint organize_task_status_check
  check (status in ('running', 'succeeded', 'partial_failed', 'failed', 'cancelled'));
