import { connection, NextResponse } from "next/server";
import { analyticsCalendar } from "@/lib/analyticsCalendar";
import { findCustomerOrder } from "@/lib/customerOrderAccess";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

type ReceiptItem = { special_instructions?: string; name: string; quantity: number; unit_price: number };

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

function restaurantTimeZone(restaurantId: string) {
  try {
    return analyticsCalendar(restaurantId).timeZone;
  } catch {
    return "Asia/Karachi";
  }
}

function paymentMethodLabel(provider: string | null, method: string) {
  if (provider === "stripe_test") return "Card (Stripe test)";
  if (provider === "demo") return "Card (simulated)";
  return method === "pay_waiter" ? "Cash" : "Card";
}

const STYLES = `
*{box-sizing:border-box}
body{margin:0;padding:2rem 1rem;background:#f4f4f5;color:#18181b;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.receipt{max-width:26rem;margin:0 auto;background:#fff;border-radius:16px;box-shadow:0 1px 3px rgba(0,0,0,.08),0 8px 24px rgba(0,0,0,.06);overflow:hidden}
header{padding:1.75rem 1.5rem 1.25rem;text-align:center;border-bottom:2px dashed #e4e4e7}
.eyebrow{margin:0;font-size:.75rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#71717a}
h1{margin:.35rem 0 .75rem;font-size:1.5rem;line-height:1.2}
.paid{display:inline-block;padding:.2rem .75rem;border-radius:999px;background:#dcfce7;color:#166534;font-size:.8rem;font-weight:700}
section{padding:1.25rem 1.5rem;border-bottom:2px dashed #e4e4e7}
dl{margin:0}
.meta div,.totals div{display:flex;justify-content:space-between;gap:1rem;padding:.2rem 0}
dt{color:#71717a}
dd{margin:0;font-weight:600;text-align:right}
table{width:100%;border-collapse:collapse}
th{padding:0 0 .5rem;font-size:.75rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#71717a;text-align:left}
td{padding:.45rem 0;vertical-align:top;border-top:1px solid #f4f4f5}
.qty{width:2.5rem;color:#71717a}
.num{text-align:right;white-space:nowrap}
.each{display:block;font-size:.8rem;color:#71717a}
.grand{margin-top:.4rem;padding-top:.6rem!important;border-top:1px solid #e4e4e7;font-size:1.15rem}
.grand dt,.grand dd{color:#18181b;font-weight:800}
footer{padding:1.25rem 1.5rem 1.5rem;text-align:center}
.thanks{margin:0;font-weight:700}
.small{margin:.35rem 0 0;font-size:.75rem;color:#a1a1aa}
@media print{body{background:#fff;padding:0}.receipt{box-shadow:none;max-width:none}.hint{display:none}}
`;

export async function GET(request: Request) {
  await connection();
  try {
    const query = new URL(request.url).searchParams;
    const order = await findCustomerOrder(request, query.get("orderId") ?? "", query.get("qrId") ?? "");
    if (!order) return NextResponse.json({ error: "Order not found for this table" }, { status: 404, headers });

    const { data: receipt, error } = await getSupabaseAdmin().from("order_receipts")
      .select("payment_id,restaurant_name,table_number,method,provider,currency,subtotal,tip_amount,total_amount,items,paid_at")
      .eq("order_id", order.id).eq("restaurant_id", order.restaurant_id)
      .gt("expires_at", new Date().toISOString()).maybeSingle();
    if (error?.code === "PGRST205" || error?.code === "42P01") {
      return NextResponse.json({ error: "Receipt downloads are not configured yet" }, { status: 503, headers });
    }
    if (error) throw error;
    if (!receipt) return NextResponse.json({ error: "This receipt is unpaid or expired" }, { status: 404, headers });

    const money = new Intl.NumberFormat("en-PK", {
      style: "currency", currency: receipt.currency, currencyDisplay: "code",
      minimumFractionDigits: 0, maximumFractionDigits: 2,
    });
    const format = (amount: number) => escapeHtml(money.format(Number(amount)));
    const paidAt = new Intl.DateTimeFormat("en-GB", {
      timeZone: restaurantTimeZone(order.restaurant_id),
      day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
    }).format(new Date(receipt.paid_at));
    const orderRef = order.id.slice(0, 8).toUpperCase();

    const itemRows = (receipt.items as ReceiptItem[]).map(item => `
        <tr>
          <td class="qty">${escapeHtml(item.quantity)}×</td>
          <td>${escapeHtml(item.name)}${item.special_instructions ? `<span class="each">${escapeHtml(item.special_instructions)}</span>` : ""}<span class="each">${format(item.unit_price)} each</span></td>
          <td class="num">${format(item.quantity * item.unit_price)}</td>
        </tr>`).join("");

    const tipRow = Number(receipt.tip_amount) > 0
      ? `<div><dt>Tip</dt><dd>${format(receipt.tip_amount)}</dd></div>` : "";

    const content = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Receipt · ${escapeHtml(receipt.restaurant_name)} · #${orderRef}</title>
<style>${STYLES}</style>
</head>
<body>
<main class="receipt">
  <header>
    <p class="eyebrow">Receipt</p>
    <h1>${escapeHtml(receipt.restaurant_name)}</h1>
    <span class="paid">✓ Paid</span>
  </header>
  <section>
    <dl class="meta">
      <div><dt>Date</dt><dd>${escapeHtml(paidAt)}</dd></div>
      <div><dt>Table</dt><dd>${escapeHtml(receipt.table_number ?? "—")}</dd></div>
      <div><dt>Order</dt><dd>#${escapeHtml(orderRef)}</dd></div>
      <div><dt>Payment</dt><dd>${escapeHtml(paymentMethodLabel(receipt.provider, receipt.method))}</dd></div>
    </dl>
  </section>
  <section>
    <table>
      <thead><tr><th scope="col" colspan="2">Item</th><th scope="col" class="num">Amount</th></tr></thead>
      <tbody>${itemRows}
      </tbody>
    </table>
  </section>
  <section>
    <dl class="totals">
      <div><dt>Subtotal</dt><dd>${format(receipt.subtotal)}</dd></div>${tipRow}
      <div class="grand"><dt>Total paid</dt><dd>${format(receipt.total_amount)}</dd></div>
    </dl>
  </section>
  <footer>
    <p class="thanks">Thank you for dining with us!</p>
    <p class="small">Payment reference ${escapeHtml(receipt.payment_id)}</p>
    <p class="small hint">To save as PDF, press Ctrl+P (or Share → Print on a phone).</p>
  </footer>
</main>
</body>
</html>`;

    return new Response(content, { headers: {
      ...headers, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Content-Disposition": `attachment; filename="smartdine-receipt-${orderRef}.html"`,
    } });
  } catch (error) {
    console.error("Customer receipt download", error);
    return NextResponse.json({ error: "Unable to download this receipt" }, { status: 500, headers });
  }
}
