import "server-only";
import { activeTurn } from "./turn";

import { randomUUID } from "node:crypto";
import { classifyMessage } from "./aiUsage";
import { cartSubtotal, getDraft, lookupMenuItem, roundMoney, saveDraft } from "./cart";
import { db } from "./db";
import type { GuidedReply } from "./guidedMenu";
import { menuOptions, resolveOptions } from "./menuOptions";
import { placeOrder } from "./orders";
import { appendDraftLine, availableMenu, orderConfirmationMessage, runTool, type ToolContext } from "./tools";
import { type MenuLine, describeDishes, factsIntent, menuIntent, matchMenuRequest, menuSuggestions } from "./quickMenu";
import type { ChatChoice, Draft, DraftLine, Fulfillment, PaymentMethod } from "@/types";

import { looksLikeAddress } from "./address";

type Preferences = { mode?: Fulfillment; address?: string };
export type CheckoutState = Preferences & (
  | { step: "menu" | "cart" | "remove" | "mode" | "address" | "payment" | "cancel"; page?: number }
  | { step: "confirmAddress"; mode: "delivery"; address: string }
  | { step: "quantity"; itemId: string }
  | { step: "options"; itemId: string; quantity: number; labels: string[]; page?: number }
  | { step: "review"; mode: Fulfillment; address: string; payment: PaymentMethod; confirmation: string; items: DraftLine[]; total: number }
);
type GuideReply = GuidedReply & { customerText?: string };

const pick = (action: string, title: string): ChatChoice => ({ id: `flow:${action}`, title });
const menu = pick("menu", "Browse menu");
const cart = pick("cart", "View cart");
const checkout = pick("checkout", "Checkout");
const cancel = pick("cancel", "Cancel draft");
const help = { id: "chat:human", title: "Talk to the team" };
const home = { id: "chat:home", title: "Main options" };
const PAGE_SIZE = 5;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function navigation(action: string, page: number, more: boolean) {
  return [
    ...(page ? [pick(`${action}:${page - 1}`, "Previous page")] : []),
    ...(more ? [pick(`${action}:${page + 1}`, "Next page")] : []),
  ];
}

