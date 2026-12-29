import "server-only";
import { db } from "./db";
import { openSupportCase } from "./supportCases";
import type { Restaurant } from "./restaurant";

type Shortcut = "greeting" | "menu" | "track" | "human" | "off_topic";
const shortcuts = new Map<string, Shortcut>([
  ["hi","greeting"],["hello","greeting"],["hey","greeting"],["salam","greeting"],["assalam o alaikum","greeting"],["اسلام علیکم","greeting"],
  ["menu","menu"],["show menu","menu"],["show me the menu","menu"],["menu please","menu"],["menu dikhao","menu"],["menu bhej dein","menu"],["مینو","menu"],
  ["status","track"],["track order","track"],["track my order","track"],["order status","track"],["mera order kahan hai","track"],["آرڈر کا اسٹیٹس","track"],
  ["support","human"],["human","human"],["talk to a person","human"],["speak to a manager","human"],["manager se baat","human"],["انسان سے بات","human"],
]);

export function classifyMessage(text: string): Shortcut | null {
  const normalized = text.trim().toLowerCase().replace(/[.!?؟،。]+$/u, "").replace(/\s+/g, " ");
  if (shortcuts.has(normalized)) return shortcuts.get(normalized)!;

  // Keep this narrow. Unknown requests can still be valid orders or support queries.
  if (/^(tell me (?:a joke|a story)|write (?:a poem|an essay)|solve (?:my|this) homework|what is the weather(?: today)?|who won the cricket match|joke sunao|kahani sunao|mausam kaisa hai)$/u.test(normalized)) {
    return "off_topic";
  }
  return null;
}

export const helpReply = "I can help with the menu, an order, or a problem with an order. Type MENU, TRACK ORDER, or SUPPORT.";
export const limitsReply = "Chat ordering is temporarily unavailable. You can still type MENU, TRACK ORDER, or SUPPORT for help.";

export async function checkAiTurn(context: { restaurantId: string; conversationId: string }, offTopic: boolean) {
  const { data, error } = await db().rpc("agent_check_ai_turn", {
    tenant: context.restaurantId, conversation: context.conversationId, off_topic: offTopic,
  });
  if (error) {
    console.error("Agent AI guard unavailable", error.code);
    return "unavailable";
  }
  return data as string;
}

export async function reserveAiCall(restaurantId: string) {
  const { data, error } = await db().rpc("agent_reserve_ai_call", { tenant: restaurantId });
  if (error) console.error("Agent AI budget unavailable", error.code);
  return !error && data === true;
}

export async function answerShortcut(action: Exclude<Shortcut, "off_topic">, restaurant: Restaurant, conversationId: string, text: string) {
  if (action === "greeting") return { reply: `Hi! Welcome to ${restaurant.name}. Type MENU to see what’s available, or tell me what you’d like to order.` };
  if (action === "human") {
    const reference = await openSupportCase(restaurant, conversationId, "handoff", text, null);
    return { reply: `I’ve logged your request as case #${reference}. Send any extra details here for the team to review.`, escalated: true };
  }
  if (action === "track") {
    const { data, error } = await db().from("agent_orders")
      .select("id,order_number,order_status,payment_status,fulfillment").eq("restaurant_id", restaurant.id)
      .eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (!data) return { reply: "I couldn’t find an order in this chat. Type OPTIONS to start one or SUPPORT if you need help." };
    const refund = await db().from("order_refunds").select("provider").eq("payment_id", data.id)
      .in("provider", ["chat_demo", "whatsapp"]).maybeSingle();
    if (refund.error) throw refund.error;
    if (refund.data) return { reply: `Order #${data.order_number}. A full ${refund.data.provider === "chat_demo" ? "simulated " : ""}refund has been recorded.` };
    if (data.order_status === "cancelled") return { reply: `Order #${data.order_number} was cancelled. No payment is due.` };
    const status = data.fulfillment === "pickup" && data.order_status === "dispatched" ? "ready to collect"
      : data.fulfillment === "pickup" && data.order_status === "delivered" ? "collected"
      : data.order_status.replaceAll("_", " ");
    return { reply: `Order #${data.order_number} is ${status}. Payment status: ${data.payment_status.replaceAll("_", " ")}.` };
  }

  const { data, error } = await db().from("agent_menu_items").select("name,price")
    .eq("restaurant_id", restaurant.id).eq("is_available", true).order("name").limit(40);
  if (error) throw error;
  if (!data?.length) return { reply: "There are no available items right now. Type SUPPORT if you’d like to contact the restaurant." };
  const list = data.map(item => `• ${item.name} — ${restaurant.currency} ${Number(item.price)}`).join("\n").slice(0, 3500);
  return { reply: `${restaurant.name} menu\n\n${list}\n\nTell me what you’d like and how many.` };
}
