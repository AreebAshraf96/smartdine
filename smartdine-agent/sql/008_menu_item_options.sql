begin;
create table public.agent_menu_item_options (
  id uuid primary key default gen_random_uuid(),
  menu_item_id uuid not null references public.agent_menu_items(id) on delete cascade,
  label text not null check (length(trim(label)) between 1 and 60),
  kind text not null check (kind in ('extra','remove')),
  price numeric(12,2) not null check (price >= 0 and (kind = 'extra' or price = 0)),
  unique (menu_item_id, label)
);
alter table public.agent_menu_item_options enable row level security;
revoke all on public.agent_menu_item_options from public, anon, authenticated;
grant select on public.agent_menu_item_options to service_role;

insert into public.agent_menu_item_options (menu_item_id, label, kind, price)
select m.id, o.label, o.kind, o.price from public.agent_menu_items m join (values
  ('beef burger','Extra cheese','extra',80),
  ('beef burger','No cheese','remove',0),
  ('beef burger','No onions','remove',0),
  ('chicken sandwich','Extra cheese','extra',80),
  ('chicken sandwich','No mayo','remove',0),
  ('french fries','Extra cheese','extra',80)
) o(dish,label,kind,price) on lower(m.name)=o.dish
where m.restaurant_id='91d5da18-7c0c-420d-863f-ec2f357057a8'
on conflict do nothing;
commit;
