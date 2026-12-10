begin;

create table if not exists public.staff_dashboard_activity (
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  section text not null,
  occurred_at timestamptz not null default clock_timestamp()
);
create index if not exists staff_dashboard_activity_lookup
  on public.staff_dashboard_activity (restaurant_id, section, occurred_at);
create index if not exists staff_dashboard_activity_expiry
  on public.staff_dashboard_activity (occurred_at);
alter table public.staff_dashboard_activity enable row level security;
revoke all on public.staff_dashboard_activity from public, anon, authenticated, service_role;

create or replace function public.record_staff_dashboard_activity()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  row_data jsonb;
  before_data jsonb;
  restaurant uuid;
  sections text[] := tg_argv;
begin
  if tg_op = 'DELETE' then row_data := to_jsonb(old);
  else row_data := to_jsonb(new);
  end if;
  if tg_op = 'UPDATE' then
    before_data := to_jsonb(old);
    if row_data - 'updated_at' = before_data - 'updated_at' then return null; end if;
  end if;
  restaurant := (row_data->>'restaurant_id')::uuid;
  if restaurant is null and tg_table_name in ('order_feedback', 'dish_reviews') then
    select o.restaurant_id into restaurant from public.orders o where o.id = (row_data->>'order_id')::uuid;
  elsif tg_table_name = 'menu_item_options' then
    select i.restaurant_id into restaurant from public.menu_items i where i.id = (row_data->>'menu_item_id')::uuid;
  end if;

  if tg_table_name in ('agent_orders', 'agent_support_cases') then
    select l.restaurant_id into restaurant
    from public.agent_staff_restaurant_links l where l.agent_restaurant_id = restaurant;
  end if;
  if restaurant is null then return null; end if;

  if tg_table_name = 'menu_items' and (tg_op <> 'UPDATE'
      or row_data->'is_available' is distinct from before_data->'is_available') then
    sections := array_append(sections, 'stock');
  end if;
  if tg_table_name = 'agent_orders' and (tg_op = 'INSERT'
      or row_data->'payment_status' is distinct from before_data->'payment_status'
      or row_data->'receipt_storage_path' is distinct from before_data->'receipt_storage_path') then
    sections := sections || array['payments', 'analytics', 'reconciliation'];
  end if;
  if tg_table_name = 'agent_support_cases' and row_data->>'kind' = 'refund' then
    sections := array_append(sections, 'exceptions');
  end if;

  insert into public.staff_dashboard_activity (restaurant_id, section)
    select restaurant, name from unnest(sections) as name;
  return null;
end;
$$;
revoke all on function public.record_staff_dashboard_activity() from public, anon, authenticated, service_role;

do $$
declare
  entry record;
begin
  for entry in select * from (values
    ('orders', '''orders'', ''exceptions''', 'insert or update'),
    ('order_payment_choices', '''payments'', ''analytics'', ''reconciliation''', 'insert or update'),
    ('order_receipts', '''receipts''', 'insert'),
    ('order_refunds', '''exceptions'', ''analytics'', ''reconciliation''', 'insert or update'),
    ('order_feedback', '''analytics''', 'insert or update'),
    ('dish_reviews', '''analytics''', 'insert or update'),
    ('waiter_requests', '''calls''', 'insert or update'),
    ('menu_items', '''menu''', 'insert or update or delete'),
    ('menu_categories', '''menu''', 'insert or update or delete'),
    ('menu_item_options', '''menu''', 'insert or update or delete'),
    ('restaurant_tables', '''qr''', 'insert or update or delete'),
    ('daily_reconciliations', '''reconciliation''', 'insert or update'),
    ('agent_orders', '''orders'', ''exceptions''', 'insert or update'),
    ('agent_support_cases', '''support''', 'insert or update')
  ) as config(table_name, sections, events)
  loop
    if to_regclass('public.' || entry.table_name) is not null then
      execute format('drop trigger if exists staff_dashboard_activity on public.%I', entry.table_name);
      execute format(
        'create trigger staff_dashboard_activity after %s on public.%I for each row execute function public.record_staff_dashboard_activity(%s)',
        entry.events, entry.table_name, entry.sections
      );
    end if;
  end loop;
end;
$$;

create or replace function public.count_staff_dashboard_activity(actor uuid, seen jsonb)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'asOf', statement_timestamp(),
    'counts', coalesce(jsonb_object_agg(section, total), '{}'::jsonb)
  )
  from (
    select a.section, count(*) as total
    from public.staff_dashboard_activity a
    where a.occurred_at <= statement_timestamp()
      and exists (
        select 1 from public.restaurant_staff s
        where s.restaurant_id = a.restaurant_id and s.user_id = actor and s.is_active
          and s.role in ('manager', 'owner') and (a.section <> 'analytics' or s.role = 'owner')
      )
      and a.occurred_at > greatest(
        statement_timestamp() - interval '14 days',
        coalesce((seen->>a.section)::timestamptz, statement_timestamp() - interval '14 days')
      )
    group by a.section
  ) counts;
$$;
revoke all on function public.count_staff_dashboard_activity(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.count_staff_dashboard_activity(uuid, jsonb) to service_role;

select cron.schedule(
  'smartdine-expire-staff-dashboard-activity',
  '17 3 * * *',
  'delete from public.staff_dashboard_activity where occurred_at < now() - interval ''14 days'''
);

commit;
