begin;

create table public.agent_staff_restaurant_links (
  agent_restaurant_id uuid primary key references public.agent_restaurants(id),
  restaurant_id uuid not null references public.restaurants(id)
);
create index agent_staff_restaurant_links_restaurant_idx on public.agent_staff_restaurant_links(restaurant_id);
alter table public.agent_staff_restaurant_links enable row level security;
revoke all on public.agent_staff_restaurant_links from public, anon, authenticated;
grant select on public.agent_staff_restaurant_links to service_role;

create view public.smartdine_whatsapp_staff_orders with (security_invoker = true) as
select o.id, o.order_number, o.restaurant_id as agent_restaurant_id, l.restaurant_id,
  o.customer_name, o.delivery_address, o.items, o.total_amount, o.payment_method,
  o.payment_status, o.order_status, o.receipt_storage_path, o.created_at, r.currency
from public.agent_orders o
join public.agent_staff_restaurant_links l on l.agent_restaurant_id = o.restaurant_id
join public.agent_restaurants r on r.id = o.restaurant_id
join public.agent_conversations c on c.id = o.conversation_id and c.restaurant_id = o.restaurant_id
where c.channel = 'whatsapp';
revoke all on public.smartdine_whatsapp_staff_orders from public, anon, authenticated;
grant select on public.smartdine_whatsapp_staff_orders to service_role;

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
    where c.id = current_order.conversation_id and c.restaurant_id = tenant_id and c.channel = 'whatsapp'
  ) then return; end if;

  if action in ('approve', 'reject') and current_order.payment_method = 'online_transfer'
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

commit;
