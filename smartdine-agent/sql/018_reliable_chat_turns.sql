begin;

create table public.agent_chat_turns (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  message_key text not null,
  lease uuid,
  lease_until timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  response jsonb,
  unique(conversation_id, message_key)
);
create index agent_chat_turn_waiting on public.agent_chat_turns(conversation_id,id) where response is null;
alter table public.agent_chat_turns enable row level security;
revoke all on public.agent_chat_turns from public, anon, authenticated;
grant select, update(lease, lease_until) on public.agent_chat_turns to service_role;
alter table public.agent_orders add column if not exists originating_turn bigint unique;

create function public.claim_agent_turn(chat uuid, message_key_arg text, worker uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  turn public.agent_chat_turns%rowtype;
begin
  perform 1 from public.agent_conversations where id=chat for update;
  if not found then raise exception 'Unknown conversation'; end if;
  insert into public.agent_chat_turns(conversation_id,message_key) values(chat,message_key_arg)
    on conflict do nothing;
  select * into strict turn from public.agent_chat_turns
    where conversation_id=chat and message_key=message_key_arg;
  if turn.response is not null then return jsonb_build_object('cached',turn.response); end if;
  if (turn.lease_until > clock_timestamp() and turn.lease <> worker) or exists (
    select 1 from public.agent_chat_turns q where q.conversation_id=chat and q.id < turn.id
      and q.response is null and (q.lease_until > clock_timestamp() or (q.lease_until is null and q.created_at > clock_timestamp() - interval '4 minutes'))
  ) then return null; end if;
  -- Fence a delayed retry against an active newer worker too.
  if exists (select 1 from public.agent_chat_turns q where q.conversation_id=chat and q.id <> turn.id
    and q.response is null and q.lease_until > clock_timestamp()) then return null; end if;
  update public.agent_chat_turns set lease=worker, lease_until=clock_timestamp()+interval '4 minutes'
    where id=turn.id;
  return jsonb_build_object('id',turn.id);
end;
$$;

-- Reserve only a display number. All customer-visible changes commit together.
create function public.reserve_chat_order_number() returns integer
language sql security definer set search_path = '' as $$
  select nextval(pg_get_serial_sequence('public.agent_orders','order_number'))::integer;
$$;

create function public.finish_agent_turn(chat uuid, turn_id bigint, worker uuid, changes jsonb, result jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  customer public.agent_conversations%rowtype;
  purchase jsonb := changes->'order';
  review jsonb;
  line jsonb;
begin
  select * into strict customer from public.agent_conversations where id=chat for update;
  perform 1 from public.agent_chat_turns where id=turn_id and conversation_id=chat
    and lease=worker and response is null for update;
  if not found then raise exception 'Chat lease lost'; end if;
  if changes ? 'fulfillment' then
    update public.agent_conversations set fulfillment=changes->>'fulfillment' where id=chat;
  end if;
  if purchase is not null then
    if customer.status='human' or jsonb_array_length(purchase->'items') < 1 then raise exception 'Checkout unavailable'; end if;
    if purchase->>'confirmation' is not null then
      review := customer.guided_checkout;
      if review->>'step' is distinct from 'review'
        or review->>'confirmation' is distinct from purchase->>'confirmation'
        or review->'items' is distinct from purchase->'items'
        or review->'total' is distinct from purchase->'total_amount'
        or review->>'mode' is distinct from purchase->>'fulfillment'
        or review->>'address' is distinct from purchase->>'delivery_address'
        or review->>'payment' is distinct from purchase->>'payment_method'
        or not exists (select 1 from public.agent_drafts d where d.conversation_id=chat and d.status='draft' and d.items=review->'items' for update)
        then raise exception 'Review changed'; end if;
    end if;
    insert into public.agent_orders(restaurant_id,conversation_id,customer_ref,order_number,customer_name,customer_phone,
      delivery_address,fulfillment,items,subtotal,delivery_fee,total_amount,payment_method,payment_status,order_status,
      guided_confirmation,originating_turn)
    values(customer.restaurant_id,chat,customer.customer_ref,(purchase->>'order_number')::integer,
      purchase->>'customer_name',purchase->>'customer_phone',purchase->>'delivery_address',purchase->>'fulfillment',
      purchase->'items',(purchase->>'subtotal')::numeric,(purchase->>'delivery_fee')::numeric,
      (purchase->>'total_amount')::numeric,purchase->>'payment_method',purchase->>'payment_status','received',
      (purchase->>'confirmation')::uuid,turn_id);
    update public.agent_conversations set guided_checkout=null,updated_at=now() where id=chat;
  elsif changes ? 'guide' then
    update public.agent_conversations set guided_checkout=nullif(changes->'guide','null'::jsonb),updated_at=now() where id=chat;
  end if;
  if changes ? 'draft' or purchase is not null then
    insert into public.agent_drafts(conversation_id,items,status,updated_at)
      values(chat,case when purchase is not null then '[]'::jsonb else changes->'draft'->'items' end,
        case when purchase is not null then 'draft' else changes->'draft'->>'status' end,now())
      on conflict(conversation_id) do update set items=excluded.items,status=excluded.status,updated_at=excluded.updated_at;
  end if;
  for line in select value from jsonb_array_elements(changes->'messages') loop
    insert into public.agent_messages(conversation_id,role,body,created_at,choices)
      values(chat,line->>'role',line->>'body',(line->>'created_at')::timestamptz,nullif(line->'choices','null'::jsonb));
  end loop;
  update public.agent_chat_turns set response=result,lease=null,lease_until=null where id=turn_id;
end;
$$;

-- A project-wide schedule spaces requests across chats and application processes.
create table public.agent_ai_slots (singleton boolean primary key check (singleton), next_call timestamptz not null);
alter table public.agent_ai_slots enable row level security;
revoke all on public.agent_ai_slots from public, anon, authenticated;
create function public.schedule_agent_ai_call(spacing_ms integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  slot timestamptz;
  spacing interval := make_interval(secs => greatest(500,least(spacing_ms,60000)) / 1000.0);
begin
  insert into public.agent_ai_slots as q values(true,clock_timestamp()+spacing)
    on conflict(singleton) do update set next_call=greatest(clock_timestamp(),q.next_call)+spacing
    where q.next_call <= clock_timestamp() + interval '110 seconds'
    returning next_call-spacing into slot;
  if not found then return -1; end if;
  return greatest(0,ceil(extract(epoch from (slot-clock_timestamp()))*1000))::integer;
end;
$$;

revoke all on function public.claim_agent_turn(uuid,text,uuid),public.reserve_chat_order_number(),
  public.finish_agent_turn(uuid,bigint,uuid,jsonb,jsonb),public.schedule_agent_ai_call(integer) from public,anon,authenticated;
grant execute on function public.claim_agent_turn(uuid,text,uuid),public.reserve_chat_order_number(),
  public.finish_agent_turn(uuid,bigint,uuid,jsonb,jsonb),public.schedule_agent_ai_call(integer) to service_role;

-- Daily, monthly and off-topic limits remain active. Each conversation is serialized by its turn queue.
create or replace function public.agent_check_ai_turn(tenant uuid, conversation uuid, off_topic boolean)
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

  if limits.turn_day = utc_day and limits.turn_count >= 60 then return 'daily_limit'; end if;
  update public.agent_ai_conversation_limits set last_ai_turn=current_time_at,
    turn_day=utc_day, turn_count=case when limits.turn_day=utc_day then limits.turn_count+1 else 1 end
  where conversation_id=conversation;
  return 'allowed';
end;
$$;

commit;
