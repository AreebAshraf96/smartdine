import "server-only";

import { cartSubtotal, getDraft, lookupMenuItem, roundMoney, saveDraft } from "./cart";
import { db } from "./db";
import { resolveOptions } from "./menuOptions";
import type { BankDetails, Restaurant } from "./restaurant";
import { sendWhatsApp } from "./whatsapp";
import type { DraftLine, PaymentMethod, PaymentStatus } from "@/types";

export type PlaceOrderInput = {
  restaurant: Restaurant;
  conversationId: string;
  customerRef: string;
  deliveryAddress: string;
  paymentMethod: PaymentMethod;
  customerName: string | null;
  customerPhone: string | null;
};

export type PlacedOrder = {
  orderNumber: number;
  paymentMethod: PaymentMethod;
  items: DraftLine[];
  subtotal: number;
  deliveryFee: number;
  totalAmount: number;
  deliveryAddress: string;
  bankDetails: BankDetails | null;
};

export type PlaceOrderResult =
  | { ok: true; order: PlacedOrder }
  | { ok: false; reason: PlaceOrderFailure };

export type PlaceOrderFailure =
  | "empty_cart"
  | "cart_on_hold"
  | "online_transfer_unavailable"
  | "save_failed"
  | "customisation_changed";

const INITIAL_PAYMENT_STATUS: Record<PaymentMethod, PaymentStatus> = {
  online_transfer: "pending_transfer",
  cod: "cod_pending",
};

/**
 * Turns the conversation's draft cart into a persisted order.
 *
 * The draft is cleared only after the order row has been saved. If the save
 * fails, the cart is left untouched and the caller is told the order was not
 * placed, so a customer is never given an order number (or asked to pay) for
 * an order that does not exist.
 */
export async function placeOrder(
  input: PlaceOrderInput
): Promise<PlaceOrderResult> {
  const { restaurant, conversationId, paymentMethod } = input;

  const draft = await getDraft(conversationId);
  if (draft.items.length === 0) {
    return { ok: false, reason: "empty_cart" };
  }
  if (draft.status === "on_hold") {
    return { ok: false, reason: "cart_on_hold" };
  }
  if (paymentMethod === "online_transfer" && !restaurant.bankDetails) {
    return { ok: false, reason: "online_transfer_unavailable" };
  }

  let changed = false;
  for (const line of draft.items) {
    if (!line.options?.length) continue;
    const current = await lookupMenuItem(restaurant.id, line.menu_item_id);
    const options = current?.is_available ? await resolveOptions(current.id, line.options.map(option => option.label)) : null;
    if (!current || !options) return { ok: false, reason: "customisation_changed" };
    const total = roundMoney(current.price + options.reduce((sum, option) => sum + option.price, 0));
    if (total !== line.unit_price) {
      line.unit_price = total;
      line.options = options;
      changed = true;
    }
  }
  if (changed) {
    await saveDraft(conversationId, draft);
    return { ok: false, reason: "customisation_changed" };
  }
  const subtotal = cartSubtotal(draft.items);
  const deliveryFee = restaurant.deliveryFee;
  const totalAmount = roundMoney(subtotal + deliveryFee);
  const customerPhone = input.customerPhone ?? input.customerRef;

  const { data, error } = await db()
    .from("agent_orders")
    .insert({
      restaurant_id: restaurant.id,
      conversation_id: conversationId,
      customer_ref: input.customerRef,
      customer_name: input.customerName,
      customer_phone: customerPhone,
      delivery_address: input.deliveryAddress,
      items: draft.items,
      subtotal,
      delivery_fee: deliveryFee,
      total_amount: totalAmount,
      payment_method: paymentMethod,
      payment_status: INITIAL_PAYMENT_STATUS[paymentMethod],
      order_status: "received",
    })
    .select("order_number")
    .single();

  if (error || typeof data?.order_number !== "number") {
    console.error("Order insert failed; cart kept intact", {
      conversationId,
      error: error?.message ?? "no order_number returned",
    });
    return { ok: false, reason: "save_failed" };
  }

  const order: PlacedOrder = {
    orderNumber: data.order_number,
    paymentMethod,
    items: draft.items,
    subtotal,
    deliveryFee,
    totalAmount,
    deliveryAddress: input.deliveryAddress,
    bankDetails: paymentMethod === "online_transfer" ? restaurant.bankDetails : null,
  };

  // The order is now real. A failure to clear the cart must not be reported
  // as a failed order, or the customer could place it a second time.
  try {
    await saveDraft(conversationId, { items: [], status: "draft" });
  } catch (err) {
    console.error(
      `Order #${order.orderNumber} saved but its draft could not be cleared`,
      err
    );
  }

  if (paymentMethod === "cod") {
    await notifyManagerOfCodOrder(restaurant, order, input.customerName, customerPhone);
  }

  return { ok: true, order };
}

async function notifyManagerOfCodOrder(
  restaurant: Restaurant,
  order: PlacedOrder,
  customerName: string | null,
  customerPhone: string
) {
  if (!restaurant.managerPhone) {
    console.error(
      `COD order #${order.orderNumber} placed but restaurant ${restaurant.id} has no manager_phone to alert`
    );
    return;
  }

  const { currency } = restaurant;
  const customer = customerName ? `${customerName} (${customerPhone})` : customerPhone;
  const itemLines = order.items
    .map(
      (item) =>
        `• ${item.quantity}x ${item.name} (${currency} ${roundMoney(item.unit_price * item.quantity)})`
    )
    .join("\n");

  const message = [
    `🛵 *NEW COD ORDER (#${order.orderNumber})*`,
    "",
    `*Customer:* ${customer}`,
    `*Address:* ${order.deliveryAddress}`,
    "*Items:*",
    itemLines,
    "",
    `*Subtotal:* ${currency} ${order.subtotal}`,
    `*Delivery Fee:* ${currency} ${order.deliveryFee}`,
    `*Total to Collect:* ${currency} ${order.totalAmount}`,
    "",
    "Please start preparing the food and assign a rider!",
  ].join("\n");

  try {
    await sendWhatsApp(restaurant.managerPhone, message);
  } catch (err) {
    console.error(`Failed to alert manager about COD order #${order.orderNumber}`, err);
  }
}
