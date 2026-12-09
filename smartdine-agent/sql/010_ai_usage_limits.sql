begin;
alter table public.agent_restaurants add column ai_monthly_call_limit integer not null default 3000
  check (ai_monthly_call_limit between 0 and 1000000);

create table public.agent_ai_monthly_usage (
  restaurant_id uuid not null references public.agent_restaurants(id) on delete cascade,
  billing_month date not null,
  calls integer not null check (calls >= 0),
  primary key (restaurant_id, billing_month)
);

create table public.agent_ai_conversation_limits (
  conversation_id uuid primary key references public.agent_conversations(id) on delete cascade,
  last_ai_turn timestamptz,
  turn_day date,
  turn_count integer not null default 0,
  off_topic_since timestamptz,
  off_topic_count integer not null default 0,
  paused_until timestamptz
);

alter table public.agent_ai_monthly_usage enable row level security;
alter table public.agent_ai_conversation_limits enable row level security;
revoke all on public.agent_ai_monthly_usage, public.agent_ai_conversation_limits from public, anon, authenticated;
grant select, insert, update on public.agent_ai_monthly_usage, public.agent_ai_conversation_limits to service_role;

create function public.agent_check_ai_turn(tenant uuid, conversation uuid, off_topic boolean)
returns text language plpgsql set search_path = '' as $$
declare
  current_time_at timestamptz := now();
  limits public.agent_ai_conversation_limits%rowtype;
  strikes integer;
  utc_day date := (current_time_at at time zone 'UTC')::date;
begin
  if not exists (select 1 from public.agent_conversations c where c.id=conversation and c.restaurant_id=tenant) then
    return 'unavailable';
  end if;
  insert into public.agent_ai_conversation_limits(conversation_id) values(conversation) on conflict do nothing;
  select * into strict limits from public.agent_ai_conversation_limits s where s.conversation_id=conversation for update;
  if limits.paused_until > current_time_at then return 'paused'; end if;

  if off_topic then
    strikes := case when limits.off_topic_since > current_time_at - interval '10 minutes' then limits.off_topic_count + 1 else 1 end;
    update public.agent_ai_conversation_limits set
      off_topic_since=case when strikes=1 then current_time_at else off_topic_since end,
      off_topic_count=strikes,
      paused_until=case when strikes>=3 then current_time_at + interval '15 minutes' else null end
    where conversation_id=conversation;
    return case when strikes>=3 then 'paused' else 'redirect' end;
  end if;

  if limits.last_ai_turn > current_time_at - interval '3 seconds' then return 'cooldown'; end if;
  if limits.turn_day = utc_day and limits.turn_count >= 60 then return 'daily_limit'; end if;
  update public.agent_ai_conversation_limits set last_ai_turn=current_time_at,
    turn_day=utc_day, turn_count=case when limits.turn_day=utc_day then limits.turn_count+1 else 1 end
  where conversation_id=conversation;
  return 'allowed';
end;
$$;

create function public.agent_reserve_ai_call(tenant uuid)
returns boolean language plpgsql set search_path = '' as $$
declare
  budget integer;
  month_start date := date_trunc('month', now() at time zone 'UTC')::date;
begin
  select ai_monthly_call_limit into budget from public.agent_restaurants where id=tenant and is_active;
  if not found or budget = 0 then return false; end if;
  insert into public.agent_ai_monthly_usage as usage(restaurant_id,billing_month,calls)
  values(tenant,month_start,1)
  on conflict (restaurant_id,billing_month) do update set calls=usage.calls+1 where usage.calls<budget;
  return found;
end;
$$;

revoke all on function public.agent_check_ai_turn(uuid,uuid,boolean) from public, anon, authenticated;
revoke all on function public.agent_reserve_ai_call(uuid) from public, anon, authenticated;
grant execute on function public.agent_check_ai_turn(uuid,uuid,boolean) to service_role;
grant execute on function public.agent_reserve_ai_call(uuid) to service_role;
commit;
