import { NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { sendWhatsApp } from "../../../../../../smartdine-agent/src/lib/whatsapp";
import { VERIFIED_ORDER_MESSAGE } from "../../../../../../smartdine-agent/src/lib/orderConfirmation";

const transfers = "smartdine_pending_chat_transfers";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const reply = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function GET(request: Request) {
  try {
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const { data, error } = await getSupabaseAdmin().from(transfers)
      .select("id,order_number,customer_name,total_amount,receipt_storage_path,updated_at,currency,channel,items,delivery_address,delivery_fee,subtotal,fulfillment")
      .in("restaurant_id", auth.memberships.map(membership => membership.restaurant_id))
      .order("updated_at").order("id").limit(100);
    if (error && ["PGRST205", "42P01"].includes(error.code)) {
      return reply({ error: "Apply SQL 013 to enable bank transfer verification here." }, 503);
    }
    if (error?.code === "42703") return reply({ error: "Apply agent SQL 019 for itemized transfers." }, 503);
    if (error) throw error;
    return reply({ transfers: (data ?? []).map(({ receipt_storage_path, ...order }) => ({
      ...order, hasScreenshot: Boolean(receipt_storage_path),
    })) });
  } catch (error) {
    console.error("Staff chat payments GET", error);
    return reply({ error: "Unable to load bank transfers." }, 500);
  }
}

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return reply({ error: "Invalid origin" }, 403);
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);

    const input = await request.json() as Record<string, unknown> | null;
    const action = input?.action;
    if (typeof input?.id !== "string" || !uuid.test(input.id) ||
        (action !== "receipt" && action !== "approve" && action !== "reject")) {
      return reply({ error: "Invalid bank transfer action" }, 400);
    }

    const db = getSupabaseAdmin();
    const { data: order, error } = await db.from(transfers)
      .select("id,agent_restaurant_id,receipt_storage_path")
      .eq("id", input.id).in("restaurant_id", auth.memberships.map(membership => membership.restaurant_id))
      .maybeSingle();
    if (error) throw error;
    if (!order) return reply({ error: "This bank transfer is no longer pending." }, 404);

    if (action === "receipt") {
      if (!order.receipt_storage_path) return reply({ error: "No screenshot is available." }, 404);
      const signed = await db.storage.from("agent-receipts").createSignedUrl(order.receipt_storage_path, 300);
      if (signed.error) throw signed.error;
      return reply({ url: signed.data.signedUrl });
    }

    const result = await db.rpc("agent_update_managed_order", {
      tenant_id: order.agent_restaurant_id, manager_id: auth.userId, target_order: order.id, action,
    }).maybeSingle<{ order_number: number; customer_ref: string; channel: string }>();
    if (result.error) throw result.error;
    if (!result.data) return reply({ error: "This bank transfer was already reviewed or is no longer pending." }, 409);

    const approved = action === "approve";
    const status = approved ? "Payment verified." : "Payment rejected.";
    if (result.data.channel !== "whatsapp") return reply({ message: status });

    const message = approved ? VERIFIED_ORDER_MESSAGE
      : "The restaurant could not verify your payment. Please send a new screenshot.";
    try {
      await sendWhatsApp(result.data.customer_ref, `Order #${result.data.order_number}. ${message}`, { required: true });
      return reply({ message: `${status} Customer notified on WhatsApp.` });
    } catch (notificationError) {
      console.error("Chat payment notification", notificationError);
      return reply({ message: `${status} WhatsApp notification failed. Contact the customer directly.` });
    }
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid JSON" }, 400);
    console.error("Staff chat payments POST", error);
    return reply({ error: "Unable to update the bank transfer." }, 500);
  }
}
