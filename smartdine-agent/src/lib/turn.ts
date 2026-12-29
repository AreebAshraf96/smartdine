import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Draft } from "@/types";
import type { AgentReply } from "./agent";
import { db } from "./db";

type Changes = {
  draft?: Draft;
  guide?: unknown;
  fulfillment?: string;
  order?: Record<string, unknown>;
  messages: object[];
};
const turns = new AsyncLocalStorage<Changes>();

export function activeTurn() {
  const state = turns.getStore();
  if (!state) throw new Error("Missing chat turn");
  return state;
}

// An expired worker cannot commit after a replacement has taken its lease.
export async function runTurn(chat: string, key: string, respond: () => Promise<AgentReply>) {
  const database = db();
  const worker = randomUUID();
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const claim = await database.rpc("claim_agent_turn", { chat, message_key_arg: key, worker });
    if (claim.error) throw claim.error;
    if (claim.data?.cached) return claim.data.cached as AgentReply;
    if (!claim.data?.id) {
      await wait(450);
      continue;
    }
    const turnId = claim.data.id;
    const changes: Changes = { messages: [] };
    const renew = setInterval(() => {
      void database.from("agent_chat_turns").update({ lease_until: new Date(Date.now() + 240_000).toISOString() })
        .eq("id", turnId).eq("lease", worker).is("response", null)
        .then(({ error }) => { if (error) console.error("Chat lease refresh failed", error.code); });
    }, 60_000);
    renew.unref();
    try {
      const result = await turns.run(changes, respond);
      const { error } = await database.rpc("finish_agent_turn", {
        chat, turn_id: turnId, worker, changes, result,
      });
      if (error) throw error;
      return result;
    } catch (error) {
      // If the commit succeeded but its HTTP response was lost, the cached reply wins.
      const saved = await database.from("agent_chat_turns").update({ lease: null, lease_until: key.startsWith("web:") ? new Date(0).toISOString() : null })
        .eq("id", turnId).eq("lease", worker).is("response", null);
      if (saved.error) console.error("Turn release failed", saved.error.code);
      throw error;
    } finally {
      clearInterval(renew);
    }
  }
  throw new Error("Timed out waiting for earlier messages");
}

export async function paceModelCall() {
  const rpm = Number(process.env.GEMINI_REQUESTS_PER_MINUTE ?? 10);
  const spacing = Number.isInteger(rpm) && rpm > 0 && rpm <= 120 ? Math.ceil(60_000 / rpm) : 6000;
  const { data, error } = await db().rpc("schedule_agent_ai_call", { spacing_ms: spacing });
  if (error || typeof data !== "number") throw new Error("Model scheduling failed");
  if (data < 0) throw new Error("Model queue is full");
  if (data > 0) await wait(data);
}
