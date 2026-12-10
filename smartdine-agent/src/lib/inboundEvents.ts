import "server-only";

import { randomUUID } from "node:crypto";
import { db } from "./db";
import type { ChatChoice } from "@/types";

type Claim = { state: "claimed"; token: string; reply: string | null; choices?: ChatChoice[] };
type ClaimResult = Claim | { state: "already_processed" | "in_progress" };
const TABLE = "agent_inbound_events";
const STALE_CLAIM_MS = 5 * 60 * 1000;

export async function claimInboundEvent(provider: string, eventId: string): Promise<ClaimResult> {
  const database = db();
  const token = randomUUID();
  const inserted = await database.from(TABLE).insert({ provider, event_id: eventId, claim_token: token });
  if (!inserted.error) return { state: "claimed", token, reply: null };
  if (inserted.error.code !== "23505") throw inserted.error;

  const { data, error } = await database.from(TABLE).select("created_at,processed_at,claim_token,reply_text")
    .eq("provider", provider).eq("event_id", eventId).maybeSingle();
  if (error) throw error;
  if (data?.processed_at) return { state: "already_processed" };
  if (!data || (data.claim_token && Date.now() - Date.parse(data.created_at) < STALE_CLAIM_MS)) {
    return { state: "in_progress" };
  }

  let update = database.from(TABLE).update({ claim_token: token, created_at: new Date().toISOString() })
    .eq("provider", provider).eq("event_id", eventId).is("processed_at", null)
    .eq("created_at", data.created_at);
  update = data.claim_token ? update.eq("claim_token", data.claim_token) : update.is("claim_token", null);
  const result = await update.select("reply_text,reply_choices").maybeSingle();
  if (result.error) throw result.error;
  return result.data ? { state: "claimed", token, reply: result.data.reply_text, choices: result.data.reply_choices ?? undefined } : { state: "in_progress" };
}

async function updateClaim(provider: string, eventId: string, token: string, changes: Record<string, unknown>) {
  const { data, error } = await db().from(TABLE).update(changes)
    .eq("provider", provider).eq("event_id", eventId).eq("claim_token", token)
    .is("processed_at", null).select("event_id").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Inbound message claim was lost");
}

export function saveInboundReply(provider: string, eventId: string, token: string, reply: string, choices?: ChatChoice[]) {
  return updateClaim(provider, eventId, token, { reply_text: reply, reply_choices: choices ?? null });
}

export function markInboundEventProcessed(provider: string, eventId: string, token: string) {
  return updateClaim(provider, eventId, token, { processed_at: new Date().toISOString(), reply_text: null, reply_choices: null, claim_token: null });
}

export function releaseInboundEvent(provider: string, eventId: string, token: string) {
  return updateClaim(provider, eventId, token, { claim_token: null });
}
