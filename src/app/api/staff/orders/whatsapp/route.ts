import { NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { sendWhatsApp } from "../../../../../../smartdine-agent/src/lib/whatsapp";
import {
  VERIFIED_ORDER_MESSAGE,
  DISPATCHED_ORDER_MESSAGE,
  DELIVERED_ORDER_MESSAGE,
  READY_FOR_PICKUP_MESSAGE,
  PICKED_UP_MESSAGE,
} from "../../../../../../smartdine-agent/src/lib/orderConfirmation";

const messages = {
  approve: VERIFIED_ORDER_MESSAGE,
  reject: "The restaurant could not verify your payment. Please send a new screenshot.",
  dispatch: DISPATCHED_ORDER_MESSAGE,
  deliver: DELIVERED_ORDER_MESSAGE,
} as const;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return reply({ error: "Invalid origin" }, 403);
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);

    const raw = await request.text();
    if (raw.length > 2000) return reply({ error: "Request too large" }, 413);
    const input = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof input?.id !== "string" || !uuid.test(input.id) ||
      typeof input.action !== "string" || (input.action !== "receipt" && !Object.hasOwn(messages, input.action))) {
      return reply({ error: "Invalid order action" }, 400);
    }

    const db = getSupabaseAdmin();
    const { data: order, error } = await db.from("smartdine_whatsapp_staff_orders")
      .select("id,agent_restaurant_id,receipt_storage_path,fulfillment")
      .eq("id", input.id).in("restaurant_id", auth.memberships.map(m => m.restaurant_id)).maybeSingle();
    if (error) throw error;
    if (!order) return reply({ error: "Order not found" }, 404);

    if (input.action === "receipt") {
      if (!order.receipt_storage_path) return reply({ error: "No screenshot is available" }, 404);
      const { data, error } = await db.storage.from("agent-receipts").createSignedUrl(order.receipt_storage_path, 300);
      if (error) throw error;
      return reply({ url: data.signedUrl });
    }
    if (input.action === "deliver" && input.paymentConfirmed !== true) {
      return reply({ error: "Confirm the handover and collection of any cash due" }, 400);
    }
    const result = await db.rpc("agent_update_managed_order", {
      tenant_id: order.agent_restaurant_id, manager_id: auth.userId, target_order: order.id, action: input.action,
    }).maybeSingle<{ order_number: number; customer_ref: string; channel: string }>();
    if (result.error) throw result.error;
    if (!result.data) return reply({ error: "The order changed or cannot make that transition" }, 409);
    const pickupMessage = order.fulfillment === "pickup"
      ? input.action === "dispatch" ? READY_FOR_PICKUP_MESSAGE : input.action === "deliver" ? PICKED_UP_MESSAGE : null
      : null;
    try {
      await sendWhatsApp(result.data.customer_ref,
        `Order #${result.data.order_number}. ${pickupMessage ?? messages[input.action as keyof typeof messages]}`,
        { required: true });
      return reply({ message: "Order updated and customer notified." });
    } catch (error) {
      console.error("WhatsApp order notification failed", error);
      return reply({ message: "Order updated. WhatsApp notification failed. Please contact the customer directly." });
    }
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid JSON" }, 400);
    console.error("Staff WhatsApp order action", error);
    return reply({ error: "Unable to update the WhatsApp order" }, 500);
  }
}
