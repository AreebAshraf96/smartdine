import "server-only";

export const VERIFIED_ORDER_MESSAGE = "Your payment has been verified and your order has been placed.";
export const DISPATCHED_ORDER_MESSAGE = "Your order has been dispatched.";
export const DELIVERED_ORDER_MESSAGE = "Your order has been delivered.";
export const READY_FOR_PICKUP_MESSAGE = "Your order is ready to collect.";
export const PICKED_UP_MESSAGE = "Your order has been collected.";

export async function sendWhatsApp(to: string, text: string, options: { required?: boolean } = {}) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const version = process.env.WHATSAPP_GRAPH_API_VERSION ?? "v23.0";
  if (!token || !phoneId) {
    if (options.required) throw new Error("WhatsApp sending is not configured");
    console.warn("WhatsApp credentials not set; skipping message");
    return;
  }
  const response = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}/messages`, {
    method: "POST", signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: text.slice(0, 4000) } }),
  });
  if (!response.ok) {
    throw new Error(`WhatsApp send failed: ${response.status}`);
  }
}
