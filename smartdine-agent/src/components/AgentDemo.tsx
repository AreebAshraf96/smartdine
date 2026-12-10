
"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import ThemeToggle from "./ThemeToggle";
import type { ChatChoice } from "@/types";
import { DELIVERED_ORDER_MESSAGE, DISPATCHED_ORDER_MESSAGE, PICKED_UP_MESSAGE, READY_FOR_PICKUP_MESSAGE, VERIFIED_ORDER_MESSAGE } from "@/lib/orderConfirmation";

type Message = {
  role: "customer" | "agent";
  text: string;
  choices?: ChatChoice[] | null;
  createdAt?: string;
};

type OrderStatus = {
  order_number: number;
  payment_status: string;
  order_status: string;
  fulfillment: string;
  updated_at: string;
};

type SupportCase = { case_number: number; status: string; resolution: string | null; resolved_at: string | null };

async function loadChat(customerRef: string, action: "resume" | "status", signal: AbortSignal) {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customerRef, action }),
    signal,
  });
  if (!response.ok) throw new Error("Unable to load conversation");
  return response.json() as Promise<{ messages?: Message[]; order: OrderStatus | null; supportCase?: SupportCase | null }>;
}

export default function AgentDemo() {
  const [customerRef, setCustomerRef] =
    useState<string | null>(null);

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [order, setOrder] = useState<OrderStatus | null>(null);
  const [supportCase, setSupportCase] = useState<SupportCase | null>(null);
  const [historyError, setHistoryError] = useState("");

  const [messages, setMessages] = useState<Message[]>([]);

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const key = "smartdine-agent-web-demo";
    let ref = `demo-${crypto.randomUUID()}`;
    try {
      ref = localStorage.getItem(key) || ref;
      localStorage.setItem(key, ref);
    } catch {
      // Chat remains available when browser storage is disabled.
    }

    const controller = new AbortController();
    async function resume() {
      try {
        const data = await loadChat(ref, "resume", controller.signal);
        if (!controller.signal.aborted) {
          setMessages(previous => [...previous, ...(data.messages ?? [])]);
          setOrder(data.order);
          setSupportCase(data.supportCase ?? null);
        }
      } catch {
        if (!controller.signal.aborted) setHistoryError("Could not restore chat history. Refresh to retry.");
      } finally {
        if (!controller.signal.aborted) setCustomerRef(ref);
      }
    }
    void resume();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!customerRef || busy) return;
    const ref = customerRef;
    const controller = new AbortController();
    async function refreshOrder() {
      try {
        const data = await loadChat(ref, "status", controller.signal);
        if (!controller.signal.aborted) {
          setOrder(data.order);
          setSupportCase(data.supportCase ?? null);
        }
      } catch {
        // Keep the last known status until the next refresh.
      }
    }
    void refreshOrder();
    const timer = window.setInterval(() => void refreshOrder(), 2000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [customerRef, busy]);

  // Scroll to the latest message
  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "end",
    });
  }, [messages, busy, order?.payment_status, order?.order_status, supportCase?.status]);

  async function send(event?: FormEvent<HTMLFormElement>, choice?: ChatChoice) {
    event?.preventDefault();

    const text = choice?.id ?? input.trim();

    if (!text || busy || !customerRef) return;

    if (!choice) setInput("");
    setBusy(true);

    setMessages((previous) => [
      ...previous,
      { role: "customer", text: choice?.title ?? text, createdAt: new Date().toISOString() },
    ]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          customerRef,
          text,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Unable to send your message."
        );
      }

      setMessages((previous) => [
        ...previous,
        {
          role: "agent",
          choices: data.choices,
          createdAt: new Date().toISOString(),
          text:
            typeof data.reply === "string"
              ? data.reply
              : "I couldn't generate a response.",
        },
      ]);
    } catch (error) {
      setMessages((previous) => [
        ...previous,
        {
          role: "agent",
          createdAt: new Date().toISOString(),
          text:
            error instanceof Error
              ? error.message
              : "Something went wrong. Please try again.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function sendReceipt() {
    if (busy || !customerRef) return;
    setBusy(true);

    setMessages((previous) => [
      ...previous,
      {
        role: "customer",
        createdAt: new Date().toISOString(),
        text: "📸 [Uploaded Payment Screenshot: bank_transfer_receipt.jpg]",
      },
    ]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          customerRef,
          action: "upload_receipt",
        }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to record demo receipt.");

      setMessages((previous) => [
        ...previous,
        {
          role: "agent",
          createdAt: new Date().toISOString(),
          text:
            typeof data.reply === "string"
              ? data.reply
              : "Demo receipt recorded.",
        },
      ]);
    } catch (error) {
      setMessages((previous) => [
        ...previous,
        {
          role: "agent",
          createdAt: new Date().toISOString(),
          text: error instanceof Error ? error.message : "Unable to record demo receipt.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const orderMessages: Message[] = [];
  if (order) {
    // Older orders have a single update time for their status messages.
    const addUpdate = (text: string) => orderMessages.push({
      role: "agent",
      text: `Order #${order.order_number}. ${text}`,
      createdAt: order.updated_at,
    });
    const pickup = order.fulfillment === "pickup";
    if (order.payment_status === "verified") addUpdate(VERIFIED_ORDER_MESSAGE);
    if (order.order_status === "dispatched" || order.order_status === "delivered") addUpdate(pickup ? READY_FOR_PICKUP_MESSAGE : DISPATCHED_ORDER_MESSAGE);
    if (order.order_status === "delivered") addUpdate(pickup ? PICKED_UP_MESSAGE : DELIVERED_ORDER_MESSAGE);
  }
  if (supportCase?.status === "resolved" && supportCase.resolution) {
    orderMessages.push({
      role: "agent",
      text: `Update on case #${supportCase.case_number}. ${supportCase.resolution}`,
      createdAt: supportCase.resolved_at ?? undefined,
    });
  }
  const visibleMessages = [...messages, ...orderMessages].sort(
    (a, b) => (a.createdAt ? Date.parse(a.createdAt) : 0) - (b.createdAt ? Date.parse(b.createdAt) : 0),
  );

  return (
    <section
      style={{
        maxWidth: 720,
        margin: "2rem auto",
        padding: 16,
        fontFamily: "system-ui, sans-serif",
        color: "var(--fg)",
      }}
    >
      <header style={{ marginBottom: 20 }}>
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div>
            <div className="agent-brand">
              <span aria-hidden="true" className="agent-mark">S</span>
              <h1 className="agent-heading" style={{ fontSize: 32, margin: 0 }}>SmartDine chat</h1>
            </div>

            <p style={{ color: "var(--muted)", fontSize: 14, margin: 0 }}>
              Order from the restaurant by chat
            </p>
          </div>

          <ThemeToggle />
        </div>

        <p
          style={{
            background: "var(--notice-bg)",
            padding: 12,
            borderRadius: 10,
            fontSize: 13,
            marginTop: 12,
          }}
        >
          Local demo powered by Gemini.
          Use test details for demo orders.
        </p>
        {historyError && <p role="alert">{historyError}</p>}
        {order && <p role="status" style={{ fontSize: 14 }}>
          <strong>Order #{order.order_number}</strong>
          {" · "}{order.order_status.replaceAll("_", " ")}
          {" · "}{order.payment_status === "verified" ? "Payment verified" : order.payment_status.replaceAll("_", " ")}
        </p>}
      </header>

      <div
        style={{
          height: 450,
          overflowY: "auto",
          padding: 16,
          borderRadius: 14,
          border: "1px solid var(--border)",
          background: "var(--surface)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {visibleMessages.map((message, index) => (
          <div
            key={index}
            style={{
              maxWidth: "85%",
              alignSelf:
                message.role === "customer"
                  ? "flex-end"
                  : "flex-start",
              background:
                message.role === "customer"
                  ? "var(--bubble-customer)"
                  : "var(--bubble-agent)",
              border: "1px solid var(--border)",
              color: "var(--fg)",
              padding: "12px 14px",
              borderRadius: 12,
              whiteSpace: "pre-wrap",
              lineHeight: 1.5,
              fontSize: 14,
            }}
          >
            {message.text}
          </div>
        ))}

        {!busy && messages.at(-1)?.choices?.length ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }} aria-label="Chat options">
            {messages.at(-1)?.choices?.map((choice, index) => (
              <button
                key={choice.id}
                type="button"
                disabled={!customerRef}
                onClick={() => void send(undefined, choice)}
                style={{ background: "var(--input-bg)", color: "inherit", border: "1px solid var(--input-border)", borderRadius: 8, padding: "8px 12px", cursor: "pointer" }}
              >
                {index + 1}. {choice.title}
              </button>
            ))}
          </div>
        ) : null}

        {busy && (
          <p style={{ fontSize: 13, color: "var(--muted)" }}>
            Assistant is replying...
          </p>
        )}

        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(event) => void send(event)}
        style={{
          display: "flex",
          gap: 10,
          marginTop: 14,
        }}
      >
        <input
          aria-label="Your message"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={
            customerRef
              ? "Ask about the menu or place an order..."
              : "Starting chat..."
          }
          maxLength={2500}
          disabled={!customerRef || busy}
          style={{
            flex: 1,
            padding: 13,
            border: "1px solid var(--input-border)",
            borderRadius: 10,
            fontSize: 14,
            background: "var(--input-bg)",
            color: "var(--fg)",
          }}
        />

        <button
          type="submit"
          disabled={
            busy || !customerRef || !input.trim()
          }
          style={{
            padding: "0 22px",
            background: "var(--button-bg)",
            color: "var(--button-fg)",
            border: "none",
            borderRadius: 10,
            fontWeight: 600,
            cursor: "pointer",
            opacity:
              busy || !customerRef || !input.trim()
                ? 0.5
                : 1,
          }}
        >
          {busy ? "Sending..." : "Send"}
        </button>
      </form>

      <div style={{ marginTop: 10, display: "flex", gap: 10 }}>
        <button
          type="button"
          onClick={() => void sendReceipt()}
          disabled={busy || !customerRef}
          style={{
            padding: "8px 14px",
            background: "var(--button-secondary-bg)",
            border: "1px solid var(--input-border)",
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 500,
            color: "var(--button-secondary-fg)",
            cursor: "pointer",
          }}
        >
          📸 Upload Payment Receipt (Demo)
        </button>
      </div>

      <p
        style={{
          marginTop: 12,
          fontSize: 12,
          color: "var(--muted)",
        }}
      >
        Gemini AI • Local testing • No WhatsApp
        or email connection required
      </p>
    </section>
  );
}
