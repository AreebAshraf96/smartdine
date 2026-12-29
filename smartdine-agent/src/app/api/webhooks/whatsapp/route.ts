import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { answerMessage } from "@/lib/agent";
import { db, restaurantId } from "@/lib/db";
import {
  claimInboundEvent,
  markInboundEventProcessed,
  releaseInboundEvent,
  saveInboundReply,
} from "@/lib/inboundEvents";
import { getManagerPhone } from "@/lib/restaurant";
import type { GuidedReply } from "@/lib/guidedMenu";
import {
  downloadWhatsAppMedia,
  sendWhatsApp,
  validMetaSignature,
} from "@/lib/whatsapp";

const PROVIDER = "whatsapp";
const MAX_BODY_LENGTH = 200_000;
const RECEIPT_BUCKET = "agent-receipts";

type IncomingMessage = {
  id?: string;
  from?: string;
  type?: string;
  text?: { body?: string };
  interactive?: { list_reply?: { id?: string }; button_reply?: { id?: string } };
  image?: { id?: string; mime_type?: string; caption?: string };
};

type Outcome = "done" | "retry";

/** Meta's webhook verification handshake. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (
    token &&
    query.get("hub.mode") === "subscribe" &&
    query.get("hub.verify_token") === token
  ) {
    return new Response(query.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

/**
 * Meta retries a delivery for up to 7 days whenever we respond with anything
 * other than 200. So: respond 200 only when every message in the payload was
 * handled (or had already been handled), and 500 when any message failed or is
 * still being processed by another delivery, so Meta sends it again.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  if (
    raw.length > MAX_BODY_LENGTH ||
    !validMetaSignature(raw, request.headers.get("x-hub-signature-256"))
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  let messages: IncomingMessage[];
  try {
    messages = extractMessages(JSON.parse(raw));
  } catch (err) {
    console.error("WhatsApp webhook payload could not be parsed", err);
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (messages.length && (!process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID)) {
    return NextResponse.json({ error: "WhatsApp sending is not configured" }, { status: 503 });
  }

  let needsRetry = false;
  for (const message of messages) {
    if ((await processMessage(message)) === "retry") needsRetry = true;
  }

  return needsRetry
    ? NextResponse.json({ error: "Some messages need a retry" }, { status: 500 })
    : NextResponse.json({ ok: true });
}

function extractMessages(event: unknown): IncomingMessage[] {
  const entries = (event as { entry?: { changes?: { value?: { messages?: IncomingMessage[] } }[] }[] })
    ?.entry ?? [];
  return entries.flatMap((entry) =>
    (entry.changes ?? []).flatMap((change) => change.value?.messages ?? [])
  );
}

async function processMessage(message: IncomingMessage): Promise<Outcome> {
  const { id, from } = message;
  if (!id || !from) return "done";

  let claim;
  try {
    claim = await claimInboundEvent(PROVIDER, id);
  } catch (error) {
    console.error("Could not claim WhatsApp message", id, error);
    return "retry";
  }
  if (claim.state !== "claimed") return claim.state === "already_processed" ? "done" : "retry";

  try {
    let reply = claim.reply;
    let choices = claim.choices;
    if (reply === null) {
      ({ reply, choices } = await handleMessage(message, from));
      await saveInboundReply(PROVIDER, id, claim.token, reply, choices);
    }
    await sendWhatsApp(from, reply, { required: true, choices });
    await markInboundEventProcessed(PROVIDER, id, claim.token);
    return "done";
  } catch (error) {
    console.error("WhatsApp message needs a retry", id, error);
    try {
      await releaseInboundEvent(PROVIDER, id, claim.token);
    } catch (releaseError) {
      console.error("Could not release WhatsApp message claim", id, releaseError);
    }
    return "retry";
  }
}

async function handleMessage(message: IncomingMessage, from: string): Promise<GuidedReply> {
  const text = message.type === "text" ? message.text?.body
    : message.type === "interactive" ? message.interactive?.list_reply?.id ?? message.interactive?.button_reply?.id
    : null;
  if (typeof text === "string" && text.trim()) {
    return answerMessage({ channel: "whatsapp", customerRef: from, text, eventId: message.id });
  }
  if (message.type === "image" && message.image?.id) return { reply: await handlePaymentReceipt(from, message.image.id) };
  return { reply: "Please type your message so I can help. If you are paying by bank transfer, send your payment screenshot as an image." };
}

/** Treats an image as a payment screenshot for the customer's latest transfer order. */
async function handlePaymentReceipt(customerRef: string, mediaId: string) {
  const database = db();

  // verification_pending is included so a retried delivery, or a second
  // clearer screenshot, still reaches the same order.
  const { data: order, error: lookupError } = await database
    .from("agent_orders")
    .select("id, order_number, total_amount, restaurant_id, delivery_address, customer_name, customer_phone, fulfillment, agent_conversations!inner(channel)")
    .eq("customer_ref", customerRef)
    .eq("restaurant_id", restaurantId())
    .eq("agent_conversations.channel", "whatsapp")
    .eq("order_status", "received")
    .in("payment_status", ["pending_transfer", "verification_pending"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lookupError) {
    throw new Error(`Order lookup for receipt failed: ${lookupError.message}`);
  }

  if (!order) {
    return "We received your image, but couldn't find a pending transfer order for this chat.";
  }

  const path = await storeReceipt(order.id, mediaId);
  if (!path) return "Please send a JPEG, PNG, or WebP screenshot under 5 MB.";
  const { data: updated, error: updateError } = await database
    .from("agent_orders")
    .update({
      payment_status: "verification_pending",
      receipt_storage_path: path,
      receipt_image_url: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id)
    .eq("restaurant_id", order.restaurant_id)
    .eq("order_status", "received")
    .in("payment_status", ["pending_transfer", "verification_pending"])
    .select("id")
    .maybeSingle();

  if (updateError) throw updateError;
  if (!updated) return "This payment is no longer awaiting a receipt. Please contact the restaurant if you need help.";

  const { data: signed, error: linkError } = await database.storage.from(RECEIPT_BUCKET).createSignedUrl(path, 3600);
  if (linkError || !signed?.signedUrl) throw new Error("Could not create a private receipt link");
  await alertManagerOfReceipt(order, signed.signedUrl);
  return `We received your payment screenshot for Order #${order.order_number}. The restaurant still needs to verify the payment.`;
}

async function storeReceipt(orderId: string, mediaId: string) {
  const { buffer, mimeType } = await downloadWhatsAppMedia(mediaId);
  const extension = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"]]).get(mimeType);
  if (!extension || buffer.byteLength > 5 * 1024 * 1024) return null;
  const fileId = createHash("sha256").update(mediaId).digest("hex");
  const path = `receipts/${orderId}/${fileId}.${extension}`;
  const result = await db().storage.from(RECEIPT_BUCKET).upload(path, buffer, { contentType: mimeType, upsert: true });
  if (result.error) throw result.error;
  return path;
}

async function alertManagerOfReceipt(
  order: {
    order_number: number;
    total_amount: number;
    restaurant_id: string;
    delivery_address: string;
    fulfillment: string;
    customer_name: string | null;
    customer_phone: string;
  },
  receiptUrl: string
) {
  const message =
    `🚨 *PAYMENT RECEIPT RECEIVED (#${order.order_number})*\n\n` +
    `*Customer:* ${order.customer_name || order.customer_phone}\n` +
    `*Amount to Verify:* PKR ${order.total_amount}\n` +
    `*${order.fulfillment === "pickup" ? "Collection" : "Address"}:* ${order.delivery_address}\n` +
    `*Receipt Screenshot (expires in 1 hour):* ${receiptUrl}\n\n` +
    "Please verify the transfer in your bank app before preparing the order.";

  const managerPhone = await getManagerPhone(order.restaurant_id);
  if (!managerPhone) throw new Error("Receipt manager phone is not configured");
  await sendWhatsApp(managerPhone, message, { required: true });
}
