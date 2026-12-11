alter table subscription
  add column if not exists subscriber_source text,
  add column if not exists subscriber_name text;

update subscription s
set subscriber_source = 'douban-wish',
    subscriber_name = nullif(btrim(coalesce(r.user_name, r.user_id)), '')
from douban_wish_record r
where r.subscription_id = s.id
  and r.status = 'subscribed'
  and s.subscriber_source is null;

update subscription
set subscriber_source = 'system'
where subscriber_source is null;

alter table subscription
  alter column subscriber_source set not null,
  add constraint subscription_subscriber_source_check
    check (subscriber_source ~ '^[a-z][a-z0-9_-]{0,63}$'),
  add constraint subscription_subscriber_name_check
    check (subscriber_name is null or btrim(subscriber_name) <> ''),
  add constraint subscription_subscriber_non_system_name_check
    check (
      subscriber_source = 'system'
      or btrim(coalesce(subscriber_name, '')) <> ''
    );
