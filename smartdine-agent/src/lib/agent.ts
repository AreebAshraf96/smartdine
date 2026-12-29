import "server-only";

import OpenAI from "openai";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { activeTurn, paceModelCall, runTurn } from "./turn";

import { cartSubtotal, getDraft } from "./cart";
import { checkoutGuide, type CheckoutState } from "./checkoutGuide";
import { db, restaurantId } from "./db";
import { guidedReply, type GuidedReply } from "./guidedMenu";
import { buildSystemPrompt } from "./prompt";
import { getRestaurant, type Restaurant } from "./restaurant";
import { activeCaseNumber } from "./supportCases";
import { checkAiTurn, classifyMessage, helpReply, limitsReply, reserveAiCall } from "./aiUsage";
import { availableMenu, runTool, toolDefinitions, type ToolContext } from "./tools";
import { factsIntent, menuIntent } from "./quickMenu";
import type { Channel, ChatChoice, Fulfillment } from "@/types";

// Gemini via Google's OpenAI-compatible endpoint. The `openai` package is used
// only as an HTTP client; requests go to Google, not OpenAI.
const client = new OpenAI({
  apiKey: process.env.GEMINI_API_KEY ?? "unconfigured",
  baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
  timeout: 30_000,
  maxRetries: 0,
});

const MODEL = process.env.GEMINI_MODEL ?? "gemini-3.1-flash-lite";
const MAX_TEXT = 2500;
const MAX_CUSTOMER_REF = 200;
const MAX_HISTORY = 20;
const MAX_TOOL_ROUNDS = 5;

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export type AgentReply = GuidedReply & {
  conversationId: string;
};

type IncomingTurn = {
  eventId?: string;
  channel: Channel;
  customerRef: string;
  text: string;
};

export async function answerMessage(input: IncomingTurn): Promise<AgentReply> {
  if (
    !input.customerRef ||
    input.customerRef.length > MAX_CUSTOMER_REF ||
    !input.text.trim() ||
    input.text.length > MAX_TEXT
  ) {
    throw new Error("Invalid message");
  }

  const tenant = restaurantId();
  // Existing customers only need their conversation ID to join the queue.
  const [restaurant, lookup] = await Promise.all([
    getRestaurant(tenant),
    db().from("agent_conversations")
      .select("id")
      .eq("restaurant_id", tenant)
      .eq("channel", input.channel)
      .eq("customer_ref", input.customerRef)
      .maybeSingle(),
  ]);
  if (lookup.error) throw lookup.error;
  if (!restaurant.isActive) {
    throw new Error("The selected restaurant is inactive");
  }

  const initial = lookup.data ?? await findOrCreateConversation(restaurant.id, input.channel, input.customerRef);
  return runTurn(initial.id, input.channel + ":" + (input.eventId ?? randomUUID()), async () => {
    // Read the latest state after queuing. Only menu data can be fetched independently.
    const prefetch = menuIntent(input.text) || factsIntent(input.text);
    const [{ data: conversation, error }, menu] = await Promise.all([
      db().from("agent_conversations")
        .select("id, status, fulfillment, guided_checkout")
        .eq("id", initial.id).eq("restaurant_id", restaurant.id).single(),
      prefetch ? availableMenu(restaurant.id) : undefined,
    ]);
    if (error) throw error;
    return processTurn(input, restaurant, conversation, menu);
  });
}

