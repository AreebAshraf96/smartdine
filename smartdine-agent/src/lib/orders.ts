import "server-only";

import { cartSubtotal, getDraft, lookupMenuItem, roundMoney, saveDraft } from "./cart";
import { db } from "./db";
import { resolveOptions } from "./menuOptions";
import type { BankDetails, Restaurant } from "./restaurant";
import { activeTurn } from "./turn";
import type { Channel, DraftLine, Fulfillment, PaymentMethod, PaymentStatus } from "@/types";

export type PlaceOrderInput = {
  restaurant: Restaurant;
  conversationId: string;
  customerRef: string;
  deliveryAddress: string;
  fulfillment: Fulfillment;
  paymentMethod: PaymentMethod;
  customerName: string | null;
  customerPhone: string | null;
  channel?: Channel;
  confirmation?: { id: string; items: DraftLine[]; total: number };
};

export type PlacedOrder = {
  orderNumber: number;
  paymentMethod: PaymentMethod;
  items: DraftLine[];
  subtotal: number;
  deliveryFee: number;
  totalAmount: number;
  deliveryAddress: string;
  fulfillment: Fulfillment;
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
 * Stages the conversation's draft cart into a persisted order.
 *
 * The turn transaction inserts the order and clears the draft alongside the final reply.
 */
export async function placeOrder(
  input: PlaceOrderInput
): Promise<PlaceOrderResult> {
  const { restaurant, conversationId, paymentMethod } = input;

  const draft = await getDraft(conversationId);
  if (input.confirmation && JSON.stringify(draft.items) !== JSON.stringify(input.confirmation.items)) {
    return { ok: false, reason: "customisation_changed" };
  }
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
    const current = await lookupMenuItem(restaurant.id, line.menu_item_id);
    const options = current?.is_available
      ? line.options?.length ? await resolveOptions(current.id, line.options.map(option => option.label)) : []
      : null;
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
  const deliveryFee = input.fulfillment === "pickup" ? 0 : restaurant.deliveryFee;
  const totalAmount = roundMoney(subtotal + deliveryFee);
  if (input.confirmation && totalAmount !== input.confirmation.total) {
    return { ok: false, reason: "customisation_changed" };
  }
  const customerPhone = input.customerPhone ?? input.customerRef;

  const turn = activeTurn();
  if (turn.order) throw new Error("Only one order can be placed per turn");
  const { data: orderNumber, error } = await db().rpc("reserve_chat_order_number");
  if (error || typeof orderNumber !== "number") throw new Error("Order number reservation failed");
  turn.order = {
    order_number: orderNumber, customer_name: input.customerName, customer_phone: customerPhone,
    delivery_address: input.deliveryAddress, fulfillment: input.fulfillment, items: draft.items,
    subtotal, delivery_fee: deliveryFee, total_amount: totalAmount, payment_method: paymentMethod,
    payment_status: INITIAL_PAYMENT_STATUS[paymentMethod], confirmation: input.confirmation?.id,
  };
  const order: PlacedOrder = {
    orderNumber,
    paymentMethod,
    items: draft.items,
    subtotal,
    deliveryFee,
    totalAmount,
    deliveryAddress: input.deliveryAddress,
    fulfillment: input.fulfillment,
    bankDetails: paymentMethod === "online_transfer" ? restaurant.bankDetails : null,
  };

  await saveDraft(conversationId, { items: [], status: "draft" });
  return { ok: true, order };
}
