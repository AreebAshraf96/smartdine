-- ==============================================================================
-- 003_grant_order_number_sequence.sql
-- SmartDine Agent: allow the server to assign order numbers.
--
-- 002 granted service_role access to agent_orders but not to the sequence
-- behind its `order_number serial` column, so every insert failed with
-- "permission denied for sequence agent_orders_order_number_seq".
--
-- Run once in the Supabase SQL Editor after 002. Safe to re-run.
-- ==============================================================================

grant usage, select on sequence public.agent_orders_order_number_seq to service_role;
