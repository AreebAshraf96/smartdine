import { NextResponse } from "next/server";

import { answerMessage } from "@/lib/agent";
import { db } from "@/lib/db";
import {
  claimInboundEvent,
  markInboundEventProcessed,
  releaseInboundEvent,
} from "@/lib/inboundEvents";
import { getManagerPhone } from "@/lib/restaurant";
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
  } catch (err) {
    console.error(`Could not claim WhatsApp message ${id}; asking Meta to retry`, err);
    return "retry";
  }
  if (claim === "already_processed") return "done";
  if (claim === "in_progress") return "retry";

  try {
    await handleMessage(message, from);
  } catch (err) {
    console.error(`WhatsApp message ${id} failed; releasing it so Meta retries`, err);
    await releaseInboundEvent(PROVIDER, id);
    return "retry";
  }

  await markInboundEventProcessed(PROVIDER, id);
  return "done";
}

async function handleMessage(message: IncomingMessage, from: string) {
  if (message.type === "text" && message.text?.body) {
    const result = await answerMessage({
      channel: "whatsapp",
      customerRef: from,
      text: message.text.body,
    });
    await sendWhatsApp(from, result.reply);
    return;
  }

  if (message.type === "image" && message.image?.id) {
    await handlePaymentReceipt(from, message.image.id);
  }
  // Other message types (audio, location, ...) are not supported yet.
}

/** Treats an image as a payment screenshot for the customer's latest transfer order. */
async function handlePaymentReceipt(customerRef: string, mediaId: string) {
  const database = db();

  // verification_pending is included so a retried delivery, or a second
  // clearer screenshot, still reaches the same order.
  const { data: order, error: lookupError } = await database
    .from("agent_orders")
    .select("id, order_number, total_amount, restaurant_id, delivery_address, customer_name, customer_phone")
    .eq("customer_ref", customerRef)
    .in("payment_status", ["pending_transfer", "verification_pending"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (lookupError) {
    throw new Error(`Order lookup for receipt failed: ${lookupError.message}`);
  }

  if (!order) {
    await sendWhatsApp(
      customerRef,
      "We received your image! If you are ordering food, please let us know what dishes you would like from our menu."
    );
    return;
  }

  const receiptUrl = await storeReceipt(order.id, mediaId);

  const { error: updateError } = await database
    .from("agent_orders")
    .update({
      payment_status: "verification_pending",
      receipt_image_url: receiptUrl ?? `meta_media_id:${mediaId}`,
      updated_at: new Date().toISOString(),
    })
    .eq("id", order.id);

  if (updateError) {
    throw new Error(`Saving receipt for order #${order.order_number} failed: ${updateError.message}`);
  }

  await alertManagerOfReceipt(order, receiptUrl);

  await sendWhatsApp(
    customerRef,
    `Thank you! We have received your payment screenshot for Order #${order.order_number} (PKR ${order.total_amount}).\n\n` +
      "Our kitchen team is verifying the receipt and will dispatch your food shortly!"
  );
}

/** Copies the image into Supabase Storage. Returns null if that fails; the Meta media ID is kept instead. */
async function storeReceipt(orderId: string, mediaId: string): Promise<string | null> {
  try {
    const { buffer, mimeType } = await downloadWhatsAppMedia(mediaId);
    const storage = db().storage.from(RECEIPT_BUCKET);
    const fileName = `receipts/${orderId}_${Date.now()}.jpg`;

    const { error } = await storage.upload(fileName, buffer, { contentType: mimeType, upsert: true });
    if (error) throw error;

    return storage.getPublicUrl(fileName).data?.publicUrl ?? fileName;
  } catch (err) {
    console.error(`Could not store receipt image for order ${orderId}`, err);
    return null;
  }
}

async function alertManagerOfReceipt(
  order: {
    order_number: number;
    total_amount: number;
    restaurant_id: string;
    delivery_address: string;
    customer_name: string | null;
    customer_phone: string;
  },
  receiptUrl: string | null
) {
  const message =
    `🚨 *PAYMENT RECEIPT RECEIVED (#${order.order_number})*\n\n` +
    `*Customer:* ${order.customer_name || order.customer_phone}\n` +
    `*Amount to Verify:* PKR ${order.total_amount}\n` +
    `*Address:* ${order.delivery_address}\n` +
    `*Receipt Screenshot:* ${receiptUrl ?? "Received on WhatsApp"}\n\n` +
    "Please check your bank app and dispatch the order!";

  try {
    const managerPhone = await getManagerPhone(order.restaurant_id);
    if (managerPhone) {
      await sendWhatsApp(managerPhone, message);
    } else {
      console.error(
        `Receipt for order #${order.order_number} received but restaurant ${order.restaurant_id} has no manager_phone to alert`
      );
    }
  } catch (err) {
    console.error(`Failed to alert manager about receipt for order #${order.order_number}`, err);
  }
}