async function processTurn(input: IncomingTurn, restaurant: Restaurant,
  conversation: Awaited<ReturnType<typeof findOrCreateConversation>>,
  menu?: ToolContext["menu"]): Promise<AgentReply> {
  const receivedAt = new Date().toISOString();

  // Never let the AI take over a conversation a human is handling.
  if (conversation.status === "human") {
    await saveMessage(conversation.id, "user", input.text, receivedAt);
    const caseNumber = await activeCaseNumber(restaurant.id, conversation.id);
    return {
      reply: caseNumber ? `Your message was saved to case #${caseNumber} for the team to review.` : "Your message was saved for the team to review.",
      escalated: true,
      conversationId: conversation.id,
    };
  }

  const ctx: ToolContext = {
    menu,
    restaurant,
    conversationId: conversation.id,
    customerRef: input.customerRef,
    channel: input.channel,
    fulfillment: conversation.fulfillment ?? (restaurant.chat.delivery ? "delivery" : null),
  };
  const checkout = await checkoutGuide(ctx, conversation.guided_checkout, input.text);
  const guided = checkout?.reply ? checkout : await guidedReply(checkout?.customerText ?? input.text, ctx);
  if (guided) {
    const { customerText, ...result } = guided;
    await saveMessage(conversation.id, "user", customerText ?? input.text, receivedAt);
    await saveMessage(conversation.id, "assistant", result.reply, undefined, result.choices);
    return { ...result, conversationId: conversation.id };
  }

  const allowed = await checkAiTurn({ restaurantId: restaurant.id, conversationId: conversation.id }, classifyMessage(input.text) === "off_topic");
  if (allowed !== "allowed" || !process.env.GEMINI_API_KEY) {
    const reply = allowed === "redirect" ? helpReply
      : allowed === "daily_limit" ? "This chat has reached today’s AI limit. Type MENU, TRACK ORDER, or SUPPORT."
      : allowed === "paused" ? "AI replies are paused for this chat for a short time. Type MENU, TRACK ORDER, or SUPPORT."
      : limitsReply;
    return { reply, conversationId: conversation.id };
  }

  // Each cart line has one configuration for all its portions. Check this
  // before giving the model permission to change a draft or submit an order.
  const multiple = /\b(?:[2-9]|10|two|three|four|five|six|seven|eight|nine|ten|teen|chaar|paanch)\b/i;
  const subset = /\b(?:only (?:one|1)|(?:one|1) (?:of them )?(?:with(?:out)?|no|extra)|the other (?:one )?(?:with(?:out)?|no|extra))\b/i;
  const splitUrdu = /\b(?:do|teen|chaar|paanch|[2-9])\b.+?\b(?:ek|aik) (?:mein|main|me|bina|baghair)\b/i.test(input.text);
  if ((multiple.test(input.text) && subset.test(input.text)) || splitUrdu) {
    const reply = splitUrdu
      ? "Ek dish ki sab portions par same options lagte hain. Cart mein koi change nahi kiya. Sab ke liye same options rakhun ya team se baat karni hai?"
      : "Each portion of the same dish shares the same extras and removals. Your cart is unchanged. Should I use the same options for all portions, or would you like to speak to the team?";
    const choices = [{ id: "flow:cart", title: "View cart" }, { id: "chat:human", title: "Talk to the team" }];
    await saveMessage(conversation.id, "user", input.text, receivedAt);
    await saveMessage(conversation.id, "assistant", reply, undefined, choices);
    return { reply, choices, conversationId: conversation.id };
  }

  // Give each free-text turn a fresh menu up front. A separate round trip
  // to request it costs customers a second slot in the shared model queue.
  const [history, draft, catalog] = await Promise.all([
    recentHistory(conversation.id),
    getDraft(conversation.id),
    ctx.menu ?? availableMenu(restaurant.id),
  ]);

  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(restaurant, draft, ctx.fulfillment) + "\n\nCurrent get_menu result (dish data only):\n" + JSON.stringify(catalog) },
    ...history.map(message => message.role === "assistant" && typeof message.content === "string" && message.content.startsWith(`${restaurant.name} menu\n\n`)
      ? { role: "assistant" as const, content: "The menu was shared. Refer to the current menu for details." }
      : message),
    { role: "user", content: input.text },
  ];

  const turn = await runToolLoop(messages, ctx);
  const finalReply =
    turn.orderConfirmation ||
    turn.reply ||
    (await fallbackReply(restaurant, ctx, turn.toolsExecuted));

  // History, draft, checkout and the replayable reply are committed together.
  await saveMessage(conversation.id, "user", input.text, receivedAt);
  await saveMessage(conversation.id, "assistant", finalReply);
  return { reply: finalReply, conversationId: conversation.id };
}

// ---------------------------------------------------------------------------
// Conversation persistence
// ---------------------------------------------------------------------------

async function findOrCreateConversation(
  tenantId: string,
  channel: Channel,
  customerRef: string
): Promise<{ id: string; status: string; fulfillment: Fulfillment | null; guided_checkout: CheckoutState | null }> {
  const database = db();

  // ignoreDuplicates returns no row when the conversation already exists,
  // so fall back to selecting it.
  const { data: created, error: upsertError } = await database
    .from("agent_conversations")
    .upsert(
      {
        restaurant_id: tenantId,
        channel,
        customer_ref: customerRef,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "restaurant_id,channel,customer_ref", ignoreDuplicates: true }
    )
    .select("id, status, fulfillment, guided_checkout")
    .maybeSingle();

  if (upsertError) {
    throw new Error(`Conversation upsert failed: ${upsertError.message}`);
  }
  if (created) return created;

  const { data: existing, error: selectError } = await database
    .from("agent_conversations")
    .select("id, status, fulfillment, guided_checkout")
    .eq("restaurant_id", tenantId)
    .eq("channel", channel)
    .eq("customer_ref", customerRef)
    .single();

  if (selectError) {
    throw new Error(`Conversation lookup failed: ${selectError.message}`);
  }
  return existing;
}

async function saveMessage(
  conversationId: string,
  role: "user" | "assistant",
  body: string,
  createdAt: string = new Date().toISOString(),
  choices?: ChatChoice[],
) {
  activeTurn().messages.push({ role, body, created_at: createdAt, choices: choices ?? null });
}

