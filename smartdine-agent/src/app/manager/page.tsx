"use client";
import { useEffect, useState, type FormEvent } from "react";

type Order = {
  id: string; order_number: number; customer_name: string | null; delivery_address: string;
  fulfillment: string;
  items: { name: string; quantity: number; unit_price: number; options?: { label: string; price: number }[]; special_instructions?: string }[];
  subtotal: number; delivery_fee: number; total_amount: number;
  payment_method: string; payment_status: string; order_status: string; hasReceipt: boolean;
};
type Queue = { restaurant: { name: string; currency: string }; orders: Order[] };

async function request<T>(method = "GET", token = "", data?: object, query = ""): Promise<T> {
  const response = await fetch("/api/manager" + query, {
    method, cache: "no-store",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Unable to complete request");
  return result;
}

export default function ManagerQueue() {
  const [token, setToken] = useState("");
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let active = true;
    void request<Queue>("GET", token).then(data => { if (active) setQueue(data); })
      .catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [token]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try { setToken((await request<{ token: string }>("POST", "", Object.fromEntries(data))).token); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  async function act(order: Order, action: string) {
    const question = action === "cancel" ? "Cancel this unpaid order?" : action === "approve" ? "Confirm you verified the transfer in your bank account."
      : action === "reject" ? "Reject this screenshot and ask for a new one?"
      : action === "deliver" && order.payment_method === "cod" ? "Confirm the handover and that you collected the cash."
      : action === "deliver" ? `Confirm handover of Order #${order.order_number}?`
      : `Update Order #${order.order_number} to ${order.fulfillment === "pickup" ? "ready to collect" : "dispatched"}?`;
    if (!window.confirm(question)) return;
    setBusy(true); setError(""); setStatus("");
    try {
      const result = await request<{ message: string }>("PATCH", token, { id: order.id, action, paymentConfirmed: action === "deliver" });
      setStatus(result.message);
      setQueue(await request<Queue>("GET", token));
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  async function openReceipt(order: Order) {
    const tab = window.open("about:blank", "_blank");
    if (!tab) { setError("Allow pop-ups to view the receipt."); return; }
    tab.opener = null;
    try { tab.location.href = (await request<{ url: string }>("GET", token, undefined, `?receipt=${encodeURIComponent(order.id)}`)).url; }
    catch (error) { tab.close(); setError((error as Error).message); }
  }

  const button = "rounded border border-current px-3 py-1 disabled:opacity-50";
  const input = "block w-full rounded border border-current bg-transparent p-2";
  const pending = queue?.orders.filter(order => order.payment_status === "verification_pending");
  const other = queue?.orders.filter(order => order.payment_status !== "verification_pending");

  function card(order: Order) {
    const pickup = order.fulfillment === "pickup";
    const status = pickup && order.order_status === "dispatched" ? "ready to collect"
      : pickup && order.order_status === "delivered" ? "collected" : order.order_status.replaceAll("_", " ");
    const canDispatch = ["received", "preparing"].includes(order.order_status)
      && (["verified", "paid"].includes(order.payment_status) || order.payment_status === "cod_pending");
    return <article key={order.id} className="space-y-2 rounded-lg border border-current/25 p-4">
      <h3 className="font-semibold">Order #{order.order_number} · {queue?.restaurant.currency} {Number(order.total_amount).toFixed(2)}</h3>
      <p className="text-sm">{pickup ? "Takeaway" : "Delivery"} · {status} · {order.payment_status.replaceAll("_", " ")}</p>
      <ul className="text-sm">
        {order.items.map((item, index) => <li key={index}>
          {item.quantity} × {item.name} · {queue?.restaurant.currency} {Number(item.unit_price * item.quantity).toFixed(2)}
          {item.options?.length ? <div>{item.options.map(option => option.label + (option.price ? " (+" + option.price + " each)" : "")).join(", ")}</div>
            : item.special_instructions && <div>{item.special_instructions}</div>}
        </li>)}
      </ul>
      <p className="text-sm">Subtotal {Number(order.subtotal).toFixed(2)} · Delivery fee {Number(order.delivery_fee).toFixed(2)}</p>
      <p className="text-sm">{order.customer_name && `${order.customer_name} · `}{order.delivery_address}</p>
      <div className="flex flex-wrap gap-2">
        {order.hasReceipt && <button className={button} onClick={() => void openReceipt(order)}>View screenshot</button>}
        {order.payment_status === "verification_pending" && order.order_status === "received" && <>
          <button className={button} disabled={busy} onClick={() => void act(order, "approve")}>Approve payment</button>
          <button className={button} disabled={busy} onClick={() => void act(order, "reject")}>Reject payment</button>
        </>}
        {["received", "preparing"].includes(order.order_status) && ["cod_pending", "pending_transfer"].includes(order.payment_status) &&
          <button className={button} disabled={busy} onClick={() => void act(order, "cancel")}>Cancel unpaid order</button>}
        {canDispatch && <button className={button} disabled={busy} onClick={() => void act(order, "dispatch")}>{pickup ? "Mark ready to collect" : "Mark dispatched"}</button>}
        {order.order_status === "dispatched" && <button className={button} disabled={busy} onClick={() => void act(order, "deliver")}>{pickup ? "Mark collected" : "Mark delivered"}</button>}
      </div>
    </article>;
  }

  return <main className="mx-auto max-w-3xl space-y-5 px-4 py-8">
    <header className="agent-brand"><span className="agent-mark" aria-hidden="true">S</span><h1 className="agent-heading text-3xl">Agent manager queue</h1></header>
    {error && <p role="alert" className="text-red-500">{error}</p>}
    {status && <p role="status">{status}</p>}
    {!token ? <form onSubmit={login} className="max-w-sm space-y-3">
      <label className="block">Email<input className={input} name="email" type="email" autoComplete="username" required /></label>
      <label className="block">Password<input className={input} name="password" type="password" autoComplete="current-password" required /></label>
      <button className={button} disabled={busy}>Sign in</button>
    </form> : <>
      <div className="flex flex-wrap gap-3">
        {queue && <p className="font-medium">{queue.restaurant.name}</p>}
        <button className={button} disabled={busy} onClick={() => {
          setError(""); void request<Queue>("GET", token).then(setQueue).catch(error => setError(error.message));
        }}>Refresh</button>
        <button className={button} disabled={busy} onClick={() => { setToken(""); setQueue(null); setError(""); setStatus(""); }}>Sign out</button>
      </div>
      {queue && <>
        <section className="space-y-3"><h2 className="text-lg font-semibold">Pending payment verification</h2>
          {pending?.length ? pending.map(card) : <p>No transfers need verification.</p>}
        </section>
        <section className="space-y-3"><h2 className="text-lg font-semibold">Recent orders</h2>{other?.map(card)}</section>
      </>}
    </>}
  </main>;
}