export async function checkoutGuide(ctx: ToolContext, current: CheckoutState | null, text: string): Promise<GuideReply | null> {
  const normalized = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  const wantsMenu = /^(menu|view menu|show (me the )?menu|menu please|menu dikhao|menu bhej dein|menu dikha dein|مینو)$/.test(normalized);
  const choiceInput = /^(?:[1-9]|10)$/.test(normalized) || (current && normalized.length < 80);
  let command = text.startsWith("flow:") || text.startsWith("chat:") ? text : null;
  let customerText = text;
  if (!command && !wantsMenu && choiceInput) {
    const { data, error } = await db().from("agent_messages").select("choices")
      .eq("conversation_id", ctx.conversationId).eq("role", "assistant")
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    const choices = data?.choices as ChatChoice[] | null;
    const choice = choices?.find(item => item.title.toLowerCase() === normalized)
      ?? (/^\d+$/.test(normalized) ? choices?.[Number(normalized) - 1] : undefined);
    if (choice) {
      command = choice.id;
      customerText = choice.title;
    }
  }

  if (wantsMenu || command === "chat:menu") command = menu.id;
  if (normalized === "cart" || normalized === "show cart") command = cart.id;
  if (normalized === "checkout") command = checkout.id;
  if (normalized === "cancel draft" || (current && normalized === "cancel order")) command = cancel.id;
  if (current?.step === "review" && /^(yes|confirm|place it|confirm order|order confirm)$/.test(normalized)) {
    command = pick(`confirm:${current.confirmation}`, "Place order").id;
    customerText = "Place order";
  }

  const { restaurant, conversationId } = ctx;
  const money = (value: number) => `${restaurant.currency} ${roundMoney(value)}`;
  const preferences: Preferences = { mode: current?.mode, address: current?.step === "confirmAddress" ? undefined : current?.address };
  async function save(state: CheckoutState | null, reply: string, choices: ChatChoice[]): Promise<GuideReply> {
    activeTurn().guide = state;
    return { reply, choices, customerText };
  }
  function explainDraft(draft: Draft) {
    return draft.items.map(item =>
      `${item.quantity} × ${item.name}${item.options?.length ? ` (${item.options.map(option => option.label).join(", ")})` : ""} · ${money(item.unit_price * item.quantity)}`
    ).join("\n");
  }
  async function showMenu(page = 0, note?: string) {
    const start = page * PAGE_SIZE;
    const { data, error } = await db().from("agent_menu_items").select("id,name,price")
      .eq("restaurant_id", restaurant.id).eq("is_available", true).order("name").order("id").range(start, start + PAGE_SIZE);
    if (error) throw error;
    const items = (data ?? []).slice(0, PAGE_SIZE);
    const body = items.length ? items.map(item => `${item.name} · ${money(Number(item.price))}`).join("\n")
      : "There are no available dishes on this page.";
    return save({ ...preferences, step: "menu", page },
      `${note ? `${note}\n\n` : ""}${restaurant.name} menu\n\n${body}\n\nChoose a dish or type its name.`,
      [...items.map(item => pick(`item:${item.id}`, item.name)), ...navigation("menu", page, (data?.length ?? 0) > PAGE_SIZE), cart, home]);
  }
  function recommendations(picks: ReturnType<typeof describeDishes>) {
    if (!picks) return null;
    return save({ ...preferences, step: "menu" }, picks.reply, [
      ...picks.items.map(item => pick("item:" + item.id, item.name)), menu, cart, help,
    ]);
  }
  function quote(lines: MenuLine[], romanUrdu: boolean): GuideReply {
    const missing = lines.find(line => line.unavailableOption);
    const amounts = lines.map(({ item, quantity, option }) =>
      roundMoney((item.price + (option?.price ?? 0)) * quantity));
    const details = lines.map(({ item, quantity, option }, i) =>
      `${quantity} × ${item.name}${option ? " (" + option.label + ")" : ""} · ${money(amounts[i])}`);
    if (lines.length > 1) details.push("Subtotal · " + money(roundMoney(amounts.reduce((sum, amount) => sum + amount, 0))));
    if (missing) {
      details.push(romanUrdu
        ? `"${missing.unavailableOption}" ka option ${missing.item.name} ke liye listed nahi hai. Yeh base price hai. Team se confirm karna chahenge?`
        : `"${missing.unavailableOption}" isn't listed for ${missing.item.name}. That's the base price. Would you like to ask the team?`);
    } else {
      details.push(romanUrdu ? "Cart mein kuch add karna hai?" : "Would you like to add anything to your cart?");
    }
    return { reply: details.join("\n"), choices: [menu, cart, missing ? help : home] };
  }
  async function typedMenu(intent: NonNullable<ReturnType<typeof menuIntent>>) {
    const [{ items }, cartBefore] = await Promise.all([
      ctx.menu ?? availableMenu(restaurant.id),
      intent.action === "add" ? getDraft(conversationId) : undefined,
    ]);
    if (intent.action === "suggest") {
      const picks = menuSuggestions(intent, items, money);
      return recommendations(picks);
    }
    const lines = matchMenuRequest(intent, items);
    if (!lines) return null;
    const { romanUrdu } = intent;
    if (intent.action === "quote" || lines.some(line => line.unavailableOption)) return quote(lines, romanUrdu);

    const { item, quantity, option } = lines[0];
    if (!cartBefore) return null;
    const result = await appendDraftLine(conversationId, cartBefore, item, quantity, option ? [option.label] : [], item.options);
    const note = "error" in result ? result.error : romanUrdu ? "Cart mein add kar diya." : "Added to your cart.";
    return showCart(note);
  }
  async function showCart(note?: string) {
    const draft = await getDraft(conversationId);
    const summary = draft.items.length ? `${explainDraft(draft)}\n\nSubtotal ${money(cartSubtotal(draft.items))}` : "Your cart is empty.";
    const actions = draft.items.length ? [checkout, menu, pick("remove", "Remove an item"), cancel] : [menu, home];
    return save({ ...preferences, step: "cart" }, note ? `${note}\n\n${summary}` : summary, actions);
  }
  async function selectItem(id: string) {
    const item = await lookupMenuItem(restaurant.id, id);
    if (!item?.is_available) return showMenu(0, "That dish is unavailable right now.");
    return save({ ...preferences, step: "quantity", itemId: item.id }, `How many portions of ${item.name}? Choose below or type a quantity from 1 to 10.`,
      [1, 2, 3, 4, 5].map(number => pick(`qty:${number}`, String(number))));
  }
  async function showOptions(
    itemId: string, quantity: number, labels: string[], page = 0, note?: string,
    existingOptions?: Awaited<ReturnType<typeof menuOptions>>,
  ) {
    const [item, offered] = await Promise.all([
      lookupMenuItem(restaurant.id, itemId),
      existingOptions ?? menuOptions([itemId]),
    ]);
    if (!item?.is_available) return showMenu(0, "That dish is unavailable right now.");
    const selected = labels.length ? await resolveOptions(itemId, labels, offered) : [];
    const total = (item.price + (selected ?? []).reduce((sum, option) => sum + option.price, 0)) * quantity;
    const start = page * PAGE_SIZE;
    const options = offered.slice(start, start + PAGE_SIZE);
    const details = options.map(option => `${option.label}${option.price ? ` (+${money(option.price)})` : ""}`).join("\n");
    return save({ ...preferences, step: "options", itemId, quantity, labels, page }, [
      note, `${quantity} × ${item.name} · ${money(total)}`,
      offered.length ? "Tap an extra or removal to toggle it." : "This dish has no customizations.",
      details, labels.length ? `Selected: ${labels.join(", ")}.` : null,
    ].filter(Boolean).join("\n"), [
      ...options.map(option => pick(`option:${option.id}`, `${labels.includes(option.label) ? "✓ " : ""}${option.label}`)),
      ...navigation("options", page, offered.length > start + PAGE_SIZE), pick("add", "Add to cart"), menu,
    ]);
  }
  function available(mode: Fulfillment) {
    return mode === "delivery" ? restaurant.chat.delivery : restaurant.chat.pickup;
  }
  function chooseMode() {
    return save({ step: "mode" }, "How would you like to get your order?", [
      ...(restaurant.chat.delivery ? [pick("mode:delivery", "Delivery")] : []),
      ...(restaurant.chat.pickup ? [pick("mode:pickup", "Takeaway")] : []),
      ...(restaurant.chat.dineIn ? [{ id: "chat:dine-in", title: "Dine in by QR" }] : []),
      cart, help,
    ]);
  }
  function choosePayment(mode: Fulfillment, address: string) {
    return save({ step: "payment", mode, address }, "How would you like to pay?", [
      pick("pay:cod", mode === "pickup" ? "Cash on collection" : "Cash on delivery"),
      ...(restaurant.bankDetails ? [pick("pay:online_transfer", "Bank transfer")] : []), cart, pick("mode", "Change order type"),
    ]);
  }
  function chooseAddress(mode: Fulfillment) {
    return mode === "pickup"
      ? choosePayment(mode, restaurant.chat.location ?? "Collect at the restaurant")
      : save({ step: "address", mode }, "Type your full delivery address, including the street, area, and city.", [cart, pick("mode", "Change order type")]);
  }
  async function review(state: { mode: Fulfillment; address: string; payment: PaymentMethod }, note?: string) {
    const draft = await getDraft(conversationId);
    if (!draft.items.length) return showCart();
    if (!available(state.mode)) return chooseMode();
    if (state.payment === "online_transfer" && !restaurant.bankDetails) return choosePayment(state.mode, state.address);
    const fee = state.mode === "delivery" ? restaurant.deliveryFee : 0;
    const total = roundMoney(cartSubtotal(draft.items) + fee);
    const confirmation = randomUUID();
    return save({ ...state, step: "review", confirmation, items: draft.items, total }, [
      note, "Please check your order before placing it.", explainDraft(draft),
      `${state.mode === "pickup" ? "Collection" : "Delivery"}: ${state.address}`,
      `Payment: ${state.payment === "online_transfer" ? "Bank transfer" : state.mode === "pickup" ? "Cash on collection" : "Cash on delivery"}`,
      `Delivery fee: ${money(fee)} · Total: ${money(total)}`,
    ].filter(Boolean).join("\n\n"), [
      pick(`confirm:${confirmation}`, "Place order"), cart, pick("mode", "Change order type"),
      pick("payment", "Change payment"), ...(state.mode === "delivery" ? [pick("editAddress", "Edit address")] : []), cancel,
    ]);
  }

  if (!command && current?.step === "address" && current.mode === "delivery") {
    if (classifyMessage(text) || /^(options|cancel|location|hours|offers|talk to the team)$/.test(normalized)) return null;
    if (/\b(?:fee|charges?|cost|kitn[aiye])\b|چارج|کتن/iu.test(text)) {
      return save(current, "Delivery costs " + money(restaurant.deliveryFee) + ". When you're ready, send the street, area and city.", [cart, pick("mode", "Change order type")]);
    }
    if (!looksLikeAddress(text)) {
      return save(current, "Please send the full street address, area, and city so we know where to deliver.", [cart, pick("mode", "Change order type")]);
    }
    return save({ step: "confirmAddress", mode: "delivery", address: text.trim() },
      "Deliver to this address?\n" + text.trim(),
      [pick("useAddress", "Use this address"), pick("editAddress", "Edit address"), cart]);
  }
  if (!command && current?.step === "confirmAddress") {
    if (/^(yes|correct|confirm|haan|ji)$/.test(normalized)) return choosePayment("delivery", current.address);
    return chooseAddress("delivery");
  }
  // Only act on complete requests in browsing states, never during review,
  // address confirmation or payment. Keep the normal checkout and cart rules.
  if (!command && (!current || current.step === "menu" || current.step === "cart")) {
    const fact = factsIntent(text);
    if (fact === "collection") {
      const methods = restaurant.bankDetails ? "cash or bank transfer" : "cash";
      const pickup = restaurant.chat.pickup ? "You can pay cash when you collect your order." : "Pickup is unavailable right now.";
      const delivery = restaurant.chat.delivery ? " For delivery, you can pay by " + methods + "." : "";
      return { reply: pickup + delivery, choices: [menu, home, help] };
    }
    if (fact) {
      const { items } = ctx.menu ?? await availableMenu(restaurant.id);
      return recommendations(describeDishes(text, items, money));
    }
    const intent = menuIntent(text);
    if (intent) return typedMenu(intent);
  }
  if (!command && current?.step === "menu" && normalized.length <= 100) {
    const item = await lookupMenuItem(restaurant.id, text);
    if (item?.is_available && item.name.toLowerCase() === normalized) return selectItem(item.id);
  }
  if (!command && current?.step === "review" && !classifyMessage(text)
      && !/^(options|location|hours|offers|talk to the team)$/.test(normalized)) {
    return {
      reply: "Choose Place order to confirm, View cart to change something, or Cancel draft to clear it.",
      choices: [pick(`confirm:${current.confirmation}`, "Place order"), cart, cancel, help],
    };
  }
  if (current?.step === "quantity" && /^(?:[1-9]|10)$/.test(normalized)) command = pick(`qty:${normalized}`, normalized).id;
  if (!command?.startsWith("flow:")) return command ? { reply: "", customerText: command } : null;

  const [, action, value] = command.split(":");
  const page = /^\d{1,3}$/.test(value ?? "") ? Number(value) : 0;
  switch (action) {
    case "menu": return showMenu(page);
    case "item": if (UUID.test(value ?? "")) return selectItem(value); break;
    case "cart": return showCart();
    case "qty":
      if (current?.step === "quantity" && /^(?:[1-9]|10)$/.test(value ?? "")) {
        return showOptions(current.itemId, Number(value), []);
      }
      break;
    case "options":
      if (current?.step === "options") return showOptions(current.itemId, current.quantity, current.labels, page);
      break;
    case "option":
      if (current?.step === "options") {
        const offered = await menuOptions([current.itemId]);
        const chosen = offered.find(option => option.id === value);
        if (!chosen) return showOptions(current.itemId, current.quantity, current.labels, current.page, "That option is unavailable.", offered);
        const labels = current.labels.includes(chosen.label) ? current.labels.filter(label => label !== chosen.label) : [...current.labels, chosen.label];
        if (!await resolveOptions(current.itemId, labels, offered)) return showOptions(current.itemId, current.quantity, current.labels, current.page, "These options can't be combined.", offered);
        return showOptions(current.itemId, current.quantity, labels, current.page, undefined, offered);
      }
      break;
    case "add":
      if (current?.step === "options") {
        const result = await runTool("add_item", { menu_item_id: current.itemId, quantity: current.quantity, options: current.labels }, ctx) as { error?: string };
        return showCart(result.error ?? "Added to your cart.");
      }
      break;
    case "remove": {
      const draft = await getDraft(conversationId);
      const items = draft.items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      if (!items.length) return showCart();
      return save({ ...preferences, step: "remove", page }, "Choose the dish to remove from your cart.", [
        ...items.map(item => pick(`drop:${item.menu_item_id}`, item.name)),
        ...navigation("remove", page, draft.items.length > (page + 1) * PAGE_SIZE), cart,
      ]);
    }
    case "drop":
      if (current?.step === "remove" && UUID.test(value ?? "")) {
        const result = await runTool("remove_item", { menu_item_id: value }, ctx) as { error?: string };
        return showCart(result.error ?? "Removed from your cart.");
      }
      break;
    case "checkout": {
      const draft = await getDraft(conversationId);
      if (!draft.items.length) return showCart();
      if (draft.status === "on_hold") return save({ ...preferences, step: "cart" }, "Your cart is on hold.", [pick("resume", "Resume draft"), cancel]);
      if (!preferences.mode && (restaurant.chat.pickup || restaurant.chat.dineIn)) return chooseMode();
      const mode = preferences.mode ?? ctx.fulfillment;
      if (mode && available(mode)) return preferences.address ? choosePayment(mode, preferences.address) : chooseAddress(mode);
      return chooseMode();
    }
    case "resume": await runTool("resume_cart", {}, ctx); return showCart();
    case "mode":
      if ((value === "delivery" || value === "pickup") && available(value)) return chooseAddress(value);
      return chooseMode();
    case "useAddress":
      if (current?.step === "confirmAddress") return choosePayment("delivery", current.address);
      break;
    case "editAddress":
      if (current?.mode === "delivery") return chooseAddress("delivery");
      break;
    case "payment":
      if (current?.mode && current.address) return choosePayment(current.mode, current.address);
      break;
    case "pay":
      if (current?.step === "payment" && current.mode && current.address && (value === "cod" || value === "online_transfer")) {
        return review({ mode: current.mode, address: current.address, payment: value });
      }
      break;
    case "confirm":
      if (current?.step === "review" && current.confirmation === value && available(current.mode)) {
        const result = await placeOrder({
          restaurant, conversationId, customerRef: ctx.customerRef, channel: ctx.channel,
          deliveryAddress: current.address, fulfillment: current.mode, paymentMethod: current.payment,
          customerName: null, customerPhone: null,
          confirmation: { id: value, items: current.items, total: current.total },
        });
        if (result.ok) return { reply: orderConfirmationMessage(result.order, restaurant.currency, "english"), choices: [{ id: "chat:track", title: "Track order" }, help, home], customerText };
        if (result.reason === "customisation_changed") return review(current, "The cart or current prices changed. Please review the updated order.");
        if (result.reason === "online_transfer_unavailable") return choosePayment(current.mode, current.address);
        return { reply: "I couldn't save the order. Check Track order before retrying.", choices: [{ id: "chat:track", title: "Track order" }, cart, help], customerText };
      }
      if (UUID.test(value ?? "")) {
        const existing = await db().from("agent_orders").select("order_number").eq("conversation_id", conversationId)
          .eq("restaurant_id", restaurant.id).eq("guided_confirmation", value).maybeSingle();
        if (existing.error) throw existing.error;
        if (existing.data) return { reply: `Order #${existing.data.order_number} is already recorded. Choose Track order for its current status.`, choices: [{ id: "chat:track", title: "Track order" }, help] };
      }
      break;
    case "cancel":
      if (!(await getDraft(conversationId)).items.length) {
        return save(null, "There's no draft to cancel. If you need to cancel a submitted order, talk to the team.", [help, home]);
      }
      return save({ ...preferences, step: "cancel" }, "Clear the entire draft cart?", [pick("clear", "Yes, clear draft"), cart]);
    case "clear":
      if (current?.step === "cancel") {
        await saveDraft(conversationId, { items: [], status: "draft" });
        return save(null, "Your draft was cleared.", [menu, home]);
      }
      break;
  }
  return showCart("That choice has expired. Here’s your current cart.");
}
