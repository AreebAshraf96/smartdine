import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { db, restaurantId } from "@/lib/db";
import { sendWhatsApp } from "@/lib/whatsapp";
import { DELIVERED_ORDER_MESSAGE, DISPATCHED_ORDER_MESSAGE, VERIFIED_ORDER_MESSAGE } from "@/lib/orderConfirmation";

const headers = { "Cache-Control": "private, no-store" };
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const messages = {
  cancel: "Your unpaid order was cancelled.",
  approve: VERIFIED_ORDER_MESSAGE,
  reject: "The restaurant could not verify your payment. Please send a new screenshot.",
  dispatch: DISPATCHED_ORDER_MESSAGE,
  deliver: DELIVERED_ORDER_MESSAGE,
} as const;
type Action = keyof typeof messages;
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers });

async function canManage(userId: string) {
  const { data, error } = await db().from("agent_restaurant_managers").select("user_id")
    .eq("restaurant_id", restaurantId()).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function authorize(request: Request) {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return { error: reply({ error: "Sign in first" }, 401) };
  const { data, error } = await db().auth.getUser(token);
  if (error || !data.user) return { error: reply({ error: "Sign in again" }, 401) };
  if (!(await canManage(data.user.id))) return { error: reply({ error: "Manager access required" }, 403) };
  return { userId: data.user.id };
}

async function body(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return null;
  const raw = await request.text();
  if (raw.length > 4096) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

export async function POST(request: Request) {
  try {
    const input = await body(request);
    if (!input || typeof input.email !== "string" || typeof input.password !== "string") {
      return reply({ error: "Enter your email and password" }, 400);
    }
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return reply({ error: "Manager sign-in needs SUPABASE_PUBLISHABLE_KEY" }, 503);
    const auth = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data, error } = await auth.auth.signInWithPassword({ email: input.email.trim(), password: input.password });
    if (error || !data.session || !data.user) return reply({ error: "Unable to sign in" }, 401);
    if (!(await canManage(data.user.id))) return reply({ error: "Manager access required" }, 403);
    return reply({ token: data.session.access_token });
  } catch (error) {
    console.error("Agent manager sign-in", error);
    return reply({ error: "Manager sign-in unavailable. Check migration 006." }, 503);
  }
}

export async function GET(request: Request) {
  try {
    const auth = await authorize(request);
    if ("error" in auth) return auth.error;
    const tenant = restaurantId();
    const database = db();
    const id = new URL(request.url).searchParams.get("receipt");
    if (id) {
      if (!uuid.test(id)) return reply({ error: "Invalid order" }, 400);
      const { data, error } = await database.from("agent_orders").select("receipt_storage_path, agent_conversations!inner(channel)")
        .eq("restaurant_id", tenant).eq("id", id).neq("agent_conversations.channel", "whatsapp").maybeSingle();
      if (error) throw error;
      if (!data?.receipt_storage_path) return reply({ error: "No uploaded screenshot for this order" }, 404);
      const signed = await database.storage.from("agent-receipts").createSignedUrl(data.receipt_storage_path, 300);
      if (signed.error) throw signed.error;
      return reply({ url: signed.data.signedUrl });
    }
    const columns = "id,order_number,customer_name,delivery_address,items,subtotal,delivery_fee,total_amount,payment_method,payment_status,order_status,receipt_storage_path,fulfillment,agent_conversations!inner(channel)";
    const orders = database.from("agent_orders");
    const [pending, recent, restaurant] = await Promise.all([
      orders.select(columns).eq("restaurant_id", tenant).neq("agent_conversations.channel", "whatsapp").eq("payment_status", "verification_pending")
        .eq("order_status", "received").order("created_at").limit(100),
      orders.select(columns).eq("restaurant_id", tenant).neq("agent_conversations.channel", "whatsapp").neq("payment_status", "verification_pending")
        .order("created_at", { ascending: false }).limit(100),
      database.from("agent_restaurants").select("name,currency").eq("id", tenant).single(),
    ]);
    if (pending.error || recent.error || restaurant.error) throw pending.error ?? recent.error ?? restaurant.error;
    return reply({
      restaurant: restaurant.data,
      orders: [...(pending.data ?? []), ...(recent.data ?? [])].map(({ receipt_storage_path, ...order }) =>
        ({ ...order, hasReceipt: Boolean(receipt_storage_path) })),
    });
  } catch (error) {
    console.error("Agent manager queue", error);
    return reply({ error: "Unable to load the manager queue. Check migration 006." }, 503);
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await authorize(request);
    if ("error" in auth) return auth.error;
    const input = await body(request);
    const action = input?.action;
    if (!input || typeof input.id !== "string" || !uuid.test(input.id) || typeof action !== "string" || !Object.hasOwn(messages, action)) {
      return reply({ error: "Invalid order action" }, 400);
    }
    if (action === "deliver" && input.paymentConfirmed !== true) {
      return reply({ error: "Confirm the handover and collection of any cash due" }, 400);
    }
    const database = db();
    const tenant = restaurantId();
    const order = await database.from("agent_orders").select("id, agent_conversations!inner(channel)")
      .eq("id", input.id).eq("restaurant_id", tenant).neq("agent_conversations.channel", "whatsapp").maybeSingle();
    if (order.error) throw order.error;
    if (!order.data) return reply({ error: "WhatsApp orders are managed in the SmartDine staff dashboard" }, 404);
    const { data, error } = await database.rpc("agent_update_managed_order", {
      tenant_id: tenant, manager_id: auth.userId, target_order: input.id, action,
    }).maybeSingle<{ order_number: number; customer_ref: string; channel: string }>();
    if (error) throw error;
    if (!data) return reply({ error: "Order changed or this action is unavailable" }, 409);
    if (data.channel !== "whatsapp") return reply({ message: "Order updated." });
    try {
      await sendWhatsApp(data.customer_ref, `Order #${data.order_number}. ${messages[action as Action]}`, { required: true });
      return reply({ message: "Order updated and customer notified." });
    } catch (error) {
      console.error("Agent order notification failed", error);
      return reply({ message: "Order updated. WhatsApp notification failed, so contact the customer directly." });
    }
  } catch (error) {
    console.error("Agent manager action", error);
    return reply({ error: "Unable to update the order" }, 500);
  }
}
