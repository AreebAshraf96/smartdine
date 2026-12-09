begin;
create table public.agent_support_cases (
  id uuid primary key default gen_random_uuid(),
  case_number bigint generated always as identity unique,
  restaurant_id uuid not null references public.agent_restaurants(id),
  conversation_id uuid not null references public.agent_conversations(id),
  kind text not null check (kind in ('complaint','refund','handoff')),
  summary text not null check (length(summary) between 1 and 1000),
  order_reference text,
  status text not null default 'open' check (status in ('open','claimed','resolved')),
  claimed_by uuid references auth.users(id),
  resolution text,
  manager_alert text not null default 'pending' check (manager_alert in ('pending','sent','failed','unconfigured')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index agent_one_active_case on public.agent_support_cases(conversation_id) where status <> 'resolved';
create index agent_support_queue on public.agent_support_cases(restaurant_id,status,created_at);
alter table public.agent_support_cases enable row level security;
revoke all on public.agent_support_cases from public, anon, authenticated;
grant select, insert, update on public.agent_support_cases to service_role;
grant usage, select on sequence public.agent_support_cases_case_number_seq to service_role;

create function public.agent_open_support_case(tenant uuid, conversation uuid, category text, details text, order_ref text)
returns table(id uuid, case_number bigint, created boolean)
language plpgsql set search_path = '' as $$
declare existing public.agent_support_cases%rowtype;
begin
  perform 1 from public.agent_conversations c where c.id=conversation and c.restaurant_id=tenant for update;
  if not found then return; end if;
  select s.* into existing from public.agent_support_cases s where s.conversation_id=conversation and s.status <> 'resolved';
  if found then return query select existing.id, existing.case_number, false; return; end if;

  insert into public.agent_support_cases(restaurant_id,conversation_id,kind,summary,order_reference)
  values(tenant,conversation,category,details,order_ref) returning * into existing;
  update public.agent_conversations set status='human',updated_at=now() where agent_conversations.id=conversation;
  return query select existing.id, existing.case_number, true;
end;
$$;

create function public.agent_transition_support_case(actor uuid, target uuid, action text, outcome text)
returns table(case_number bigint, channel text, customer_ref text, restaurant_id uuid)
language plpgsql set search_path = '' as $$
declare support public.agent_support_cases%rowtype;
begin
  -- Lock the conversation first, using the same ordering as case creation.
  perform 1 from public.agent_conversations c join public.agent_support_cases s on s.conversation_id=c.id
  where s.id=target for update of c;
  select s.* into support from public.agent_support_cases s where s.id=target for update;
  if not found or not exists (
    select 1 from public.agent_staff_restaurant_links l join public.restaurant_staff staff on staff.restaurant_id=l.restaurant_id
    where l.agent_restaurant_id=support.restaurant_id and staff.user_id=actor and staff.is_active and staff.role in ('owner','manager')
  ) then return; end if;
  if action='claim' and support.status='open' then
    update public.agent_support_cases set status='claimed',claimed_by=actor where agent_support_cases.id=target;
  elsif action='resolve' and support.status='claimed' and support.claimed_by=actor
    and length(trim(outcome)) between 1 and 1000 then
    update public.agent_support_cases set status='resolved',resolution=trim(outcome),resolved_at=now()
      where agent_support_cases.id=target;
    update public.agent_conversations set status='bot',updated_at=now() where id=support.conversation_id;
  else return;
  end if;
  return query select support.case_number,c.channel,c.customer_ref,support.restaurant_id
    from public.agent_conversations c where c.id=support.conversation_id;
end;
$$;
revoke all on function public.agent_open_support_case(uuid,uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.agent_transition_support_case(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.agent_open_support_case(uuid,uuid,text,text,text) to service_role;
grant execute on function public.agent_transition_support_case(uuid,uuid,text,text) to service_role;
commit;
