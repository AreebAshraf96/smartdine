begin;

alter table public.agent_orders add column if not exists paid_at timestamptz;

create or replace function public.stamp_agent_payment()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.payment_status in ('verified', 'paid') and new.paid_at is null then
    new.paid_at := now();
  end if;
  return new;
end;
$$;

update public.agent_orders
set paid_at = updated_at
where paid_at is null and payment_status in ('verified', 'paid');

drop trigger if exists stamp_agent_payment on public.agent_orders;
create trigger stamp_agent_payment
before insert or update of payment_status on public.agent_orders
for each row execute function public.stamp_agent_payment();

alter table public.order_receipts
  add column if not exists chat_order_number integer,
  add column if not exists delivery_fee numeric not null default 0;

create or replace view public.smartdine_chat_sales with (security_invoker = true) as
select o.id, l.restaurant_id, o.order_number, c.channel, r.name as restaurant_name,
  r.currency, o.order_status, o.items, o.subtotal, o.delivery_fee, o.total_amount,
  case when o.payment_method = 'cod' then 'pay_waiter' else 'bank_transfer' end as method,
  o.created_at, o.paid_at
from public.agent_orders o
join public.agent_staff_restaurant_links l on l.agent_restaurant_id = o.restaurant_id
join public.agent_restaurants r on r.id = o.restaurant_id
join public.agent_conversations c on c.id = o.conversation_id and c.restaurant_id = o.restaurant_id
where c.channel in ('web', 'whatsapp') and o.paid_at is not null
  and ((o.payment_method = 'online_transfer' and o.payment_status in ('verified', 'paid'))
    or (o.payment_method = 'cod' and o.payment_status = 'paid'));

revoke all on public.smartdine_chat_sales from public, anon, authenticated;
grant select on public.smartdine_chat_sales to service_role;

create or replace function public.capture_chat_order_receipt(target_order uuid)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.order_receipts (
    payment_id, order_id, restaurant_id, restaurant_name, chat_order_number, method,
    provider, currency, subtotal, tip_amount, delivery_fee, total_amount, items, paid_at, expires_at
  )
  select id, id, restaurant_id, restaurant_name, order_number, method,
    case when channel = 'web' then 'chat_demo' else 'whatsapp' end,
    currency, subtotal, 0, delivery_fee, total_amount, items, paid_at, paid_at + interval '168 hours'
  from public.smartdine_chat_sales
  where id = target_order and paid_at + interval '168 hours' > now()
  on conflict (payment_id) do nothing;
$$;
revoke all on function public.capture_chat_order_receipt(uuid) from public, anon, authenticated, service_role;

create or replace function public.capture_chat_receipt_on_payment()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.capture_chat_order_receipt(new.id);
  return null;
end;
$$;
revoke all on function public.capture_chat_receipt_on_payment() from public, anon, authenticated, service_role;

drop trigger if exists capture_chat_receipt_on_payment on public.agent_orders;
create constraint trigger capture_chat_receipt_on_payment
after insert or update of payment_status on public.agent_orders
deferrable initially deferred
for each row when (new.payment_status in ('verified', 'paid'))
execute function public.capture_chat_receipt_on_payment();

select public.capture_chat_order_receipt(id)
from public.smartdine_chat_sales
where paid_at + interval '168 hours' > now();

commit;
