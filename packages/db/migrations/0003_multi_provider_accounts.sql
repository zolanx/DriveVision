alter table provider_account
  drop constraint if exists provider_account_credential_type_check;

alter table provider_account
  add constraint provider_account_credential_type_check
  check (credential_type in ('cookie', 'token', 'sson'));

create index if not exists provider_account_provider_status_idx
  on provider_account (provider, status);

alter table candidate
  drop constraint if exists candidate_provider_check;

alter table candidate
  add constraint candidate_provider_check
  check (provider in ('pan115', 'quark', 'uc', 'guangya', 'tianyi', 'pan123'));
