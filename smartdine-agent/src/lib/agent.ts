import "server-only";

import OpenAI from "openai";

import { cartSubtotal, getDraft } from "./cart";
import { checkoutGuide, type CheckoutState } from "./checkoutGuide";
import { db, restaurantId } from "./db";
import { guidedReply, type GuidedReply } from "./guidedMenu";
import { buildSystemPrompt } from "./prompt";
import { getRestaurant, type Restaurant } from "./restaurant";
import { activeCaseNumber } from "./supportCases";
import { checkAiTurn, classifyMessage, helpReply, limitsReply, reserveAiCall } from "./aiUsage";
import { runTool, toolDefinitions, type ToolContext } from "./tools";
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

export async function answerMessage(input: {
  channel: Channel;
  customerRef: string;
  text: string;
}): Promise<AgentReply> {
  if (
    !input.customerRef ||
    input.customerRef.length > MAX_CUSTOMER_REF ||
    !input.text.trim() ||
    input.text.length > MAX_TEXT
  ) {
    throw new Error("Invalid message");
  }

  const restaurant = await getRestaurant(restaurantId());
  if (!restaurant.isActive) {
    throw new Error("The selected restaurant is inactive");
  }

  const conversation = await findOrCreateConversation(
    restaurant.id,
    input.channel,
    input.customerRef
  );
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
      : allowed === "cooldown" ? "Could you wait a few seconds and resend that? If you need a person, type SUPPORT."
      : allowed === "daily_limit" ? "This chat has reached today’s AI limit. Type MENU, TRACK ORDER, or SUPPORT."
      : allowed === "paused" ? "AI replies are paused for this chat for a short time. Type MENU, TRACK ORDER, or SUPPORT."
      : limitsReply;
    return { reply, conversationId: conversation.id };
  }

  const [history, draft] = await Promise.all([
    recentHistory(conversation.id),
    getDraft(conversation.id),
  ]);

  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(restaurant, draft, ctx.fulfillment) },
    ...history.map(message => message.role === "assistant" && typeof message.content === "string" && message.content.startsWith(`${restaurant.name} menu\n\n`)
      ? { role: "assistant" as const, content: "The current menu was shared. Use get_menu if dish details are needed." }
      : message),
    { role: "user", content: input.text },
  ];

  const turn = await runToolLoop(messages, ctx);
  const finalReply =
    turn.orderConfirmation ||
    turn.reply ||
    (await fallbackReply(restaurant, ctx, turn.toolsExecuted));

  // The customer's message is saved only once the turn succeeds. If the turn
  // fails and the message is retried (e.g. by Meta), history must not already
  // contain it, or the model would act on it twice ("add 1" becoming 2).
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
  const { error } = await db()
    .from("agent_messages")
    .insert({ conversation_id: conversationId, role, body, created_at: createdAt, choices: choices ?? null });

  if (error) {
    throw new Error(`Saving ${role} message failed: ${error.message}`);
  }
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

async function runToolLoop(
  messages: ChatMessage[],
  ctx: ToolContext
): Promise<TurnResult> {
  let toolsExecuted = false;
  let orderConfirmation: string | null = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (!(await reserveAiCall(ctx.restaurant.id))) {
      return { reply: limitsReply, toolsExecuted, orderConfirmation };
    }
    const result = await client.chat.completions.create({
      model: MODEL,
      messages,
      tools: toolDefinitions,
      tool_choice: "auto",
      temperature: 0.2,
      max_tokens: 1200,
    });

    const message = result.choices[0]?.message;
    if (!message) break;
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
