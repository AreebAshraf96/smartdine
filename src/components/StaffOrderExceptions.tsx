"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type Payment = { method: string; provider: string | null; status: string; total_amount: number; currency: string };
type Order = {
  id: string; restaurant: string; status: string; created_at: string;
  source: "qr" | "web" | "whatsapp";
  number?: number;
  items?: { name: string; quantity: number }[];
  payment?: Payment; refund?: { amount: number; currency: string; reason: string; refunded_at: string };
};

async function request(path = "", body?: object) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Sign in again");
  const response = await fetch(`/api/staff/order-exceptions${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Unable to complete the request");
  return result;
}

export default function StaffOrderExceptions() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [search, setSearch] = useState("");
  const [lookup, setLookup] = useState("");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    void request(lookup ? `?orderId=${encodeURIComponent(lookup)}` : "")
      .then(result => { if (live) setOrders(result.orders); })
      .catch(error => { if (live) setError(error.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [lookup, reload]);

  async function change(order: Order, action: "refund" | "cancel") {
    const isCash = order.payment?.method === "pay_waiter";
    const chat = order.source !== "qr";
    const reason = action === "refund" ? window.prompt("Reason for full refund")?.trim() : undefined;
    if (action === "refund" && !reason) return;
    const reference = `Order #${order.number ?? order.id.slice(0, 8)}`;
    const amount = order.payment && new Intl.NumberFormat(undefined, {
      style: "currency", currency: order.payment.currency,
    }).format(order.payment.total_amount);
    const confirmation = action === "cancel" ? `Cancel ${reference}?`
      : order.source === "web" ? `Simulate a full refund of ${amount} for ${reference}? No money will move.`
      : order.source === "whatsapp" ? `Confirm you already returned ${amount} ${isCash ? "in cash" : "by bank transfer"} for ${reference}.`
      : isCash ? `Confirm you returned ${amount} in cash for ${reference}.`
      : `Issue a full refund of ${amount} for ${reference}?`;
    if (!window.confirm(confirmation)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request("", { orderId: order.id, action, reason, chat, cashReturned: !chat && isCash, fundsReturned: order.source === "whatsapp" });
      setMessage(action === "cancel" ? "Order cancelled." : order.source === "web" ? "Simulated refund recorded." : "Full refund recorded.");
      setReload(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to update the order");
    } finally { setBusy(false); }
  }

  return <section className="space-y-4">
    <h2 className="text-xl font-semibold">Refunds and cancellations</h2>
    <p className="text-sm text-gray-600">Find a chat order by its number, such as #5, or any order by its full order ID.</p>
    <form className="flex flex-wrap gap-2" onSubmit={event => {
      event.preventDefault();
      setError("");
      setMessage("");
      setOrders([]);
      setLoading(true);
      setLookup(search.trim());
      setReload(value => value + 1);
    }}>
      <input aria-label="Order number or full order ID" placeholder="Order #5 or full order ID" value={search} onChange={event => setSearch(event.target.value)} className="rounded border p-2" />
      <button disabled={busy} className="rounded border bg-white px-4">Find order</button>
    </form>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {message && <p role="status" className="text-green-700">{message}</p>}
    {loading && <p role="status">Finding orders…</p>}
    {!loading && !orders.length && !error && <p>{lookup ? "No matching order for your restaurants." : "No orders to show."}</p>}
    {orders.map(order => {
      const money = order.payment ? new Intl.NumberFormat(undefined, { style: "currency", currency: order.payment.currency }) : null;
      const paid = order.payment?.status === "paid" || (order.payment?.method === "bank_transfer" && order.payment.status === "verified");
      const chat = order.source !== "qr";
      const canCancel = chat
        ? ["received", "preparing"].includes(order.status) && ["cod_pending", "pending_transfer"].includes(order.payment?.status ?? "")
        : ["pending_approval", "received", "preparing", "ready"].includes(order.status) && (!paid || !!order.refund);
      const source = order.source === "web" ? "Browser demo" : order.source === "whatsapp" ? "WhatsApp" : "QR order";
      const method = order.payment?.method === "bank_transfer" ? "Bank transfer" : order.payment?.method === "pay_waiter" ? "Cash" : "Card";
      return <article className="space-y-2 rounded-lg border bg-white p-4" key={order.id}>
        <p className="font-semibold">Order #{order.number ?? order.id.slice(0, 8)} · {source} · {order.restaurant}</p>
        <p className="break-all text-xs">{order.id}</p>
        <p className="text-sm">{new Date(order.created_at).toLocaleString()} · {order.status.replaceAll("_", " ")}{order.payment && money ? ` · ${money.format(order.payment.total_amount)} · ${method} ${order.payment.status.replaceAll("_", " ")}` : ""}</p>
        {order.items?.length ? <p className="text-sm">{order.items.map(item => `${item.quantity} × ${item.name}`).join(", ")}</p> : null}
        {chat && order.payment?.status === "verification_pending" && <p className="text-sm">Review the transfer in Payments before cancelling.</p>}
        {chat && paid && !order.refund && <p className="text-sm text-gray-600">{order.status === "dispatched"
          ? "The order is in transit. Confirm the handover to enable a refund."
          : order.source === "web" ? "This refund is simulated."
          : "Return the funds through the original payment method before recording the refund here."}</p>}
        {order.refund && <p className="text-sm">{order.source === "web" ? "Simulated refund" : "Refunded"} {money?.format(order.refund.amount)} · {order.refund.reason}</p>}
        <div className="flex gap-2">
          {paid && !order.refund && (!chat || order.status !== "dispatched") && <button type="button" disabled={busy} className="rounded border px-3 py-1" onClick={() => void change(order, "refund")}>
            {order.source === "web" ? "Simulate full refund" : order.source === "whatsapp" ? "Record full refund" : "Full refund"}
          </button>}
          {canCancel && <button type="button" disabled={busy} className="rounded border px-3 py-1" onClick={() => void change(order, "cancel")}>Cancel order</button>}
        </div>
      </article>;
    })}
  </section>;
}
