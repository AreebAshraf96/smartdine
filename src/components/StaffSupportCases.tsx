"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Case = {
  id: string; case_number: number; kind: string; summary: string; order_reference: string | null;
  status: string; resolution: string | null; manager_alert: string; created_at: string; claimedByMe: boolean;
};
type Message = { id: string; role: string; body: string };

async function request(token: string, query = "", action?: object) {
  const response = await fetch("/api/staff/support-cases" + query, {
    method: action ? "PATCH" : "GET", cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: action ? JSON.stringify(action) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Unable to update support cases");
  return data;
}

export default function StaffSupportCases({ token }: { token: string }) {
  const [cases, setCases] = useState<Case[] | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState("");
  const [outcome, setOutcome] = useState("");
  const [setup, setSetup] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const conversationRequest = useRef(0);

  const load = useCallback(async () => {
    const result = await request(token);
    setCases(result.cases);
    setSetup(Boolean(result.setupNeeded));
  }, [token]);

  useEffect(() => {
    const refresh = () => void load().catch(err => setError(err.message));
    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function view(id: string) {
    const requestId = ++conversationRequest.current;
    setSelected(id);
    setOutcome("");
    setMessages([]);
    setError("");
    try {
      const result = await request(token, `?case=${encodeURIComponent(id)}`);
      if (requestId === conversationRequest.current) setMessages(result.messages);
    } catch (err) {
      if (requestId === conversationRequest.current) setError((err as Error).message);
    }
  }

  async function change(item: Case, action: "claim" | "resolve") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request(token, "", { id: item.id, action, outcome });
      setNotice(result.message);
      await load();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  const current = cases?.find(item => item.id === selected);
  const button = "rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50";
  return <section className="space-y-4">
    <h2 className="text-xl font-semibold">Support cases</h2>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {setup && <p>Connect an agent restaurant and apply support-case setup to see requests here.</p>}
    {!setup && cases?.length === 0 && <p>No support cases yet.</p>}
    {cases?.map(item => <article key={item.id} className="space-y-3 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Case #{item.case_number} · {item.kind === "handoff" ? "Human handoff" : item.kind}</h3>
        <span className="text-sm capitalize">{item.status}{item.claimedByMe && item.status === "claimed" ? " by you" : ""}</span>
      </div>
      <p className="text-sm break-words">{item.summary}</p>
      <p className="text-xs text-gray-600">{new Date(item.created_at).toLocaleString()}{item.order_reference ? ` · Order reference ${item.order_reference}` : ""} · Manager alert {item.manager_alert}</p>
      {item.resolution && <p className="text-sm break-words">{item.resolution}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => void view(item.id)}>View conversation</button>
        {item.status === "open" && <button type="button" className={button} disabled={busy} onClick={() => void change(item, "claim")}>Claim case</button>}
      </div>
      {current?.id === item.id && <div className="space-y-3 border-t pt-3">
        <div className="max-h-64 overflow-auto space-y-2">
          {messages.map(message => <p className="text-sm whitespace-pre-wrap break-words" key={message.id}>
            <strong>{message.role === "user" ? "Customer" : "Agent"}</strong> {message.body}
          </p>)}
        </div>
        {item.status === "claimed" && item.claimedByMe && <form className="space-y-2" onSubmit={event => { event.preventDefault(); void change(item, "resolve"); }}>
          <label className="block text-sm font-semibold" htmlFor="case-outcome">Outcome to share with the customer</label>
          <textarea id="case-outcome" value={outcome} onChange={event => setOutcome(event.target.value)} maxLength={1000} required className="w-full rounded-lg border p-2" />
          {item.kind === "refund" && <p className="text-xs">Record the refund decision or the refund already processed outside this case.</p>}
          <button type="submit" className={button} disabled={busy || !outcome.trim()}>Resolve case</button>
        </form>}
      </div>}
    </article>)}
  </section>;
}
