alter table inspection_run
  add column scope text not null default 'all'
  check (scope in ('all', 'target'));
