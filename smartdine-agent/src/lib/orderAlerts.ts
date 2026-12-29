import "server-only";
import { randomUUID } from "node:crypto";
import { db, restaurantId } from "./db";
import { sendWhatsApp } from "./whatsapp";
import type { DraftLine } from "@/types";

type Job = {
  id: string; event: "manager_cod" | "cancelled" | "refunded"; attempts: number;
  number: number; to: string | null; amount: number; currency: string; lines: DraftLine[];
  customer: string | null; phone: string; address: string; fulfillment: string; status: string;
};

function notification(job: Job) {
  if (job.event === "cancelled") return `Order #${job.number} has been cancelled. No payment is due.`;
  if (job.event === "refunded") return `The restaurant has recorded a full refund of ${job.currency} ${job.amount} for Order #${job.number}. Please contact the team if you need help.`;
  return [
    `New cash order #${job.number}`,
    [job.customer, job.phone].filter(Boolean).join(" · "),
    `${job.fulfillment === "pickup" ? "Collection" : "Delivery"}: ${job.address}`,
    ...job.lines.map(line => `${line.quantity} × ${line.name}${line.special_instructions ? " · " + line.special_instructions : ""}`),
    `Total to collect: ${job.currency} ${job.amount}`,
  ].join("\n");
}

export async function drainOrderAlerts() {
  const database = db();
  const tenant = restaurantId();
  for (let retry = 0; retry < 10; retry++) {
    const worker = randomUUID();
    const { data, error } = await database.rpc("claim_chat_notification", { tenant, worker });
    if (error) throw error;
    const job = data as Job | null;
    if (!job) return;
    let delivered = false;
    try {
      if (job.event !== "manager_cod" || !["cancelled", "delivered"].includes(job.status)) {
        if (!job.to) throw new Error("Missing alert destination");
        await sendWhatsApp(job.to, notification(job), { required: true });
      }
      delivered = true;
    } catch {
      console.error("Chat alert queued for retry", job.number, job.event, job.attempts);
    }
    const delay = Math.min(3600, 15 * 2 ** Math.min(8, job.attempts - 1));
    const saved = await database.from("agent_notification_queue").update({
      claim: null,
      ...(delivered ? { sent_at: new Date().toISOString() } : { retry_at: new Date(Date.now() + delay * 1000).toISOString() }),
    }).eq("id", job.id).eq("claim", worker);
    if (saved.error) throw saved.error;
  }
}
