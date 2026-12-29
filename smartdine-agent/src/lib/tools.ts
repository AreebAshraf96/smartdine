import "server-only";

import type OpenAI from "openai";

import {
  type MenuItem,
  roundMoney,
  MAX_UNITS_PER_ITEM,
  MAX_UNITS_PER_ORDER,
  cartQuantity,
  cartSubtotal,
  findDraftItem,
  getDraft,
  lookupMenuItem,
  saveDraft,
} from "./cart";
import { db } from "./db";
import { openSupportCase } from "./supportCases";
import { menuOptions, resolveOptions } from "./menuOptions";
import { looksLikeAddress } from "./address";
import { placeOrder, type PlaceOrderFailure, type PlacedOrder } from "./orders";
import type { Restaurant } from "./restaurant";
import type { Channel, Draft, Fulfillment, PaymentMethod } from "@/types";

export type ToolContext = {
  menu?: Awaited<ReturnType<typeof availableMenu>>;
  restaurant: Restaurant;
  conversationId: string;
  customerRef: string;
  fulfillment: Fulfillment | null;
  channel: Channel;
};

type ToolArgs = Record<string, unknown>;
type ToolHandler = (args: ToolArgs, ctx: ToolContext) => Promise<unknown>;

const NO_PARAMETERS = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

function defineTool(
  name: string,
  description: string,
  parameters: Record<string, unknown> = NO_PARAMETERS
): OpenAI.Chat.Completions.ChatCompletionTool {
  return { type: "function", function: { name, description, parameters } };
}

export const toolDefinitions: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  defineTool(
    "get_menu",
    "Retrieve the restaurant's currently available menu, prices and descriptions. Use before answering menu questions or adding food."
  ),
  defineTool(
    "add_item",
    "Add an item to the customer's draft cart. First retrieve its real ID from get_menu. Use this when the customer asks to add a dish.",
    {
      type: "object",
      properties: {
        menu_item_id: { type: "string", description: "Existing menu item UUID" },
        options: { type: "array", items: { type: "string" }, description: "Exact option labels from get_menu, such as Extra cheese or No onions." },
        quantity: {
          type: "integer",
          description: `Quantity from 1 to ${MAX_UNITS_PER_ITEM}`,
        },
      },
      required: ["menu_item_id", "quantity"],
      additionalProperties: false,
    }
  ),
  defineTool(
    "update_quantity",
    `Update or set the exact quantity of an existing item in the draft cart (from 0 to ${MAX_UNITS_PER_ITEM}). Setting quantity to 0 removes the item entirely. Use this when the customer wants to change, reduce, or remove extra portions.`,
    {
      type: "object",
      properties: {
        menu_item_id: {
          type: "string",
          description: "Menu item UUID already in the draft cart",
        },
        quantity: {
          type: "integer",
          description: `Target quantity from 0 to ${MAX_UNITS_PER_ITEM} (0 removes the item)`,
        },
      },
      required: ["menu_item_id", "quantity"],
      additionalProperties: false,
    }
  ),
  defineTool(
    "customize_item", "Replace the current customisations on a saved cart line. Preserve any unchanged options. Ask if unclear.",
    { type: "object", properties: {
      menu_item_id: { type: "string" },
      options: { type: "array", items: { type: "string" } },
    }, required: ["menu_item_id", "options"], additionalProperties: false }
  ),
  defineTool(
    "remove_item",
    "Remove an item entirely from the customer's draft cart.",
    {
      type: "object",
      properties: {
        menu_item_id: { type: "string", description: "Menu item UUID to remove" },
      },
      required: ["menu_item_id"],
      additionalProperties: false,
    }
  ),
  defineTool(
    "get_cart",
    "Retrieve the customer's current draft cart, quantity totals, subtotal and hold status."
  ),
  defineTool(
    "hold_cart",
    "Place the current draft order on hold. This does not confirm or submit the order."
  ),
  defineTool(
    "resume_cart",
    "Resume editing a draft cart that was previously placed on hold."
  ),
  defineTool(
    "create_order",
    "Place an explicitly requested order once items, quantities, and payment ('online_transfer' or 'cod') are clear. Delivery requires the customer's address. Takeaway uses the restaurant's pickup location and has no delivery fee. Only confirm an order if this returns success: true.",
    {
      type: "object",
      properties: {
        delivery_address: {
          type: "string",
          description: "The complete delivery address provided by the customer. Omit for takeaway.",
        },
        payment_method: {
          type: "string",
          enum: ["online_transfer", "cod"],
          description:
            "Payment method chosen by the customer: 'online_transfer' (Bank/Raast/EasyPaisa) or 'cod' (Cash on Delivery).",
        },
        reply_language: { type: "string", enum: ["english", "roman_urdu", "urdu"], description: "The customer’s established conversation language and script." },
        customer_name: {
          type: "string",
          description: "Customer name if known or provided in chat.",
        },
        customer_phone: {
          type: "string",
          description:
            "Customer phone number if provided (defaults to their WhatsApp contact).",
        },
      },
      required: ["payment_method"],
      additionalProperties: false,
    }
  ),
  defineTool(
    "request_human",
    "Open a support case for a complaint, refund request or request for a person. Give the customer the case number only after success. Never promise a refund or response time.",
    { type: "object", properties: {
      kind: { type: "string", enum: ["complaint", "refund", "handoff"] },
      summary: { type: "string", description: "Brief summary of what the customer needs, without payment credentials." },
      order_reference: { type: "string", description: "Order reference as supplied by the customer, if any." },
      reply_language: { type: "string", enum: ["english", "roman_urdu", "urdu"] },
    }, required: ["kind", "summary"], additionalProperties: false }
  ),
];

