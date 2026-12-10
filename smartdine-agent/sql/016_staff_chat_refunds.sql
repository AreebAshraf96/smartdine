begin;

create or replace function public.record_chat_order_refund(
  target_order uuid, actor uuid, refund_reason text, funds_returned boolean
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  target record;
begin
  if refund_reason is null or char_length(btrim(refund_reason)) not between 1 and 200 then
    return 'invalid_reason';
  end if;

  select o.id, o.total_amount, o.payment_method, o.payment_status, o.order_status,
    l.restaurant_id, c.channel, r.currency
  into target
  from public.agent_orders o
  join public.agent_staff_restaurant_links l on l.agent_restaurant_id = o.restaurant_id
  join public.agent_restaurants r on r.id = o.restaurant_id
  join public.agent_conversations c on c.id = o.conversation_id and c.restaurant_id = o.restaurant_id
  where o.id = target_order and c.channel in ('web', 'whatsapp')
    and exists (
      select 1 from public.restaurant_staff s
      where s.restaurant_id = l.restaurant_id and s.user_id = actor and s.is_active
        and s.role in ('manager', 'owner')
    )
  for update of o;
  if not found then return 'not_found'; end if;
  if exists (select 1 from public.order_refunds f where f.payment_id = target.id) then
    return 'already_refunded';
  end if;
  if target.order_status = 'dispatched' then return 'in_transit'; end if;
  if target.total_amount <= 0 or not (
      (target.payment_method = 'online_transfer' and target.payment_status in ('verified', 'paid'))
      or (target.payment_method = 'cod' and target.payment_status = 'paid')
  ) then return 'unpaid'; end if;
  if target.channel = 'whatsapp' and funds_returned is distinct from true then
    return 'confirmation_required';
  end if;

  insert into public.order_refunds (
    payment_id, order_id, restaurant_id, amount, currency, method, provider, reason, refunded_by
  ) values (
    target.id, target.id, target.restaurant_id, target.total_amount, target.currency,
    case when target.payment_method = 'cod' then 'pay_waiter' else 'bank_transfer' end,
    case when target.channel = 'web' then 'chat_demo' else 'whatsapp' end,
    btrim(refund_reason), actor
  );

  if target.order_status in ('received', 'preparing') then
    update public.agent_orders set order_status = 'cancelled', updated_at = now() where id = target.id;
  end if;
  return 'recorded';
end;
$$;
revoke all on function public.record_chat_order_refund(uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.record_chat_order_refund(uuid, uuid, text, boolean) to service_role;

create or replace function public.smartdine_reconciliation_totals(target_restaurant uuid, target_currency text, starts_at timestamptz, ends_at timestamptz)
returns table(expected_cash numeric, expected_card numeric, simulated_card numeric)
language sql stable set search_path = '' as $$
  with movements as (
    select p.method::text as method, p.provider::text as provider, p.total_amount::numeric as amount
    from public.order_payment_choices p
    where p.restaurant_id = target_restaurant and p.currency::text = target_currency and p.status = 'paid'
      and p.paid_at >= starts_at and p.paid_at < ends_at
    union all
    select s.method, 'whatsapp', s.total_amount
    from public.smartdine_chat_sales s
    where s.restaurant_id = target_restaurant and s.currency = target_currency and s.channel = 'whatsapp'
      and s.method = 'pay_waiter' and s.paid_at >= starts_at and s.paid_at < ends_at
    union all
    select f.method, f.provider, -f.amount
    from public.order_refunds f
    where f.restaurant_id = target_restaurant and f.currency = target_currency
      and f.provider is distinct from 'chat_demo'
      and f.refunded_at >= starts_at and f.refunded_at < ends_at
  )
  select
    coalesce(sum(amount) filter (where method = 'pay_waiter'), 0),
    coalesce(sum(amount) filter (where method = 'card' and provider is distinct from 'demo' and provider is distinct from 'stripe_test'), 0),
    coalesce(sum(amount) filter (where method = 'card' and provider in ('demo','stripe_test')), 0)
  from movements;
$$;
revoke all on function public.smartdine_reconciliation_totals(uuid, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.smartdine_reconciliation_totals(uuid, text, timestamptz, timestamptz) to service_role;

commit;
