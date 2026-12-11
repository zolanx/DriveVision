alter table media_item
  alter column metadata_source drop default;

alter table subscription
  alter column metadata_source drop default;

alter table episode
  alter column metadata_source drop default;

alter table coverage_record
  alter column metadata_source drop default;

alter table organize_task
  alter column metadata_source drop default;

alter table reconcile_task
  alter column metadata_source drop default;
