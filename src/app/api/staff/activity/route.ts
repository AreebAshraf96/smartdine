import { connection, NextResponse } from "next/server";
import { authenticateStaff } from "@/lib/staffAuth";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { activitySections, type ActivityReadTimes } from "@/lib/staffActivitySections";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await authenticateStaff(request);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
    const params = new URL(request.url).searchParams;
    const seen: ActivityReadTimes = {};
    for (const section of activitySections) {
      const raw = params.get(section);
      if (!raw) continue;
      const time = Date.parse(raw);
      if (Number.isFinite(time) && time >= 0) seen[section] = new Date(Math.min(time, Date.now())).toISOString();
    }

    const { data, error } = await getSupabaseAdmin()
      .rpc("count_staff_dashboard_activity", { actor: auth.userId, seen });
    if (error && ["PGRST202", "42883"].includes(error.code)) {
      return NextResponse.json({ available: false, counts: {} }, { headers });
    }
    if (error) throw error;
    return NextResponse.json({ ...data, available: true }, { headers });
  } catch (error) {
    console.error("Staff dashboard activity", error);
    return NextResponse.json({ error: "Unable to load unread updates." }, { status: 500, headers });
  }
}
