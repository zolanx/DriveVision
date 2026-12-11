alter table subscription
  add column completion_mode text not null default 'automatic'
  check (completion_mode in ('automatic', 'manual'));
