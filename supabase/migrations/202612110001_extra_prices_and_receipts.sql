begin;

grant update(price) on public.menu_item_options to service_role;

create or replace function public.place_customized_pending_order(
  p_qr_id uuid, p_idempotency_key uuid, p_items jsonb, p_instructions text
) returns jsonb language plpgsql set search_path = pg_catalog, public as $$
declare
  result jsonb;
  placed_order_id uuid;
  tenant uuid;
  line jsonb;
  option_ids uuid[];
  amount numeric;
  labels text;
  affected integer;
  added_total numeric := 0;
begin
  result := to_jsonb(public.place_pending_order(p_qr_id, p_idempotency_key,
    (select jsonb_agg(jsonb_build_object('id', value->'id', 'quantity', value->'quantity'))
      from jsonb_array_elements(p_items)), p_instructions));
  if coalesce((result->>'replayed')::boolean, false) then return result; end if;
  placed_order_id := (result->>'orderId')::uuid;
  select o.restaurant_id into strict tenant from public.orders o where o.id = placed_order_id and o.status = 'pending_approval';
  for line in select value from jsonb_array_elements(p_items) loop
    select array_agg(value::uuid) into option_ids from jsonb_array_elements_text(coalesce(line->'optionIds', '[]'::jsonb));
    if option_ids is null then continue; end if;
    select count(*), coalesce(sum(x.price),0), string_agg(x.label || case when x.price > 0 then ' (+' || x.price::text || ' each)' else '' end, ', ' order by x.label)
      into affected, amount, labels
    from public.menu_item_options x join public.menu_items m on m.id=x.menu_item_id
    where x.id = any(option_ids) and m.id=(line->>'id')::uuid and m.restaurant_id=tenant;
    if affected <> cardinality(option_ids) or (
      exists (select 1 from public.menu_item_options where id=any(option_ids) and lower(label)='extra cheese')
      and exists (select 1 from public.menu_item_options where id=any(option_ids) and lower(label)='no cheese')
    ) then raise exception 'INVALID_MENU_OPTIONS'; end if;
    update public.order_items
      set unit_price = unit_price + amount,
          special_instructions = concat_ws('; ', nullif(special_instructions, ''), labels)
      where order_id=placed_order_id and menu_item_id=(line->>'id')::uuid;
    get diagnostics affected = row_count;
    if affected <> 1 then raise exception 'INVALID_CUSTOMIZED_ORDER_LINE'; end if;
    added_total := added_total + amount * (line->>'quantity')::integer;
  end loop;
  update public.orders set total_amount = total_amount + added_total where id = placed_order_id;
  return result;
end;
$$;
revoke all on function public.place_customized_pending_order(uuid,uuid,jsonb,text) from public, anon, authenticated;
grant execute on function public.place_customized_pending_order(uuid,uuid,jsonb,text) to service_role;


create or replace function public.capture_smartdine_receipt(target_payment_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.order_receipts (
    payment_id, order_id, restaurant_id, restaurant_name, table_number,
    method, provider, currency, subtotal, tip_amount, total_amount, items, paid_at, expires_at
  )
  select
    p.id, p.order_id, p.restaurant_id, r.name, t.table_number::text,
    p.method, p.provider, p.currency, p.subtotal, p.tip_amount, p.total_amount,
    coalesce(lines.items, '[]'::jsonb), payment_time.paid_at,
    payment_time.paid_at + interval '168 hours'
  from public.order_payment_choices p
  join public.orders o on o.id = p.order_id and o.restaurant_id = p.restaurant_id
  join public.restaurants r on r.id = p.restaurant_id
  left join public.table_sessions s on s.id = o.table_session_id
  left join public.restaurant_tables t on t.id = s.table_id and t.restaurant_id = p.restaurant_id
  cross join lateral (select coalesce(p.paid_at, p.updated_at, p.created_at) as paid_at) payment_time
  left join lateral (
    select jsonb_agg(
      jsonb_build_object('name', i.item_name, 'quantity', i.quantity, 'unit_price', i.unit_price,
        'special_instructions', nullif(i.special_instructions, ''))
      order by i.created_at, i.id
    ) as items
    from public.order_items i
    where i.order_id = p.order_id
  ) lines on true
  where p.id = target_payment_id
    and p.status = 'paid'
    and payment_time.paid_at + interval '168 hours' > now()
  on conflict (payment_id) do nothing;
$$;

revoke all on function public.capture_smartdine_receipt(uuid) from public, anon, authenticated, service_role;


-- Keep archived amounts, names, quantities, and the original expiration date.
update public.order_receipts r set items=(
  select jsonb_agg(entry.item || jsonb_build_object('special_instructions', line.special_instructions) order by entry.position)
  from jsonb_array_elements(r.items) with ordinality as entry(item,position)
  left join (
    select i.item_name, i.quantity, i.unit_price, i.special_instructions,
      row_number() over (order by i.created_at, i.id) as position
    from public.order_items i where i.order_id=r.order_id
  ) line on line.position=entry.position and line.item_name=entry.item->>'name'
    and line.quantity=(entry.item->>'quantity')::integer and line.unit_price=(entry.item->>'unit_price')::numeric
)
where r.expires_at > now() and jsonb_array_length(r.items)>0
  and exists (select 1 from public.order_items i where i.order_id=r.order_id and nullif(i.special_instructions,'') is not null)
  and coalesce(r.provider,'') not in ('whatsapp','chat_demo');
commit;