// ---------------------------------------------------------------------------
// Argument helpers
// ---------------------------------------------------------------------------

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function quantityInRange(value: unknown, min: number): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= MAX_UNITS_PER_ITEM
    ? value
    : null;
}

function parsePaymentMethod(value: unknown): PaymentMethod | null {
  return value === "online_transfer" || value === "cod" ? value : null;
}

function cartSnapshot(draft: Draft, message: string) {
  return {
    success: true,
    items: draft.items,
    subtotal: cartSubtotal(draft.items),
    message,
  };
}

const ON_HOLD_ERROR = {
  error: "The draft cart is on hold. Call resume_cart before changing it.",
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function availableMenu(tenant: string) {
  const query = () => db().from("agent_menu_items");
  const { data, error } = await query()
    .select("id, name, description, price, is_available, options:agent_menu_item_options(id,menu_item_id,label,kind,price)")
    .eq("restaurant_id", tenant).eq("is_available", true)
    .order("name").limit(100);
  if (error && !["PGRST200", "PGRST205", "42P01"].includes(error.code)) {
    throw new Error("Menu lookup failed: " + error.message);
  }

  // Older installations may not have the options relationship in PostgREST.
  let rows = data ?? [];
  if (error) {
    const plain = await query().select("id, name, description, price, is_available")
      .eq("restaurant_id", tenant).eq("is_available", true)
      .order("name").limit(100);
    if (plain.error) throw plain.error;
    const offered = await menuOptions((plain.data ?? []).map(item => item.id));
    rows = (plain.data ?? []).map(item => ({
      ...item, options: offered.filter(option => option.menu_item_id === item.id),
    }));
  }
  return {
    items: rows.map(item => ({
      ...item,
      price: Number(item.price),
      options: item.options.map(option => ({ ...option, price: Number(option.price) })),
    })),
    note: "These are the available items. Use the returned IDs when adding to the draft cart.",
  };
}

const getMenu: ToolHandler = async (_args, ctx) => ctx.menu ?? availableMenu(ctx.restaurant.id);

const getCart: ToolHandler = async (_args, { conversationId }) => {
  const draft = await getDraft(conversationId);
  return {
    ...draft,
    subtotal: cartSubtotal(draft.items),
    totalQuantity: cartQuantity(draft.items),
    note: "This is a draft order only. It has not been confirmed, paid or sent to a kitchen.",
  };
};

const requestHuman: ToolHandler = async (args, { restaurant, conversationId }) => {
  const summary = optionalString(args.summary);
  const kind = args.kind;
  if (!summary || (kind !== "complaint" && kind !== "refund" && kind !== "handoff")) {
    return { success: false, error: "Ask briefly what the customer needs help with." };
  }
  const number = await openSupportCase(restaurant, conversationId, kind, summary.slice(0, 1000),
    optionalString(args.order_reference)?.slice(0, 100) ?? null);
  const reply = args.reply_language === "roman_urdu"
    ? `Aap ki request save ho gayi hai. Case #${number}. Yahin aur details bhej sakte hain, team unhein dekh legi.`
    : args.reply_language === "urdu"
    ? `آپ کی درخواست درج ہو گئی ہے۔ کیس نمبر #${number}۔ مزید تفصیل یہیں بھیج سکتے ہیں۔`
    : `I’ve logged your request as case #${number}. You can send any extra details here for the team to review.`;
  return { success: true, escalated: true, customer_message: reply };
};

function setHoldStatus(status: Draft["status"], message: string): ToolHandler {
  return async (_args, { conversationId }) => {
    const draft = await getDraft(conversationId);
    draft.status = status;
    await saveDraft(conversationId, draft);
    return { success: true, status, items: draft.items, message };
  };
}

const addItem: ToolHandler = async (args, { restaurant, conversationId }) => {
  const id = optionalString(args.menu_item_id);
  const quantity = quantityInRange(args.quantity, 1);
  if (!id || quantity === null) {
    return { error: "Invalid item or quantity" };
  }

  const draft = await getDraft(conversationId);
  const menuItem = await lookupMenuItem(restaurant.id, id);
  if (!menuItem) {
    return {
      error: `Menu item "${id}" not found. Please check available menu items with get_menu.`,
    };
  }
  return appendDraftLine(conversationId, draft, menuItem, quantity, args.options);
};

export async function appendDraftLine(
  conversationId: string, draft: Draft, menuItem: MenuItem, quantity: number,
  labels: unknown, offered?: Awaited<ReturnType<typeof menuOptions>>,
) {
  if (draft.status === "on_hold") return ON_HOLD_ERROR;

  if (!menuItem.is_available) {
    return { error: "This item is currently unavailable." };
  }

  const existing = draft.items.find((item) => item.menu_item_id === menuItem.id);
  const selected = labels === undefined && existing ? existing.options ?? [] : await resolveOptions(menuItem.id, labels ?? [], offered);
  if (!selected) return { error: "These customisations are unavailable or conflict. Check the menu and ask what the customer wants." };
  if (existing && JSON.stringify(existing.options ?? []) !== JSON.stringify(selected)) {
    return { error: "This dish already has a different configuration. Ask before applying the same choices to all portions." };
  }
  const unitPrice = roundMoney(menuItem.price + selected.reduce((sum, option) => sum + option.price, 0));
  const nextQuantity = (existing?.quantity ?? 0) + quantity;

  if (nextQuantity > MAX_UNITS_PER_ITEM) {
    return { error: `Maximum ${MAX_UNITS_PER_ITEM} units of one menu item.` };
  }
  if (cartQuantity(draft.items) + quantity > MAX_UNITS_PER_ORDER) {
    return { error: `Maximum ${MAX_UNITS_PER_ORDER} items per draft order.` };
  }

  if (existing) {
    existing.quantity = nextQuantity;
    existing.unit_price = unitPrice;
  } else {
    draft.items.push({
      menu_item_id: menuItem.id,
      name: menuItem.name,
      quantity,
      unit_price: unitPrice,
      options: selected,
      special_instructions: selected.map(option => option.label).join(", "),
    });
  }

  await saveDraft(conversationId, draft);
  return cartSnapshot(draft, "Item added to the draft order.");
}

const updateQuantity: ToolHandler = async (args, { restaurant, conversationId }) => {
  const id = optionalString(args.menu_item_id);
  const quantity = quantityInRange(args.quantity, 0);
  if (!id || quantity === null) {
    return {
      error: `Invalid quantity (must be an integer from 0 to ${MAX_UNITS_PER_ITEM})`,
    };
  }

  const draft = await getDraft(conversationId);
  if (draft.status === "on_hold") return ON_HOLD_ERROR;

  const existing = findDraftItem(draft, id);

  if (quantity === 0) {
    if (!existing) return { error: "That item is not in the current draft." };
    draft.items = draft.items.filter(
      (item) => item.menu_item_id !== existing.menu_item_id
    );
  } else if (existing) {
    const otherUnits = cartQuantity(draft.items) - existing.quantity;
    if (otherUnits + quantity > MAX_UNITS_PER_ORDER) {
      return { error: `Maximum ${MAX_UNITS_PER_ORDER} items per draft order.` };
    }
    existing.quantity = quantity;
  } else {
    const menuItem = await lookupMenuItem(restaurant.id, id);
    if (!menuItem) return { error: `Menu item "${id}" not found.` };
    if (!menuItem.is_available) {
      return { error: "This item is currently unavailable." };
    }
    if (cartQuantity(draft.items) + quantity > MAX_UNITS_PER_ORDER) {
      return { error: `Maximum ${MAX_UNITS_PER_ORDER} items per draft order.` };
    }
    draft.items.push({
      menu_item_id: menuItem.id,
      name: menuItem.name,
      quantity,
      unit_price: menuItem.price,
    });
  }

  await saveDraft(conversationId, draft);
  return cartSnapshot(
    draft,
    quantity === 0 ? "Item removed from draft." : `Quantity updated to ${quantity}.`
  );
};

const customizeItem: ToolHandler = async (args, { restaurant, conversationId }) => {
  const id = optionalString(args.menu_item_id);
  if (!id) return { error: "Choose a specific cart item." };
  const draft = await getDraft(conversationId);
  if (draft.status === "on_hold") return ON_HOLD_ERROR;
  const line = findDraftItem(draft, id);
  if (!line) return { error: "That item is not in the cart or the name is ambiguous." };
  const item = await lookupMenuItem(restaurant.id, line.menu_item_id);
  if (!item?.is_available) return { error: "This item is unavailable." };
  const selected = await resolveOptions(item.id, args.options);
  if (!selected) return { error: "These customisations are unavailable or conflict." };
  line.options = selected;
  line.special_instructions = selected.map(option => option.label).join(", ");
  line.unit_price = roundMoney(item.price + selected.reduce((sum, option) => sum + option.price, 0));
  await saveDraft(conversationId, draft);
  return cartSnapshot(draft, "Customisations and subtotal updated.");
};

const removeItem: ToolHandler = async (args, { conversationId }) => {
  const id = optionalString(args.menu_item_id);
  if (!id) return { error: "Invalid menu item ID" };

  const draft = await getDraft(conversationId);
  if (draft.status === "on_hold") return ON_HOLD_ERROR;

  const target = findDraftItem(draft, id);
  if (!target) return { error: "That item is not in the current draft." };

  draft.items = draft.items.filter(
    (item) => item.menu_item_id !== target.menu_item_id
  );
  await saveDraft(conversationId, draft);
  return cartSnapshot(draft, "Item removed from the draft.");
};

const ORDER_FAILURE_MESSAGES: Record<PlaceOrderFailure, string> = {
  empty_cart:
    "The cart is empty, so no order was placed. Ask the customer what they would like to order.",
  cart_on_hold:
    "The cart is on hold, so no order was placed. Call resume_cart first if the customer wants to check out.",
  online_transfer_unavailable:
    "Online transfer is not set up for this restaurant, so no order was placed. Offer Cash on Delivery instead.",
  customisation_changed: "An option or price changed. Check the live menu and cart, then ask the customer to confirm the revised choices or total before placing the order.",
  save_failed:
    "The order could NOT be saved and has NOT been placed. The cart is unchanged. Apologise, tell the customer the order did not go through, and offer to try again or to connect them with the team (request_human). Do not give an order number or payment details.",
};

const createOrder: ToolHandler = async (args, ctx) => {
  const isPickup = ctx.fulfillment === "pickup";
  if (!ctx.fulfillment || (isPickup ? !ctx.restaurant.chat.pickup : !ctx.restaurant.chat.delivery)) {
    return { success: false, error: "This order type is unavailable. Ask the customer to type OPTIONS and choose an available order type." };
  }
  const deliveryAddress = isPickup
    ? ctx.restaurant.chat.location ?? "Collect at the restaurant"
    : optionalString(args.delivery_address);
  if (!deliveryAddress || (!isPickup && !looksLikeAddress(deliveryAddress))) {
    return { success: false, error: "Delivery address is required to place an order." };
  }

  const paymentMethod = parsePaymentMethod(args.payment_method);
  if (!paymentMethod) {
    return {
      success: false,
      error: "payment_method must be 'online_transfer' or 'cod'. Ask the customer to choose.",
    };
  }

  const result = await placeOrder({
    restaurant: ctx.restaurant,
    conversationId: ctx.conversationId,
    customerRef: ctx.customerRef,
    deliveryAddress,
    fulfillment: ctx.fulfillment,
    channel: ctx.channel,
    paymentMethod,
    customerName: optionalString(args.customer_name),
    customerPhone: optionalString(args.customer_phone),
  });

  if (!result.ok) {
    return {
      success: false,
      error: result.reason,
      instruction: ORDER_FAILURE_MESSAGES[result.reason],
    };
  }

  const { order } = result;
  const summary = {
    success: true,
    order_number: order.orderNumber,
    payment_method: order.paymentMethod,
    subtotal: order.subtotal,
    delivery_fee: order.deliveryFee,
    total_amount: order.totalAmount,
    delivery_address: order.deliveryAddress,
    customer_message: orderConfirmationMessage(order, ctx.restaurant.currency, args.reply_language),
  };

  if (!order.bankDetails) {
    return {
      ...summary,
      instruction: "Confirm the order using customer_message.",
    };
  }

  return {
    ...summary,
    bank_details: {
      account_title: order.bankDetails.accountTitle,
      account_number: order.bankDetails.accountNumber,
      bank_name: order.bankDetails.bankName,
      amount_to_transfer: order.totalAmount,
    },
    instruction:
      "Confirm the order and give the payment instructions using customer_message, keeping the bank details and amount exactly as written.",
  };
};

/** Customer-facing confirmation, also used if the model returns no text. */
export function orderConfirmationMessage(order: PlacedOrder, currency: string, language: unknown): string {
  const total = `${currency} ${order.totalAmount}`;
  const bank = order.bankDetails;
  if (order.fulfillment === "pickup") {
    const pickup = language === "roman_urdu"
      ? `Ji, aap ka takeaway order #${order.orderNumber} lag gaya. Order ${order.deliveryAddress} se collect kar lein. Total ${total} hai.`
      : language === "urdu"
      ? `آپ کا ٹیک اوے آرڈر #${order.orderNumber} درج ہو گیا ہے۔ اسے ${order.deliveryAddress} سے لے لیں۔ کل رقم ${total} ہے۔`
      : `Takeaway order #${order.orderNumber}. Collection: ${order.deliveryAddress}. Total: ${total}.`;
    if (!bank) {
      const payment = language === "roman_urdu" ? "Order lete waqt payment kar dijiyega."
        : language === "urdu" ? "آرڈر لیتے وقت ادائیگی کر دیجیے۔"
        : "Please pay when you collect.";
      return `${pickup} ${payment}`;
    }
    return [
      pickup,
      `Please transfer the total to ${bank.accountTitle}, ${bank.accountNumber} (${bank.bankName}).`,
      "Send your payment screenshot here so the team can verify it.",
    ].join("\n");
  }

  if (language === "roman_urdu") {
    if (!bank) return `Ji, aap ka order #${order.orderNumber} confirm ho gaya. Delivery par ${total} rider ko de dijiyega. Address: ${order.deliveryAddress}`;
    return [
      `Ji, order #${order.orderNumber} lag gaya. Delivery mila kar total ${total} hai.`,
      `Account title: ${bank.accountTitle}`,
      `Account number: ${bank.accountNumber}`,
      `Bank / wallet: ${bank.bankName}`,
      "Transfer ke baad screenshot yahin bhej dein, please. Team payment check kar legi.",
    ].join("\n");
  }

  if (language === "urdu") {
    if (!bank) return `آپ کا آرڈر #${order.orderNumber} کنفرم ہو گیا ہے۔ ڈیلیوری پر رائیڈر کو ${total} ادا کر دیجیے۔ پتہ: ${order.deliveryAddress}`;
    return [
      `آپ کا آرڈر #${order.orderNumber} درج ہو گیا ہے۔ ڈیلیوری سمیت کل رقم ${total} ہے۔`,
      `اکاؤنٹ کا نام: ${bank.accountTitle}`,
      `اکاؤنٹ نمبر: ${bank.accountNumber}`,
      `بینک / والٹ: ${bank.bankName}`,
      "رقم بھیجنے کے بعد اسکرین شاٹ یہیں بھیج دیجیے۔ ہماری ٹیم ادائیگی چیک کرے گی۔",
    ].join("\n");
  }
  const amounts = `${currency} ${order.totalAmount} (Items: ${order.subtotal} + Delivery: ${order.deliveryFee})`;

  if (!bank) {
    return `Your order #${order.orderNumber} is confirmed for Cash on Delivery! Please pay the rider ${amounts} on delivery to ${order.deliveryAddress}.`;
  }

  return [
    `Your order #${order.orderNumber} has been placed. Please transfer ${amounts} to:`,
    `Account Title: ${bank.accountTitle}`,
    `Account Number: ${bank.accountNumber}`,
    `Bank / Wallet: ${bank.bankName}`,
    "",
    "Once transferred, please share the payment screenshot here in the chat. Our team will verify it and dispatch your order.",
  ].join("\n");
}

const handlers: Record<string, ToolHandler> = {
  get_menu: getMenu,
  get_cart: getCart,
  request_human: requestHuman,
  hold_cart: setHoldStatus("on_hold", "Draft order saved and placed on hold."),
  resume_cart: setHoldStatus("draft", "Draft order resumed. Items can now be modified."),
  add_item: addItem,
  update_quantity: updateQuantity,
  remove_item: removeItem,
  customize_item: customizeItem,
  create_order: createOrder,
};

export async function runTool(
  name: string,
  args: ToolArgs,
  ctx: ToolContext
): Promise<unknown> {
  const handler = handlers[name];
  return handler ? handler(args, ctx) : { error: `Unsupported agent action: ${name}` };
}
