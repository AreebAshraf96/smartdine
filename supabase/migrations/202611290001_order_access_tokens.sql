-- SmartDine order access tokens.
--
-- Customer order pages (tracking, payment, receipts, feedback, dish reviews)
-- used to be reachable by anyone who had the table's QR code and an order ID.
-- The QR code is printed on the table, so it is not a secret.
--
-- Now the browser that places an order receives a random token, and every
-- customer order request must present it. Only a SHA-256 hash of each token
-- is stored, so a leaked row cannot be used to access an order.
--
-- Run in the Supabase SQL Editor after 202611200003_refunds_reconciliation.sql.
-- Safe to re-run.

create table if not exists public.order_access_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  order_id uuid not null references public.orders(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists order_access_tokens_order_idx
  on public.order_access_tokens(order_id);

-- Server-only: accessed through API routes with the service role key.
alter table public.order_access_tokens enable row level security;
revoke all on public.order_access_tokens from anon, authenticated;
grant select, insert, delete on public.order_access_tokens to service_role;
