import { connection, NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { UUID } from "@/lib/customerOrderAccess";
import { getStripeTestConfig, paymentMinorUnits, STRIPE_TEST_PROVIDER } from "@/lib/stripeTest";

const headers = { "Cache-Control": "private, no-store" };
function reply(data: object, status = 200) { return NextResponse.json(data, { status, headers }); }
type Db = ReturnType<typeof getSupabaseAdmin>;

async function findChatOrders(db: Db, restaurants: string[], search: string, orderNumber: number | null) {
  const { data: links, error: linkError } = await db.from("agent_staff_restaurant_links")
    .select("agent_restaurant_id").in("restaurant_id", restaurants);
  if (linkError && ["PGRST205", "42P01"].includes(linkError.code)) return [];
  if (linkError) throw linkError;
  if (!links?.length) return [];

  let query = db.from("agent_orders").select(
    "id,order_number,order_status,payment_method,payment_status,total_amount,created_at,items,agent_restaurants!inner(name,currency),agent_conversations!inner(channel)",
  ).in("restaurant_id", links.map(link => link.agent_restaurant_id))
    .in("agent_conversations.channel", ["web", "whatsapp"]);
  if (orderNumber !== null) query = query.eq("order_number", orderNumber);
  else if (search) query = query.eq("id", search);

  type ChatOrder = {
    id: string; order_number: number; order_status: string; payment_method: string; payment_status: string;
    total_amount: number; created_at: string; items: { name: string; quantity: number }[];
    agent_restaurants: { name: string; currency: string };
    agent_conversations: { channel: "web" | "whatsapp" };
  };
  const { data, error } = await query.order("created_at", { ascending: false })
    .order("id").limit(40).overrideTypes<ChatOrder[], { merge: false }>();
  if (error) throw error;
  if (!data?.length) return [];
  const refunds = await db.from("order_refunds")
    .select("order_id,amount,currency,refunded_at,reason")
    .in("order_id", data.map(order => order.id)).in("restaurant_id", restaurants)
    .in("provider", ["chat_demo", "whatsapp"]);
  if (refunds.error) throw refunds.error;
  const refundsByOrder = new Map((refunds.data ?? []).map(refund => [refund.order_id, refund]));
  return (data ?? []).map(order => ({
    id: order.id, number: order.order_number, restaurant: order.agent_restaurants.name,
    source: order.agent_conversations.channel, status: order.order_status, created_at: order.created_at,
    items: order.items.map(({ name, quantity }) => ({ name, quantity })),
    refund: refundsByOrder.get(order.id),
    payment: {
      method: order.payment_method === "cod" ? "pay_waiter" : "bank_transfer",
      status: order.payment_status, currency: order.agent_restaurants.currency, total_amount: order.total_amount,
    },
  }));
}

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const { searchParams } = new URL(request.url);
    const ids = auth.memberships.map(member => member.restaurant_id);
    const searched = searchParams.get("orderId")?.trim() ?? "";
    const numberMatch = /^(?:order\s*)?#?\s*(\d+)$/i.exec(searched);
    const number = numberMatch ? Number(numberMatch[1]) : null;
    if ((number !== null && (!Number.isSafeInteger(number) || number < 1 || number > 2147483647))
      || (searched && number === null && !UUID.test(searched))) {
      return reply({ error: "Enter a chat order number, such as #5, or the full order ID." }, 400);
    }

    const db = getSupabaseAdmin();
    if (number !== null) return reply({ orders: await findChatOrders(db, ids, searched, number) });
    let query = db.from("orders").select("id,restaurant_id,status,created_at").in("restaurant_id", ids);
    if (searched) query = query.eq("id", searched);
    const [{ data: orders, error }, chatOrders] = await Promise.all([
      query.order("created_at", { ascending: false }).limit(40), findChatOrders(db, ids, searched, null),
    ]);
    if (error) throw error;
    if (!orders?.length) return reply({ orders: chatOrders });

    const orderIds = orders.map(order => order.id);
    const [payments, refunds, restaurants] = await Promise.all([
      db.from("order_payment_choices").select("id,order_id,method,provider,status,total_amount,currency").in("order_id", orderIds).in("restaurant_id", ids),
      db.from("order_refunds").select("order_id,amount,currency,refunded_at,reason").in("order_id", orderIds).in("restaurant_id", ids),
      db.from("restaurants").select("id,name").in("id", ids),
    ]);
    if (payments.error) throw payments.error;
    if (refunds.error) throw refunds.error;
    if (restaurants.error) throw restaurants.error;
    const qrOrders = orders.map(order => ({
      ...order,
      source: "qr",
      restaurant: restaurants.data?.find(restaurant => restaurant.id === order.restaurant_id)?.name,
      payment: payments.data?.find(payment => payment.order_id === order.id),
      refund: refunds.data?.find(refund => refund.order_id === order.id),
    }));
    return reply({ orders: [...qrOrders, ...chatOrders]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 40) });
  } catch (error) {
    console.error("Order exceptions GET", error);
    return reply({ error: "Unable to load order exceptions. Check that the operations migration has been applied." }, 500);
  }
}

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return reply({ error: "Invalid origin" }, 403);
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const raw = await request.text();
    if (raw.length > 2000) return reply({ error: "Request too large" }, 413);
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply({ error: "Invalid order action" }, 400);
    const { orderId, action, reason, cashReturned, chat, fundsReturned } = body as Record<string, unknown>;
    if (typeof orderId !== "string" || !UUID.test(orderId) || (action !== "cancel" && action !== "refund")) {
      return reply({ error: "Invalid order action" }, 400);
    }

    const db = getSupabaseAdmin();
    if (chat === true) {
      if (action === "cancel") {
        const current = await db.from("agent_orders").select("id,restaurant_id")
          .eq("id", orderId).maybeSingle();
        if (current.error) throw current.error;
        if (!current.data) return reply({ error: "Chat order not found." }, 404);
        const link = await db.from("agent_staff_restaurant_links").select("restaurant_id")
          .eq("agent_restaurant_id", current.data.restaurant_id)
          .in("restaurant_id", auth.memberships.map(member => member.restaurant_id)).maybeSingle();
        if (link.error) throw link.error;
        if (!link.data) return reply({ error: "Chat order not found." }, 404);
        const updated = await db.rpc("agent_update_managed_order", {
          tenant_id: current.data.restaurant_id, manager_id: auth.userId, target_order: orderId, action,
        }).maybeSingle();
        if (updated.error) throw updated.error;
        if (!updated.data) return reply({ error: "Order already changed. Only unpaid orders before dispatch can be cancelled. Review pending screenshots first." }, 409);
        return reply({ success: true });
      }
      if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 200) {
        return reply({ error: "Enter a refund reason (up to 200 characters)" }, 400);
      }
      const { data, error } = await db.rpc("record_chat_order_refund", {
        target_order: orderId, actor: auth.userId, refund_reason: reason.trim(), funds_returned: fundsReturned === true,
      });
      if (error && ["PGRST202", "42883"].includes(error.code)) {
        return reply({ error: "Apply SQL 016 to enable chat refunds." }, 503);
      }
      if (error) throw error;
      if (data === "recorded" || data === "already_refunded") return reply({ success: true });
      if (data === "not_found") return reply({ error: "Chat order not found." }, 404);
      if (data === "in_transit") return reply({ error: "This order is in transit. Confirm the handover before recording a refund." }, 409);
      if (data === "unpaid") return reply({ error: "Only a confirmed payment can be refunded." }, 409);
      if (data === "confirmation_required") return reply({ error: "Confirm the customer already received the full refund." }, 400);
      return reply({ error: "Unable to record the chat refund. Check the refund details." }, 400);
    }
    const { data: order, error } = await db.from("orders").select("id,restaurant_id,status")
      .eq("id", orderId).in("restaurant_id", auth.memberships.map(member => member.restaurant_id)).maybeSingle();
    if (error) throw error;
    if (!order) return reply({ error: "Order not found" }, 404);

    const { data: payment, error: paymentError } = await db.from("order_payment_choices")
      .select("id,method,provider,status,total_amount,currency")
      .eq("order_id", order.id).eq("restaurant_id", order.restaurant_id).maybeSingle();
    if (paymentError) throw paymentError;

    if (action === "cancel") {
      if (order.status === "served") return reply({ error: "A served order can be refunded, but cannot be cancelled" }, 409);
      let stripeExpired = false;
      if (payment?.status === "pending" && payment.provider === STRIPE_TEST_PROVIDER) {
        const config = getStripeTestConfig();
        const ref = await lookupStripeRef(db, payment.id);
        if (!config || !ref) return reply({ error: "Wait for the test checkout to expire before cancelling this order" }, 409);
        const session = await config.stripe.checkout.sessions.retrieve(ref.session_id);
        if (session.livemode || session.metadata?.smartdine_payment_id !== payment.id || session.metadata?.smartdine_order_id !== order.id) return reply({ error: "Checkout reference did not match" }, 409);
        stripeExpired = session.status === "expired";
        if (session.status === "open") {
          stripeExpired = (await config.stripe.checkout.sessions.expire(session.id)).status === "expired";
        }
      }
      const result = await db.rpc("cancel_smartdine_order", { target_order: order.id, target_restaurant: order.restaurant_id, stripe_expired: stripeExpired });
      if (result.error) throw result.error;
      if (!result.data) return reply({ error: "This order cannot be cancelled while a payment is open or a paid amount remains unrefunded" }, 409);
      return reply({ success: true });
    }

    if (!payment || payment.status !== "paid") return reply({ error: "Only confirmed payments can be refunded" }, 409);
    if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 200) return reply({ error: "Enter a refund reason (up to 200 characters)" }, 400);
    const prior = await db.from("order_refunds").select("payment_id").eq("payment_id", payment.id).maybeSingle();
    if (prior.error) throw prior.error;
    if (prior.data) return reply({ success: true });

    let stripeRefundId: string | null = null;
    let refundedAt = new Date().toISOString();
    if (payment.method === "pay_waiter") {
      if (cashReturned !== true) return reply({ error: "Confirm the customer already received the cash refund" }, 400);
    } else if (payment.provider === STRIPE_TEST_PROVIDER) {
      const config = getStripeTestConfig();
      const ref = await lookupStripeRef(db, payment.id);
      if (!config || !ref?.payment_intent_id) return reply({ error: "Stripe test payment reference is unavailable" }, 409);
      const intent = await config.stripe.paymentIntents.retrieve(ref.payment_intent_id);
      const amount = paymentMinorUnits(payment.total_amount);
      if (intent.livemode || intent.status !== "succeeded" || intent.currency !== payment.currency.toLowerCase() || intent.amount_received !== amount) {
        return reply({ error: "Stripe test payment did not match the recorded amount or currency" }, 409);
      }

      const existing = await config.stripe.refunds.list({ payment_intent: intent.id, limit: 100 });
      const matching = existing.data.find(refund => refund.amount === amount && refund.status === "succeeded");
      if (!matching && (existing.has_more || existing.data.some(refund => refund.status !== "failed" && refund.status !== "canceled"))) {
        return reply({ error: "Stripe already has a pending or partial refund for this payment. Check Stripe before retrying." }, 409);
      }
      const attempt = existing.data.filter(refund => refund.status === "failed" || refund.status === "canceled").length;
      const refund = matching ?? await config.stripe.refunds.create({
        payment_intent: intent.id, amount,
        metadata: { smartdine_payment_id: payment.id, smartdine_order_id: order.id },
      }, { idempotencyKey: `smartdine-full-refund-${payment.id}-${attempt}` });
      if (refund.status !== "succeeded") return reply({ error: "Stripe has not confirmed this refund yet. Check Stripe and refresh before retrying." }, 409);
      stripeRefundId = refund.id;
      refundedAt = new Date(refund.created * 1000).toISOString();
    } else if (payment.provider !== "demo") {
      return reply({ error: "This provider does not support refunds in SmartDine" }, 409);
    }

    const result = await db.from("order_refunds").upsert({
      payment_id: payment.id, order_id: order.id, restaurant_id: order.restaurant_id,
      amount: payment.total_amount, currency: payment.currency, method: payment.method,
      provider: payment.provider, stripe_refund_id: stripeRefundId,
      reason: reason.trim(), refunded_by: auth.userId, refunded_at: refundedAt,
    }, { onConflict: "payment_id", ignoreDuplicates: true });
    if (result.error) throw result.error;
    return reply({ success: true });
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid JSON" }, 400);
    console.error("Order exceptions POST", error);
    return reply({ error: "Unable to complete this action. Check the payment status before retrying." }, 500);
  }
}

async function lookupStripeRef(db: Db, paymentId: string) {
  const result = await db.from("stripe_test_checkout_refs").select("session_id,payment_intent_id").eq("payment_id", paymentId).maybeSingle();
  if (result.error) throw result.error;
  return result.data;
}
