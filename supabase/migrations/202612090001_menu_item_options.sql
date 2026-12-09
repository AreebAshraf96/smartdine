begin;

create table public.menu_item_options (
  id uuid primary key default gen_random_uuid(),
  menu_item_id uuid not null references public.menu_items(id) on delete cascade,
  label text not null check (length(trim(label)) between 1 and 60),
  kind text not null check (kind in ('extra','remove')),
  price numeric(12,2) not null check (price >= 0 and (kind = 'extra' or price = 0)),
  unique (menu_item_id, label)
);
alter table public.menu_item_options enable row level security;
revoke all on public.menu_item_options from public, anon, authenticated;
grant select on public.menu_item_options to anon, authenticated, service_role;
create policy "Read options for visible dishes" on public.menu_item_options for select
  using (exists (select 1 from public.menu_items m where m.id = menu_item_id));

insert into public.menu_item_options (menu_item_id, label, kind, price)
select m.id, o.label, o.kind, o.price
from public.menu_items m join public.restaurants r on r.id = m.restaurant_id
cross join (values
  ('%burger%', 'Extra cheese', 'extra', 80),
  ('%burger%', 'No cheese', 'remove', 0),
  ('%pizza%', 'Extra cheese', 'extra', 120),
  ('%pizza%', 'No cheese', 'remove', 0),
  ('chicken fajita pizza', 'No peppers', 'remove', 0),
  ('crispy chicken burger', 'No mayo', 'remove', 0),
  ('loaded fries', 'No sauce', 'remove', 0),
  ('loaded fries', 'Extra cheese', 'extra', 80)
) o(pattern, label, kind, price)
where r.slug = 'smartdine-demo' and lower(m.name) like o.pattern
on conflict do nothing;

create function public.place_customized_pending_order(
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
    select count(*), coalesce(sum(x.price),0), string_agg(x.label, ', ' order by x.label)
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

commit;
