-- ==============================================================================
-- 004_inbound_event_processing.sql
-- SmartDine Agent: track whether an incoming webhook event finished processing.
--
-- Previously a row in agent_inbound_events meant "seen", and was written
-- before processing. If processing then failed, Meta's retry was skipped as a
-- duplicate and the customer never got a reply. Now:
--   processed_at IS NULL     -> being processed (or abandoned; reclaimed when stale)
--   processed_at IS NOT NULL -> done, retries are skipped
-- Failed events are deleted so Meta's retry processes them again.
--
-- Run once in the Supabase SQL Editor after 003. Safe to re-run.
-- ==============================================================================

alter table public.agent_inbound_events
  add column if not exists processed_at timestamptz;

-- Events recorded before this migration were already handled.
update public.agent_inbound_events
set processed_at = created_at
where processed_at is null;
