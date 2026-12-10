import { NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { sendWhatsApp } from "../../../../../../smartdine-agent/src/lib/whatsapp";
import { DISPATCHED_ORDER_MESSAGE, DELIVERED_ORDER_MESSAGE } from "../../../../../../smartdine-agent/src/lib/orderConfirmation";

const relation = "smartdine_chat_staff_fulfillment";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function GET(request: Request) {
  try {
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const params = new URL(request.url).searchParams;
    const history = params.get("view") === "history";
    let orders = getSupabaseAdmin().from(relation)
      .select("id,order_number,channel,customer_name,delivery_address,items,total_amount,currency,payment_status,order_status,fulfillment,updated_at")
      .in("restaurant_id", auth.memberships.map(membership => membership.restaurant_id));
    if (!history) {
      orders = orders.neq("order_status", "delivered");
      if (params.get("channel") === "web") orders = orders.eq("channel", "web");
    }
    const { data, error } = await orders.order(history ? "updated_at" : "created_at", { ascending: !history })
      .order("id").limit(100);
    if (error && ["PGRST205", "42P01"].includes(error.code)) {
      return reply({ error: "Apply SQL 014 to enable chat orders and history here." }, 503);
    }
    if (error) throw error;
    return reply({ orders: data ?? [] });
  } catch (error) {
    console.error("Staff chat orders GET", error);
    return reply({ error: "Unable to load chat orders." }, 500);
  }
}

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return reply({ error: "Invalid origin" }, 403);
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);

    const body = await request.json() as Record<string, unknown> | null;
    const action = body?.action;
    if (typeof body?.id !== "string" || !uuid.test(body.id) || (action !== "dispatch" && action !== "deliver")) {
      return reply({ error: "Invalid chat order action." }, 400);
    }
    if (action === "deliver" && body.handoverConfirmed !== true) {
      return reply({ error: "Confirm the handover and collection of any cash due." }, 400);
    }
    const db = getSupabaseAdmin();
    const order = await db.from(relation).select("id,agent_restaurant_id,fulfillment")
      .eq("id", body.id).in("restaurant_id", auth.memberships.map(membership => membership.restaurant_id))
      .neq("order_status", "delivered").maybeSingle();
    if (order.error) throw order.error;
    if (!order.data) return reply({ error: "This order is no longer in the active queue." }, 404);

    const result = await db.rpc("agent_update_managed_order", {
      tenant_id: order.data.agent_restaurant_id, manager_id: auth.userId, target_order: order.data.id, action,
    }).maybeSingle<{ order_number: number; customer_ref: string; channel: string }>();
    if (result.error) throw result.error;
    if (!result.data) return reply({ error: "The order changed or this action is unavailable." }, 409);
    if (result.data.channel !== "whatsapp") return reply({ message: "Order updated." });

    const pickup = order.data.fulfillment === "pickup";
    const update = action === "dispatch"
      ? pickup ? "Your order is ready to collect." : DISPATCHED_ORDER_MESSAGE
      : pickup ? "Your order has been collected." : DELIVERED_ORDER_MESSAGE;
    try {
      await sendWhatsApp(result.data.customer_ref, `Order #${result.data.order_number}. ${update}`, { required: true });
      return reply({ message: "Order updated and customer notified on WhatsApp." });
    } catch (error) {
      console.error("Chat order WhatsApp notification", error);
      return reply({ message: "Order updated. WhatsApp notification failed. Contact the customer directly." });
    }
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid JSON" }, 400);
    console.error("Staff chat orders POST", error);
    return reply({ error: "Unable to update the chat order." }, 500);
  }
}
