alter table subscription
  add column drive_order jsonb;

alter table subscription
  add constraint subscription_drive_order_object_check
  check (drive_order is null or jsonb_typeof(drive_order) = 'object');
