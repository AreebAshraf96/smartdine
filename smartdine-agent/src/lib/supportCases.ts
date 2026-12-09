import "server-only";
import { db } from "./db";
import { sendWhatsApp } from "./whatsapp";
import type { Restaurant } from "./restaurant";

export async function openSupportCase(restaurant: Restaurant, conversationId: string, kind: string, summary: string, orderReference: string | null) {
  const database = db();
  const { data, error } = await database.rpc("agent_open_support_case", {
    tenant: restaurant.id, conversation: conversationId, category: kind,
    details: summary, order_ref: orderReference,
  }).maybeSingle<{ id: string; case_number: number; created: boolean }>();
  if (error) throw error;
  if (!data) throw new Error("Support case was not saved");

  if (data.created) {
    let state = "unconfigured";
    if (restaurant.managerPhone) {
      try {
        await sendWhatsApp(restaurant.managerPhone,
          `SmartDine case #${data.case_number}. A customer has requested support (${kind}). Open Support cases in the SmartDine staff dashboard.`, { required: true });
        state = "sent";
      } catch (error) {
        state = "failed";
        console.error("Support case manager alert failed", data.case_number, error);
      }
    }
    const saved = await database.from("agent_support_cases").update({ manager_alert: state })
      .eq("id", data.id).eq("restaurant_id", restaurant.id);
    if (saved.error) console.error("Could not save support alert status", data.case_number, saved.error);
  }
  return data.case_number;
}

export async function activeCaseNumber(restaurantId: string, conversationId: string) {
  const { data, error } = await db().from("agent_support_cases").select("case_number")
    .eq("restaurant_id", restaurantId).eq("conversation_id", conversationId).neq("status","resolved").maybeSingle();
  if (error && !["PGRST205", "42P01"].includes(error.code)) throw error;
  return data?.case_number ?? null;
}
