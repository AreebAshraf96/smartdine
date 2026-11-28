import "server-only";

import { db } from "./db";

/**
 * Exactly-once handling for webhook events that providers (e.g. Meta) may
 * deliver more than once, and retry whenever we respond with a non-200.
 *
 * - "claimed":            this delivery owns the event and must process it.
 * - "already_processed":  a previous delivery finished it; skip.
 * - "in_progress":        another delivery is processing it right now; ask
 *                         the provider to retry later rather than dropping it.
 */
export type ClaimResult = "claimed" | "already_processed" | "in_progress";

const TABLE = "agent_inbound_events";

/** A claim older than this with no result is assumed abandoned (e.g. a crashed request). */
const STALE_CLAIM_MS = 5 * 60 * 1000;

const UNIQUE_VIOLATION = "23505";

export async function claimInboundEvent(
  provider: string,
  eventId: string
): Promise<ClaimResult> {
  const database = db();

  const { error: insertError } = await database
    .from(TABLE)
    .insert({ provider, event_id: eventId });

  if (!insertError) return "claimed";
  if (insertError.code !== UNIQUE_VIOLATION) {
    throw new Error(`Claiming ${provider} event failed: ${insertError.message}`);
  }

  const { data: existing, error: readError } = await database
    .from(TABLE)
    .select("created_at, processed_at")
    .eq("provider", provider)
    .eq("event_id", eventId)
    .maybeSingle();

  if (readError) {
    throw new Error(`Reading ${provider} event failed: ${readError.message}`);
  }
  // Released between our insert and read: let the provider's next retry claim it.
  if (!existing) return "in_progress";
  if (existing.processed_at) return "already_processed";

  const claimAge = Date.now() - Date.parse(existing.created_at);
  if (claimAge < STALE_CLAIM_MS) return "in_progress";

  // Take over the abandoned claim. Matching on the old created_at means only
  // one of several competing retries can win.
  const { data: taken, error: takeError } = await database
    .from(TABLE)
    .update({ created_at: new Date().toISOString() })
    .eq("provider", provider)
    .eq("event_id", eventId)
    .eq("created_at", existing.created_at)
    .is("processed_at", null)
    .select("event_id");

  if (takeError) {
    throw new Error(`Reclaiming ${provider} event failed: ${takeError.message}`);
  }
  return taken && taken.length > 0 ? "claimed" : "in_progress";
}

/** Marks a claimed event as done so later retries are skipped. */
export async function markInboundEventProcessed(provider: string, eventId: string) {
  const { error } = await db()
    .from(TABLE)
    .update({ processed_at: new Date().toISOString() })
    .eq("provider", provider)
    .eq("event_id", eventId);

  if (error) {
    // The work is done; the worst case is a duplicate reply after the claim goes stale.
    console.error(`Could not mark ${provider} event ${eventId} as processed`, error);
  }
}

/** Removes a claim after a failure so the provider's retry processes the event again. */
export async function releaseInboundEvent(provider: string, eventId: string) {
  const { error } = await db()
    .from(TABLE)
    .delete()
    .eq("provider", provider)
    .eq("event_id", eventId)
    .is("processed_at", null);

  if (error) {
    console.error(
      `Could not release ${provider} event ${eventId}; it will only be retried after the claim goes stale`,
      error
    );
  }
}
