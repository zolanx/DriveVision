alter table provider_file
  add column strm_state text not null default 'pending'
    check (strm_state in ('pending', 'generated', 'failed')),
  add column strm_path text,
  add column strm_generated_at timestamptz,
  add column strm_error text;

create index provider_file_strm_state_idx
  on provider_file (strm_state)
  where state = 'present';
