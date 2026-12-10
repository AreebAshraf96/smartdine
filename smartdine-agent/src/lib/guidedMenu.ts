import "server-only";

import { answerShortcut, classifyMessage } from "./aiUsage";
import { checkoutGuide } from "./checkoutGuide";
import { db } from "./db";
import type { Restaurant } from "./restaurant";
import type { ToolContext } from "./tools";
import type { ChatChoice } from "@/types";

const home = { id: "chat:home", title: "Main options" };
const place = { id: "chat:order", title: "Place an order" };
const menu = { id: "chat:menu", title: "View menu" };
const delivery = { id: "chat:delivery", title: "Delivery" };
const pickup = { id: "chat:pickup", title: "Takeaway" };
const dineIn = { id: "chat:dine-in", title: "Dine in" };
const track = { id: "chat:track", title: "Track order" };
const help = { id: "chat:human", title: "Talk to the team" };
const location = { id: "chat:location", title: "Location & hours" };
const offers = { id: "chat:offers", title: "Offers" };

export type GuidedReply = { reply: string; choices?: ChatChoice[]; escalated?: boolean };

function orderChoices(restaurant: Restaurant) {
  return [
    ...(restaurant.chat.delivery ? [delivery] : []),
    ...(restaurant.chat.pickup ? [pickup] : []),
    ...(restaurant.chat.dineIn ? [dineIn] : []),
  ];
}

export function welcome(restaurant: Restaurant): GuidedReply {
  return {
    reply: `Hi! Welcome to ${restaurant.name}. Pick an option below or just send us a message.`,
    choices: [
      ...(orderChoices(restaurant).length ? [place] : []), menu,
      ...(restaurant.chat.location || restaurant.chat.hours ? [location] : []),
      ...(restaurant.chat.offers ? [offers] : []), track, help,
    ],
  };
}

const aliases = new Map([
  ["options", home.id], ["main options", home.id], ["place an order", place.id], ["order", place.id],
  ["view menu", menu.id], ["location", location.id], ["location & hours", location.id], ["hours", location.id],
  ["offers", offers.id], ["discounts", offers.id], ["talk to the team", help.id], ["talk to an agent", help.id],
  ["order karna hai", place.id], ["menu dikha dein", menu.id], ["salaam", home.id], ["assalamualaikum", home.id],
]);

export async function guidedReply(
  text: string,
  ctx: ToolContext,
): Promise<(GuidedReply & { customerText?: string }) | null> {
  const { restaurant, conversationId } = ctx;
  const normalized = text.toLowerCase().trim().replace(/[.!?]+$/, "");
  const shortcut = classifyMessage(text);
  const id = aliases.get(normalized) ?? (shortcut === "greeting" ? home.id : normalized);
  const modes = orderChoices(restaurant);
  if (id === home.id) return { ...welcome(restaurant), customerText: id === normalized ? home.title : text };
  if (id === place.id) {
    return {
      reply: modes.length ? "How would you like to order?" : "Ordering is unavailable right now. The team can help.",
      choices: modes.length ? [...modes, home] : [help, home],
      customerText: place.title,
    };
  }
  const selected = modes.find(choice => choice.id === id || choice.title.toLowerCase() === normalized);
  if (selected?.id === dineIn.id) {
    return {
      reply: "Scan the SmartDine QR code on your table to open the menu and order. If you can’t find it, ask a member of staff.",
      choices: [home, help],
      customerText: dineIn.title,
    };
  }
  if (selected) {
    const mode = selected.id === pickup.id ? "pickup" : "delivery";
    const { error } = await db().from("agent_conversations")
      .update({ fulfillment: mode }).eq("id", conversationId).eq("restaurant_id", restaurant.id);
    if (error) throw error;
    const result = await checkoutGuide(ctx, { step: "menu", mode }, "flow:menu");
    return result && { ...result, customerText: selected.title };
  }
  if (id === location.id) {
    return {
      reply: [restaurant.chat.location, restaurant.chat.hours].filter(Boolean).join("\n") || "Location and hours haven’t been published. The team can help.",
      choices: [home, help], customerText: location.title,
    };
  }
  if (id === offers.id) {
    return { reply: restaurant.chat.offers ?? "There are no offers listed right now.", choices: [home], customerText: offers.title };
  }
  const action = id === menu.id ? "menu" : id === track.id ? "track" : id === help.id ? "human" : shortcut;
  if (action && action !== "off_topic" && action !== "greeting") {
    const customerText = id === menu.id ? menu.title : id === track.id ? track.title : id === help.id ? help.title : text;
    const result = await answerShortcut(action, restaurant, conversationId, customerText);
    return { ...result, customerText, choices: result.escalated ? undefined : [home] };
  }
  if (id.startsWith("chat:")) return { ...welcome(restaurant), customerText: "Previous option" };
  return null;
}
