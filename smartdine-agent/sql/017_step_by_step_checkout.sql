begin;

alter table public.agent_conversations add column if not exists guided_checkout jsonb;
alter table public.agent_orders add column if not exists guided_confirmation uuid unique;

create or replace function public.place_agent_guided_order(
  target_conversation uuid, tenant uuid, confirmation uuid, expected_items jsonb,
  address text, mode text, payment text, food_total numeric, delivery numeric
)
returns integer
language plpgsql set search_path = ''
as $$
declare
  customer text;
  checkout jsonb;
  existing_number integer;
  saved_number integer;
begin
  select c.customer_ref, c.guided_checkout into customer, checkout
  from public.agent_conversations c
  where c.id = target_conversation and c.restaurant_id = tenant and c.status <> 'human'
  for update;
  if not found then return null; end if;

  select o.order_number into existing_number from public.agent_orders o
  where o.guided_confirmation = confirmation and o.conversation_id = target_conversation
    and o.restaurant_id = tenant;
  if found then return existing_number; end if;

  if checkout->>'step' is distinct from 'review'
    or checkout->>'confirmation' is distinct from confirmation::text
    or checkout->>'mode' is distinct from mode
    or checkout->>'payment' is distinct from payment
    or checkout->'items' is distinct from expected_items
    or checkout->'total' is distinct from to_jsonb(food_total + delivery)
    or checkout->>'address' is distinct from address then return null; end if;

  perform 1 from public.agent_drafts d
  where d.conversation_id = target_conversation and d.status = 'draft'
    and d.items = expected_items and jsonb_array_length(d.items) > 0
  for update;
  if not found then return null; end if;

  insert into public.agent_orders (
    restaurant_id, conversation_id, customer_ref, customer_phone, delivery_address, fulfillment, items,
    subtotal, delivery_fee, total_amount, payment_method, payment_status, order_status, guided_confirmation
  ) values (
    tenant, target_conversation, customer, customer, address, mode, expected_items, food_total, delivery,
    food_total + delivery, payment, case when payment = 'cod' then 'cod_pending' else 'pending_transfer' end,
    'received', confirmation
  ) returning order_number into saved_number;

  update public.agent_drafts set items = '[]'::jsonb, updated_at = now()
  where conversation_id = target_conversation;
  update public.agent_conversations set guided_checkout = null, updated_at = now()
  where id = target_conversation;
  return saved_number;
end;
$$;

revoke all on function public.place_agent_guided_order(uuid, uuid, uuid, jsonb, text, text, text, numeric, numeric) from public, anon, authenticated;
grant execute on function public.place_agent_guided_order(uuid, uuid, uuid, jsonb, text, text, text, numeric, numeric) to service_role;

commit;
