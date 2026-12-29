begin;

grant update(price) on public.agent_menu_item_options to service_role;

create or replace view public.smartdine_pending_chat_transfers with (security_invoker = true) as
select o.id, o.order_number, o.restaurant_id as agent_restaurant_id, l.restaurant_id,
  o.customer_name, o.total_amount, o.receipt_storage_path, o.updated_at, r.currency, c.channel, o.items, o.delivery_address, o.delivery_fee, o.subtotal,
  coalesce(to_jsonb(o)->>'fulfillment', 'delivery') as fulfillment
from public.agent_orders o
join public.agent_staff_restaurant_links l on l.agent_restaurant_id = o.restaurant_id
join public.agent_restaurants r on r.id = o.restaurant_id
join public.agent_conversations c on c.id = o.conversation_id and c.restaurant_id = o.restaurant_id
where c.channel in ('web', 'whatsapp') and o.payment_method = 'online_transfer'
  and o.payment_status = 'verification_pending' and o.order_status = 'received';

revoke all on public.smartdine_pending_chat_transfers from public, anon, authenticated;
grant select on public.smartdine_pending_chat_transfers to service_role;

create table public.agent_notification_queue (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.agent_orders(id) on delete cascade,
  event text not null check (event in ('manager_cod','cancelled','refunded')),
  attempts integer not null default 0,
  retry_at timestamptz not null default now(),
  claim uuid,
  sent_at timestamptz,
  unique(order_id,event)
);
alter table public.agent_notification_queue enable row level security;
revoke all on public.agent_notification_queue from public,anon,authenticated;
grant select,update on public.agent_notification_queue to service_role;
create index agent_pending_notifications on public.agent_notification_queue(retry_at) where sent_at is null;

create function public.queue_agent_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  kind text;
begin
  if tg_table_name='order_refunds' then
    if new.provider is distinct from 'whatsapp' then return null; end if;
    target := new.order_id;
    kind := 'refunded';
  elsif tg_op='INSERT' then
    if new.payment_method <> 'cod' then return null; end if;
    target := new.id;
    kind := 'manager_cod';
  else
    if new.order_status <> 'cancelled' or old.order_status='cancelled'
      or exists (select 1 from public.order_refunds f where f.payment_id=new.id) then return null; end if;
    target := new.id;
    kind := 'cancelled';
  end if;
  insert into public.agent_notification_queue(order_id,event)
    select o.id,kind from public.agent_orders o join public.agent_conversations c
      on c.id=o.conversation_id and c.restaurant_id=o.restaurant_id
    where o.id=target and c.channel='whatsapp'
    on conflict do nothing;
  return null;
end;
$$;
revoke all on function public.queue_agent_notification() from public,anon,authenticated;
create trigger chat_order_alert after insert or update of order_status on public.agent_orders
  for each row execute function public.queue_agent_notification();
create trigger chat_refund_alert after insert on public.order_refunds
  for each row execute function public.queue_agent_notification();

create function public.claim_chat_notification(tenant uuid, worker uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job public.agent_notification_queue%rowtype;
  payload jsonb;
begin
  select q.* into job from public.agent_notification_queue q
    join public.agent_orders o on o.id=q.order_id
    where o.restaurant_id=tenant and q.sent_at is null and q.retry_at <= now()
    order by q.retry_at,q.id limit 1 for update of q skip locked;
  if not found then return null; end if;
  update public.agent_notification_queue set claim=worker,attempts=attempts+1,
    retry_at=now()+interval '2 minutes' where id=job.id;
  select jsonb_build_object('id',job.id,'event',job.event,'attempts',job.attempts+1,
    'number',o.order_number,'to',case when job.event='manager_cod' then r.manager_phone else c.customer_ref end,
    'currency',r.currency,'amount',o.total_amount,'lines',o.items,'customer',o.customer_name,
    'phone',o.customer_phone,'fulfillment',o.fulfillment,'address',o.delivery_address,
    'status',o.order_status)
    into payload from public.agent_orders o
    join public.agent_conversations c on c.id=o.conversation_id and c.restaurant_id=o.restaurant_id
    join public.agent_restaurants r on r.id=o.restaurant_id
    where o.id=job.order_id and o.restaurant_id=tenant and c.channel='whatsapp';
  return payload;
end;
$$;
revoke all on function public.claim_chat_notification(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_chat_notification(uuid,uuid) to service_role;

-- Reuse the existing fulfillment lock and active restaurant membership checks.
create or replace function public.agent_update_managed_order(
  tenant_id uuid, manager_id uuid, target_order uuid, action text
)
returns table(order_number integer, customer_ref text, channel text)
language plpgsql set search_path = '' as $$
declare
  current_order public.agent_orders%rowtype;
  agent_manager boolean;
begin
  select exists (
    select 1 from public.agent_restaurant_managers m where m.restaurant_id = tenant_id and m.user_id = manager_id
  ) into agent_manager;
  if not agent_manager and not exists (
    select 1 from public.agent_staff_restaurant_links l
    join public.restaurant_staff s on s.restaurant_id = l.restaurant_id
    where l.agent_restaurant_id = tenant_id and s.user_id = manager_id and s.is_active
      and s.role in ('owner', 'manager')
  ) then return; end if;

  select o.* into current_order from public.agent_orders o
  where o.id = target_order and o.restaurant_id = tenant_id for update;
  if not found then return; end if;
  if not agent_manager and not exists (
    select 1 from public.agent_conversations c
    where c.id = current_order.conversation_id and c.restaurant_id = tenant_id and c.channel in ('whatsapp', 'web')
  ) then return; end if;

  if action = 'cancel' and current_order.order_status in ('received','preparing')
    and ((current_order.payment_method='cod' and current_order.payment_status='cod_pending')
      or (current_order.payment_method='online_transfer' and current_order.payment_status='pending_transfer')) then
    update public.agent_orders set order_status='cancelled',updated_at=now() where id=target_order;
  elsif action in ('approve', 'reject') and current_order.payment_method = 'online_transfer'
    and current_order.payment_status = 'verification_pending' and current_order.order_status = 'received' then
    update public.agent_orders set
      payment_status = case action when 'approve' then 'verified' else 'pending_transfer' end,
      receipt_storage_path = case action when 'reject' then null else receipt_storage_path end,
      receipt_image_url = case action when 'reject' then null else receipt_image_url end,
      updated_at = now()
    where id = target_order;
  elsif action = 'dispatch' and current_order.order_status in ('received', 'preparing')
    and (current_order.payment_status in ('verified', 'paid')
      or (current_order.payment_method = 'cod' and current_order.payment_status = 'cod_pending')) then
    update public.agent_orders set order_status = 'dispatched', updated_at = now() where id = target_order;
  elsif action = 'deliver' and current_order.order_status = 'dispatched' then
    update public.agent_orders set order_status = 'delivered',
      payment_status = case when payment_status = 'cod_pending' then 'paid' else payment_status end,
      updated_at = now() where id = target_order;
  else return;
  end if;

  return query select current_order.order_number, current_order.customer_ref, c.channel
    from public.agent_conversations c where c.id = current_order.conversation_id and c.restaurant_id = tenant_id;
end;
$$;

revoke all on function public.agent_update_managed_order(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.agent_update_managed_order(uuid, uuid, uuid, text) to service_role;

commit;
