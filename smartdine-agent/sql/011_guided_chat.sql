begin;

alter table public.agent_restaurants
  add column if not exists chat_location text,
  add column if not exists chat_hours text,
  add column if not exists chat_offers text,
  add column if not exists chat_delivery_enabled boolean not null default true,
  add column if not exists chat_pickup_enabled boolean not null default false,
  add column if not exists chat_dine_in_enabled boolean not null default false;

alter table public.agent_conversations
  add column if not exists fulfillment text check (fulfillment in ('delivery', 'pickup'));

alter table public.agent_orders
  add column if not exists fulfillment text not null default 'delivery' check (fulfillment in ('delivery', 'pickup'));

alter table public.agent_messages
  add column if not exists choices jsonb;

alter table public.agent_inbound_events
  add column if not exists reply_choices jsonb;

create or replace view public.smartdine_whatsapp_staff_orders with (security_invoker = true) as
select o.id, o.order_number, o.restaurant_id as agent_restaurant_id, l.restaurant_id,
  o.customer_name, o.delivery_address, o.items, o.total_amount, o.payment_method,
  o.payment_status, o.order_status, o.receipt_storage_path, o.created_at, r.currency, o.fulfillment
from public.agent_orders o
join public.agent_staff_restaurant_links l on l.agent_restaurant_id = o.restaurant_id
join public.agent_restaurants r on r.id = o.restaurant_id
join public.agent_conversations c on c.id = o.conversation_id and c.restaurant_id = o.restaurant_id
where c.channel = 'whatsapp';

commit;
