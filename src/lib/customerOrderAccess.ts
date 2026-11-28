import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { ORDER_TOKEN_HEADER, ORDER_TOKEN_QUERY } from "@/lib/orderAccessToken";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Customers prove access to an order with a random token issued to the
// browser that placed it. The table QR code alone is not enough, because it
// is printed on the table for anyone to scan.

/** 32 random bytes, base64url-encoded without padding. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** Creates a new access token for an order. Only its hash is stored. */
export async function issueOrderAccessToken(orderId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const { error } = await getSupabaseAdmin()
    .from("order_access_tokens")
    .insert({ token_hash: hashToken(token), order_id: orderId });
  if (error) throw error;
  return token;
}

function readOrderToken(request: Request): string | null {
  const token =
    request.headers.get(ORDER_TOKEN_HEADER) ??
    new URL(request.url).searchParams.get(ORDER_TOKEN_QUERY);
  return token && TOKEN_PATTERN.test(token) ? token : null;
}

/** True when the request carries a valid access token for this order. */
export async function hasOrderAccess(request: Request, orderId: string): Promise<boolean> {
  const token = readOrderToken(request);
  if (!token) return false;

  const { data, error } = await getSupabaseAdmin()
    .from("order_access_tokens")
    .select("order_id")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (error) throw error;
  return data?.order_id === orderId;
}

async function findOrderAtQr(orderId: string, qrId: string) {
  if (!UUID.test(orderId) || !UUID.test(qrId)) return null;
  const db = getSupabaseAdmin();
  const { data: order, error: e1 } = await db.from("orders")
    .select("id,restaurant_id,table_session_id,status,total_amount")
    .eq("id", orderId).maybeSingle();
  if (e1) throw e1;
  if (!order?.table_session_id) return null;
  const { data: session, error: e2 } = await db.from("table_sessions")
    .select("table_id").eq("id", order.table_session_id).maybeSingle();
  if (e2) throw e2;
  if (!session?.table_id) return null;
  const { data: table, error: e3 } = await db.from("restaurant_tables")
    .select("qr_code_id,restaurant_id")
    .eq("id", session.table_id).maybeSingle();
  if (e3) throw e3;
  return table?.qr_code_id === qrId && table.restaurant_id === order.restaurant_id ? order : null;
}

/**
 * Returns the order only when it belongs to the scanned table AND the request
 * carries this order's access token. Returns null otherwise, without saying
 * which check failed.
 */
export async function findCustomerOrder(request: Request, orderId: string, qrId: string) {
  const order = await findOrderAtQr(orderId, qrId);
  if (!order || !(await hasOrderAccess(request, order.id))) return null;
  return order;
}
