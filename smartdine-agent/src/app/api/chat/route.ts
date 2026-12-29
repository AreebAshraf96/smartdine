import { NextResponse } from "next/server";
import { answerMessage } from "@/lib/agent";
import { db, restaurantId } from "@/lib/db";
import { welcome } from "@/lib/guidedMenu";
import { getRestaurant } from "@/lib/restaurant";

const privateHeaders = { "Cache-Control": "private, no-store" };
const demoRef = /^demo-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Deliberately development-only: public chat requires abuse prevention and identity/session verification.
export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { error: "Demo chat disabled in production" },
      { status: 403 }
    );
  }

  try {
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) {
      return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
    }

    const raw = await req.text();
    if (raw.length > 50000) {
      return NextResponse.json({ error: "Too large" }, { status: 413 });
    }

    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid body" }, { status: 400 });
    }

    const record = body as Record<string, unknown>;
    const customerRef = record.customerRef;

    if (typeof customerRef !== "string" || !demoRef.test(customerRef)) {
      return NextResponse.json({ error: "Invalid customerRef" }, { status: 400 });
    }

    if (record.action === "resume" || record.action === "status") {
      const database = db();
      const { data: conversation, error } = await database.from("agent_conversations")
        .select("id")
        .eq("restaurant_id", restaurantId())
        .eq("channel", "web")
        .eq("customer_ref", customerRef)
        .maybeSingle();
      if (error) throw error;
      if (!conversation) {
        const messages = [];
        if (record.action === "resume") {
          const restaurant = await getRestaurant(restaurantId());
          const greeting = restaurant.isActive ? welcome(restaurant) : { reply: "This restaurant is currently unavailable." };
          messages.push({ role: "agent", text: greeting.reply, choices: "choices" in greeting ? greeting.choices : undefined });
        }
        return NextResponse.json({ messages, order: null }, { headers: privateHeaders });
      }

      const { data: order, error: orderError } = await database.from("agent_orders")
        .select("id, order_number, payment_status, order_status, fulfillment, updated_at")
        .eq("conversation_id", conversation.id)
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .limit(1).maybeSingle();
      if (orderError) throw orderError;
      const refund = order ? await database.from("order_refunds")
        .select("refunded_at").eq("payment_id", order.id).eq("provider", "chat_demo").maybeSingle() : null;
      if (refund?.error) throw refund.error;
      const support = await database.from("agent_support_cases").select("case_number,status,resolution,resolved_at")
        .eq("conversation_id", conversation.id).eq("restaurant_id", restaurantId())
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (support.error && !["PGRST205", "42P01"].includes(support.error.code)) throw support.error;
      const supportCase = support.data ?? null;
      const latest = order ? { ...order, refunded_at: refund?.data?.refunded_at ?? null } : null;
      if (record.action === "status") return NextResponse.json({ order: latest, supportCase }, { headers: privateHeaders });

      const { data: messages, error: messageError } = await database.from("agent_messages")
        .select("role, body, choices, created_at")
        .eq("conversation_id", conversation.id)
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .limit(100);
      if (messageError) throw messageError;
      return NextResponse.json({
        messages: (messages ?? []).reverse().map(message => ({
          role: message.role === "user" ? "customer" : "agent", text: message.body, choices: message.choices, createdAt: message.created_at,
        })),
        order: latest,
        supportCase,
      }, { headers: privateHeaders });
    }

    // Handle demo receipt upload action
    if (record.action === "upload_receipt") {
      const database = db();
      const tenant = restaurantId();
      const { data: latestOrder, error } = await database
        .from("agent_orders")
        .select("id, order_number, agent_conversations!inner(channel)")
        .eq("restaurant_id", tenant)
        .eq("agent_conversations.channel", "web")
        .eq("customer_ref", customerRef)
        .eq("order_status", "received")
        .eq("payment_status", "pending_transfer")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!latestOrder) {
        return NextResponse.json({ error: "No web demo order is awaiting a transfer receipt" }, { status: 404 });
      }

      const result = await database.from("agent_orders")
        .update({ payment_status: "verification_pending", updated_at: new Date().toISOString() })
        .eq("id", latestOrder.id).eq("restaurant_id", tenant).eq("order_status", "received").eq("payment_status", "pending_transfer")
        .select("id").maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) return NextResponse.json({ error: "Order payment status already changed" }, { status: 409 });

      return NextResponse.json({
        reply: `Demo receipt recorded for Order #${latestOrder.order_number}. Payment verification is pending.`,
        receiptUploaded: true,
      });
    }

    const text = record.text;
    if (typeof text !== "string") {
      return NextResponse.json({ error: "Invalid text field" }, { status: 400 });
    }

    return NextResponse.json(
      await answerMessage({ channel: "web", customerRef, text,
        eventId: typeof record.eventId === "string" && /^[\da-f-]{36}$/i.test(record.eventId) ? record.eventId : undefined })
    );
  } catch (err) {
    console.error("Chat API error:", err);
    return NextResponse.json(
      { error: "Unable to respond" },
      { status: 500 }
    );
  }
}
