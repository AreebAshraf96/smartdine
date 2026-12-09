import { connection, NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

const headers = { "Cache-Control": "private, no-store" };
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers });
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const migrationMissing = (code?: string) => code === "42P01" || code === "PGRST205";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const database = getSupabaseAdmin();
    const links = await database.from("agent_staff_restaurant_links").select("agent_restaurant_id")
      .in("restaurant_id", auth.memberships.map(member => member.restaurant_id));
    if (migrationMissing(links.error?.code)) return reply({ cases: [], setupNeeded: true });
    if (links.error) throw links.error;
    const ids = (links.data ?? []).map(link => link.agent_restaurant_id);
    if (!ids.length) return reply({ cases: [], setupNeeded: true });

    const id = new URL(request.url).searchParams.get("case");
    const fields = "id,case_number,kind,summary,order_reference,status,resolution,manager_alert,created_at,claimed_by";
    if (id) {
      if (!uuid.test(id)) return reply({ error: "Invalid case" }, 400);
      const selected = await database.from("agent_support_cases").select("conversation_id")
        .in("restaurant_id", ids).eq("id", id).maybeSingle();
      if (selected.error) throw selected.error;
      if (!selected.data) return reply({ error: "Case not found" }, 404);
      const messages = await database.from("agent_messages").select("id,role,body,created_at")
        .eq("conversation_id", selected.data.conversation_id).order("created_at", { ascending: false }).limit(50);
      if (messages.error) throw messages.error;
      return reply({ messages: (messages.data ?? []).reverse() });
    }

    const cases = database.from("agent_support_cases");
    const [active, resolved] = await Promise.all([
      cases.select(fields).in("restaurant_id", ids).neq("status", "resolved").order("created_at").limit(100),
      cases.select(fields).in("restaurant_id", ids).eq("status", "resolved").order("resolved_at", { ascending: false }).limit(25),
    ]);
    const error = active.error ?? resolved.error;
    if (migrationMissing(error?.code)) return reply({ cases: [], setupNeeded: true });
    if (error) throw error;
    return reply({ cases: [...(active.data ?? []), ...(resolved.data ?? [])].map(({ claimed_by, ...item }) =>
      ({ ...item, claimedByMe: claimed_by === auth.userId })) });
  } catch (error) {
    console.error("Support case lookup failed", error);
    return reply({ error: "Unable to load support cases" }, 500);
  }
}

export async function PATCH(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return reply({ error: "Invalid origin" }, 403);
    const auth = await authenticateStaff(request);
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const raw = await request.text();
    if (raw.length > 4000) return reply({ error: "Request too large" }, 413);
    const input = JSON.parse(raw) as { id?: unknown; action?: unknown; outcome?: unknown } | null;
    if (typeof input?.id !== "string" || !uuid.test(input.id) || (input.action !== "claim" && input.action !== "resolve")) {
      return reply({ error: "Invalid case action" }, 400);
    }
    const outcome = typeof input.outcome === "string" ? input.outcome.trim() : "";
    if (input.action === "resolve" && (!outcome || outcome.length > 1000)) {
      return reply({ error: "Enter a customer-facing outcome of up to 1,000 characters" }, 400);
    }
    const { data, error } = await getSupabaseAdmin().rpc("agent_transition_support_case", {
      actor: auth.userId, target: input.id, action: input.action, outcome,
    }).maybeSingle<{ case_number: number; channel: string; customer_ref: string }>();
    if (error) throw error;
    if (!data) return reply({ error: "This case changed or is unavailable to you" }, 409);
    if (input.action === "claim") return reply({ message: "Case claimed." });
    if (data.channel !== "whatsapp") return reply({ message: "Case resolved." });

    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phone = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phone) return reply({ message: "Case resolved. WhatsApp sending is not configured. Contact the customer directly." });
    try {
      const version = process.env.WHATSAPP_GRAPH_API_VERSION ?? "v23.0";
      const sent = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(phone)}/messages`, {
        method: "POST", signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp", to: data.customer_ref, type: "text",
          text: { body: `Update on SmartDine case #${data.case_number}. ${outcome}` },
        }),
      });
      if (!sent.ok) throw new Error(`WhatsApp returned ${sent.status}`);
      return reply({ message: "Case resolved and customer notified." });
    } catch (error) {
      console.error("Support case notification failed", data.case_number, error);
      return reply({ message: "Case resolved. WhatsApp delivery failed. Contact the customer directly." });
    }
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid JSON" }, 400);
    console.error("Support case transition failed", error);
    return reply({ error: "Unable to update the case" }, 500);
  }
}
