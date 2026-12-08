begin;

alter table public.agent_restaurants
  alter column bank_title drop default,
  alter column bank_title drop not null,
  alter column bank_account drop default,
  alter column bank_account drop not null,
  alter column bank_name drop default,
  alter column bank_name drop not null,
  alter column manager_phone drop default;

insert into storage.buckets (id, name, public)
values ('agent-receipts', 'agent-receipts', false)
on conflict (id) do update set public = false;

alter table public.agent_orders
  add column if not exists receipt_storage_path text;

alter table public.agent_inbound_events
  add column if not exists claim_token uuid,
  add column if not exists reply_text text;

commit;
