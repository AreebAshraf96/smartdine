import { connection, NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

const PAGE_SIZE = 25;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await authenticateStaff(request);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });

    const page = Number(new URL(request.url).searchParams.get("page") ?? "0");
    if (!Number.isSafeInteger(page) || page < 0 || page > Math.floor(2147483647 / PAGE_SIZE) - 1) {
      return NextResponse.json({ error: "Invalid page" }, { status: 400, headers });
    }

    const restaurantIds = [...new Set(auth.memberships.map(membership => membership.restaurant_id))];
    const offset = page * PAGE_SIZE;
    const view = new URL(request.url).searchParams.get("view") ?? "live";
    if (view !== "live" && view !== "test") {
      return NextResponse.json({ error: "Invalid receipt view" }, { status: 400, headers });
    }
    const db = getSupabaseAdmin();
    const now = new Date().toISOString();
    const columns = "payment_id,order_id,restaurant_name,table_number,method,provider,currency,subtotal,tip_amount,total_amount,items,paid_at,expires_at";
    function loadReceipts(select: string) {
      const query = db.from("order_receipts").select(select)
        .in("restaurant_id", restaurantIds)
        .gt("expires_at", now)
        .order("paid_at", { ascending: false })
        .order("payment_id", { ascending: false })
        .range(offset, offset + PAGE_SIZE);
      return view === "test" ? query.in("provider", ["demo", "stripe_test", "chat_demo"])
        : query.or("provider.is.null,provider.not.in.(demo,stripe_test,chat_demo)");
    }
    const combined = await loadReceipts(`${columns},chat_order_number,delivery_fee`);
    const { data, error } = combined.error?.code === "42703" ? await loadReceipts(columns) : combined;

    if (error?.code === "PGRST205" || error?.code === "42P01") {
      return NextResponse.json({ error: "The receipts migration has not been applied to this database." }, { status: 503, headers });
    }
    if (error) throw error;
    const receipts = data ?? [];
    return NextResponse.json({ receipts: receipts.slice(0, PAGE_SIZE), hasMore: receipts.length > PAGE_SIZE }, { headers });
  } catch (error) {
    console.error("Staff receipts GET", error);
    return NextResponse.json({ error: "Unable to load receipts" }, { status: 500, headers });
  }
}
