"use client";

import { useEffect, useState } from "react";

type ChatOrder = {
  id: string;
  order_number: number;
  channel: "web" | "whatsapp";
  customer_name: string | null;
  delivery_address: string;
  items: { name: string; quantity: number; special_instructions?: string | null }[];
  total_amount: number;
  currency: string;
  payment_status: string;
  order_status: string;
  fulfillment: string;
  updated_at: string;
};

const endpoint = "/api/staff/orders/chat";
const button = "rounded-lg border px-3 py-2 text-sm disabled:opacity-50";

export default function StaffChatOrders({ token, includeActiveWhatsApp = true }: {
  token: string;
  includeActiveWhatsApp?: boolean;
}) {
  const [view, setView] = useState<"active" | "history">("active");
  const [orders, setOrders] = useState<ChatOrder[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    async function load() {
      try {
        const params = new URLSearchParams({ view });
        if (!includeActiveWhatsApp) params.set("channel", "web");
        const response = await fetch(`${endpoint}?${params}`, {
          headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Unable to load chat orders.");
        if (controller.signal.aborted) return;
        setOrders(data.orders);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Unable to load chat orders.");
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [view, token, busy, includeActiveWhatsApp]);

  async function update(order: ChatOrder, action: "dispatch" | "deliver" | "cancel") {
    if (busy) return;
    const pickup = order.fulfillment === "pickup";
    if (action === "cancel" && !window.confirm(`Cancel unpaid Order #${order.order_number}?`)) return;
    if (action === "deliver" && !window.confirm(
      `Confirm Order #${order.order_number} was ${pickup ? "collected" : "delivered"}${order.payment_status === "cod_pending" ? " and you collected the cash" : ""}.`
    )) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const response = await fetch(action === "cancel" ? "/api/staff/order-exceptions" : endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(action === "cancel" ? { chat: true, orderId: order.id, action }
          : { id: order.id, action, handoverConfirmed: action === "deliver" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to update the order.");
      if (action === "cancel") {
        setOrders(previous => previous?.filter(item => item.id !== order.id) ?? []);
        setNotice("Order cancelled.");
        return;
      }
      setOrders(previous => {
        if (action === "deliver" && view === "active") return previous?.filter(item => item.id !== order.id) ?? [];
        const orderStatus = action === "dispatch" ? "dispatched" : "delivered";
        return previous?.map(item => item.id === order.id ? { ...item, order_status: orderStatus } : item) ?? [];
      });
      setNotice(data.message);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Unable to update the order.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="mb-6 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-semibold">Chat orders</h2>
      <div className="flex gap-2">
        {(["active", "history"] as const).map(option => <button key={option} type="button"
          aria-pressed={view === option} disabled={busy}
          className={`${button} ${view === option ? "bg-black text-white" : "bg-white"}`}
          onClick={() => { if (view !== option) { setOrders(null); setLoadError(""); setView(option); } }}>
          {option === "active" ? "Active" : "Order history"}
        </button>)}
      </div>
    </div>
    {loadError && <p role="alert" className="text-sm text-red-700">{loadError}</p>}
    {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {!loadError && !orders && <p role="status" className="text-sm">Loading chat orders…</p>}
    {!loadError && orders?.length === 0 && <p className="rounded-xl border bg-white p-4 text-sm text-gray-600">
      {view === "history" ? "No chat orders in history." : "No chat orders ready for fulfillment."}
    </p>}
    <div className="grid gap-3 md:grid-cols-2">
      {orders?.map(order => {
        const pickup = order.fulfillment === "pickup";
        const status = pickup && order.order_status === "dispatched" ? "Ready to collect"
          : pickup && order.order_status === "delivered" ? "Collected" : order.order_status;
        const nextAction = order.order_status === "dispatched" ? "deliver" : "dispatch";
        return <article key={order.id} className="space-y-2 rounded-xl border bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Order #{order.order_number} · {order.channel === "web" ? "Browser demo" : "WhatsApp"}</h3>
            <span className="text-sm capitalize">{status}</span>
          </div>
          <p className="text-sm">{order.customer_name && `${order.customer_name} · `}{order.delivery_address}</p>
          <ul className="text-sm">
            {order.items.map((item, index) => <li key={index}>{item.quantity} × {item.name}{item.special_instructions && ` · ${item.special_instructions}`}</li>)}
          </ul>
          <p className="text-sm">
            {new Intl.NumberFormat(undefined, { style: "currency", currency: order.currency }).format(order.total_amount)}
            {" · "}{order.payment_status === "cod_pending" ? "Cash due on handover" : "Paid"}
          </p>
          {view === "history" && <p className="text-xs text-gray-600">{new Date(order.updated_at).toLocaleString()}</p>}
          {order.payment_status === "cod_pending" && ["received", "preparing"].includes(order.order_status) && (
            <button type="button" disabled={busy} className={button} onClick={() => void update(order, "cancel")}>Cancel unpaid order</button>
          )}
          {order.order_status !== "delivered" && <button type="button" disabled={busy} className={`${button} bg-black text-white`} onClick={() => void update(order, nextAction)}>
              {nextAction === "dispatch" ? pickup ? "Mark ready to collect" : "Mark dispatched" : pickup ? "Mark collected" : "Mark delivered"}
            </button>}
        </article>;
      })}
    </div>
  </section>;
}
