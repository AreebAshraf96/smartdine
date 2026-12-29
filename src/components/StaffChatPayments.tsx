"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type Transfer = {
  id: string;
  order_number: number;
  customer_name: string | null;
  items: { name: string; quantity: number; unit_price: number; options?: { label: string; price: number }[]; special_instructions?: string }[];
  delivery_address: string;
  delivery_fee: number;
  fulfillment: string;
  subtotal: number;
  total_amount: number;
  currency: string;
  channel: "web" | "whatsapp";
  hasScreenshot: boolean;
};

const endpoint = "/api/staff/payments/chat";
const button = "rounded-lg border bg-white px-3 py-2 text-sm disabled:opacity-50";

async function request(action?: { action: "approve" | "reject" | "receipt"; id: string }, signal?: AbortSignal) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(endpoint, {
    method: action ? "POST" : "GET",
    headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    body: action ? JSON.stringify(action) : undefined,
    cache: "no-store",
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Unable to load bank transfers.");
  return data;
}

export default function StaffChatPayments() {
  const [transfers, setTransfers] = useState<Transfer[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [screenshot, setScreenshot] = useState<{ id: string; url: string } | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await request(undefined, signal);
      if (signal?.aborted) return;
      setTransfers(data.transfers);
      setLoadError("");
    } catch (error) {
      if (!signal?.aborted) setLoadError(error instanceof Error ? error.message : "Unable to load bank transfers.");
    }
  }, []);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const refresh = () => void load(controller.signal);
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [busy, load]);

  async function review(order: Transfer, action: "approve" | "reject" | "receipt") {
    if (busy) return;
    if (action === "approve" && !window.confirm(order.channel === "web"
      ? `Approve simulated payment for Order #${order.order_number}?`
      : `Confirm you received ${order.currency} ${order.total_amount} in the restaurant account for Order #${order.order_number}.`)) return;
    if (action === "reject" && !window.confirm(`Reject the payment submission for Order #${order.order_number}?`)) return;

    setBusy(true);
    setActionError("");
    setMessage("");
    setScreenshot(null);
    try {
      const data = await request({ id: order.id, action });
      if (action === "receipt") {
        setScreenshot({ id: order.id, url: data.url });
      } else {
        setTransfers(previous => previous?.filter(item => item.id !== order.id) ?? []);
        setMessage(data.message);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Unable to review the payment.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-3 border-b pb-6">
    <h2 className="text-xl font-bold">Bank transfer verification</h2>
    <p className="text-sm text-gray-600">Check the restaurant’s account before approving a WhatsApp bank transfer.</p>
    {loadError && <p role="alert" className="text-sm text-red-700">{loadError}</p>}
    {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {!loadError && !transfers && <p role="status" className="text-sm">Loading bank transfers…</p>}
    {!loadError && transfers?.length === 0 && <p className="rounded-xl border bg-white p-5 text-gray-600">No bank transfers to verify.</p>}
    {transfers?.map(order => <article key={order.id} className="space-y-3 rounded-xl border bg-white p-5">
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="font-bold">Order #{order.order_number} · {order.channel === "web" ? "Browser demo" : "WhatsApp"}</h3>
        <p className="font-semibold">{new Intl.NumberFormat(undefined, { style: "currency", currency: order.currency }).format(order.total_amount)}</p>
      </div>
      {order.customer_name && <p className="text-sm">{order.customer_name}</p>}
      <p className="text-sm">{order.fulfillment === "pickup" ? "Collection" : "Delivery"} · {order.delivery_address}</p>
      <ul className="rounded-lg bg-gray-50 p-3 text-sm">
        {order.items.map((item, index) => <li key={index} className="py-1">
          <div className="flex justify-between gap-3">
            <span>{item.quantity} × {item.name}</span>
            <span>{order.currency} {Number(item.unit_price * item.quantity).toLocaleString()}</span>
          </div>
          {item.options?.map(option => <p key={option.label} className="text-xs text-gray-600">
            {option.label}{Number(option.price) > 0 && ` (+${order.currency} ${option.price} each)`}
          </p>)}
          {!item.options?.length && item.special_instructions && <p className="text-xs">{item.special_instructions}</p>}
        </li>)}
      </ul>
      <p className="text-sm">Subtotal {order.currency} {Number(order.subtotal).toLocaleString()} · Delivery fee {order.currency} {Number(order.delivery_fee).toLocaleString()}</p>
      {order.channel === "web" && <p className="text-sm text-gray-600">Simulated submission. No screenshot was stored.</p>}
      <div className="flex flex-wrap gap-2">
        {order.hasScreenshot && (screenshot?.id === order.id
          ? <a className={button} href={screenshot.url} target="_blank" rel="noreferrer">Open screenshot</a>
          : <button type="button" className={button} disabled={busy} onClick={() => void review(order, "receipt")}>View screenshot</button>)}
        <button type="button" className="rounded-lg bg-black px-3 py-2 text-sm text-white disabled:opacity-50" disabled={busy} onClick={() => void review(order, "approve")}>Verify payment</button>
        <button type="button" className={button} disabled={busy} onClick={() => void review(order, "reject")}>Reject payment</button>
      </div>
    </article>)}
  </section>;
}