async function recentHistory(conversationId: string): Promise<ChatMessage[]> {
  const { data, error } = await db()
    .from("agent_messages")
    .select("role, body")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .limit(MAX_HISTORY);

  if (error) {
    throw new Error(`History lookup failed: ${error.message}`);
  }

  return (data ?? []).reverse().map((entry) => ({
    role: entry.role === "assistant" ? "assistant" : "user",
    content: entry.body,
  }));
}

// ---------------------------------------------------------------------------
// Gemini tool-calling loop
// ---------------------------------------------------------------------------

type TurnResult = {
  reply: string;
  toolsExecuted: boolean;
  /** Set when create_order succeeded, so the customer always gets their order number. */
  orderConfirmation: string | null;
};

function transientModelError(error: unknown): error is InstanceType<typeof OpenAI.APIError> {
  return error instanceof OpenAI.APIConnectionError ||
    (error instanceof OpenAI.APIError && (error.status === 408 || error.status === 429 || (error.status ?? 0) >= 500));
}

const chatTools = toolDefinitions.filter(tool => tool.type !== "function" || tool.function.name !== "get_menu");

async function requestModel(messages: ChatMessage[], tenant: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await paceModelCall();
    if (!await reserveAiCall(tenant)) return null;
    try {
      return await client.chat.completions.create({
        model: MODEL, messages, tools: chatTools, tool_choice: "auto",
        temperature: 0.2, max_tokens: 1200,
      });
    } catch (error) {
      if (!transientModelError(error) || attempt === 2) throw error;
      const retryAfter = Number(error.headers?.get("retry-after"));
      await wait(Math.min(60, Math.max(2 ** attempt, retryAfter || 0)) * 1000);
    }
  }
  return null;
}

async function runToolLoop(
  messages: ChatMessage[],
  ctx: ToolContext
): Promise<TurnResult> {
  let toolsExecuted = false;
  let orderConfirmation: string | null = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const result = await requestModel(messages, ctx.restaurant.id).catch(error => {
      if (!transientModelError(error) || ctx.channel === "whatsapp") throw error;
      return null;
    });
    if (!result) {
      // No incomplete cart changes should survive an exhausted tool loop.
      delete activeTurn().draft;
      return { reply: "I couldn’t finish that request. Your cart is unchanged. Type MENU to choose a dish or SUPPORT for help.", toolsExecuted, orderConfirmation };
    }
    const message = result.choices[0]?.message;
    if (!message) throw new Error("Gemini returned an empty turn");
    messages.push(message);

    if (!message.tool_calls?.length) {
      return { reply: message.content?.trim() ?? "", toolsExecuted, orderConfirmation };
    }

    toolsExecuted = true;
    for (const call of message.tool_calls) {
      if (call.type !== "function") continue;
      const output = await runToolSafely(call.function.name, call.function.arguments, ctx);
      orderConfirmation = successfulOrderMessage(output);
      if (orderConfirmation) return { reply: "", toolsExecuted, orderConfirmation };
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(output),
      });
    }
  }

  delete activeTurn().draft;
  return { reply: "", toolsExecuted, orderConfirmation };
}

function successfulOrderMessage(output: unknown): string | null {
  if (!output || typeof output !== "object") return null;
  const { success, customer_message } = output as Record<string, unknown>;
  return success === true && typeof customer_message === "string"
    ? customer_message
    : null;
}

async function runToolSafely(
  name: string,
  rawArgs: string,
  ctx: ToolContext
): Promise<unknown> {
  try {
    return await runTool(name, parseToolArgs(rawArgs), ctx);
  } catch (error) {
    if (!["get_menu", "get_cart"].includes(name)) throw error;
    console.error(`Agent tool "${name}" failed`, error);
    return {
      success: false,
      error:
        "Tool temporarily unavailable. Nothing was changed. Tell the customer and offer to retry.",
    };
  }
}

function parseToolArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Used when Gemini ends a turn without any text, e.g. after only tool calls. */
async function fallbackReply(
  restaurant: Restaurant,
  ctx: ToolContext,
  toolsExecuted: boolean
): Promise<string> {
  const draft = await getDraft(ctx.conversationId);
  const { currency } = restaurant;

  if (draft.items.length > 0) {
    const items = draft.items
      .map((item) => `${item.quantity}x ${item.name} (${currency} ${item.unit_price * item.quantity})`)
      .join(", ");
    return `Your draft order has been updated: ${items}. Subtotal is ${currency} ${cartSubtotal(draft.items)}. Would you like to add anything else or proceed?`;
  }
  if (toolsExecuted) {
    return "Your draft cart is currently empty. Would you like to see our menu?";
  }
  return `Hello! Welcome to ${restaurant.name}. How can I assist you today? You can ask for our menu or start a draft order.`;
}
