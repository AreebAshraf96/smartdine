# SmartDine WhatsApp AI Agent — Status

**Last updated:** 2026-12-30 · **Branch:** `feature/standalone-ai-agent` · **App:** `smartdine-agent/` (Next.js, port 3001)

- The browser chat places order and case updates alongside chat messages using their saved timestamps. Order milestones share the order's last update time.

- Local hardening adds migration `005_private_receipts_and_inbound_replies.sql` (applied to development), private screenshots with one-hour manager links, restaurant and channel checks, and reply reuse after a failed customer send. Unsupported message types now receive a text prompt.
- SQL 018 queues turns by conversation. Draft edits, checkout, history and cached replies commit together. SQL 019 adds a durable notification queue and staff cancellation of unpaid orders. Live Meta testing is pending.
- Local browser and Supabase checks covered the guided menu, customization, removal, address questions and confirmation, duplicate COD checkout, simulated bank transfer, payment breakdown, cancellation tracking, rapid typing, and New chat after a simulated handoff. Isolated SQL checks covered linked-staff approval, rejection, unpaid cancellation, refund confirmation and replay prevention. Live WhatsApp was excluded.

This is the single source of truth for what is done, what is left, and what to do next on the AI agent. Older status notes in `README.md` and `SmartDine_Agent_README.md` are out of date where they disagree with this file. **Update this file whenever you finish or start a piece of work.**

---

## Response time check

Three browser customers sent separate direct menu requests concurrently. Replies took 1.72, 1.48 and 1.66 seconds. Across three more batches of three concurrent API requests, the median was 1.72 seconds and the range was 1.38 to 3.10 seconds. Each cart kept its own items. Repeating a turn preserved the quantity, and asking for a price left the cart alone.

Common menu requests now bypass Gemini. Ambiguous messages still depend on model availability and rate limits. These measurements cover local chat and exclude Meta delivery time. Run the [regression checks](../README.md#local-regression-checks) from the repository root.

## 1. What this is

A WhatsApp ordering assistant for home kitchens and small food businesses. A customer chats on WhatsApp; the agent (Google Gemini) shows the menu, builds a cart, takes the delivery address and payment choice, saves the order, and alerts the restaurant manager on WhatsApp.

The agent runs as a separate Next.js app in the same checkout on `feature/standalone-ai-agent`. Both apps share Supabase. A restaurant link connects WhatsApp orders, payments, reports, staff receipts, and support cases to the main staff dashboard.

The step-by-step menu supports buttons and numbered replies, quantities, paid extras, ingredient removals, cart cancellation, and explicit checkout review. Apply SQL 017 to activate it. Live Meta testing, a menu PDF, and live card payment setup are still pending.

---

## 2. Done ✅

| Area | What works | Verified how |
| --- | --- | --- |
| Conversation | Gemini (`gemini-3.1-flash-lite`, via Google's OpenAI-compatible endpoint) with tools: `get_menu`, `add_item`, `update_quantity`, `remove_item`, `get_cart`, `hold_cart`, `resume_cart`, `create_order`, `request_human`. English / Urdu / Roman Urdu prompt. | Local web chat |
| Cart | Live cart injected into every turn so the model never "forgets" it; items matched by UUID or fuzzy dish name; limits of 10 per item / 50 per order. | Local web chat |
| Checkout | Address → payment choice (Online Transfer or COD) → `create_order` saves to `agent_orders` with a database-assigned order number, flat delivery fee from the restaurant row. | **Order #1 saved and verified in Supabase (2026-11-28)** |
| Order safety | If saving fails, the cart is kept and the customer is told the order was **not** placed. No invented order numbers, no bank details for unsaved orders. | 9 unit tests (fake DB) + live failure test |
| Payment details | Bank details, delivery fee and manager phone come **only** from `agent_restaurants`. No hardcoded fallbacks in code. Online transfer is refused if bank details are missing. | Code review + tests |
| Receipts | Customer sends a payment screenshot on WhatsApp → stored in Storage bucket `agent-receipts`, order moves to `verification_pending`, manager alerted. Demo button in the web chat simulates this. | Web demo + unit tests (not yet on real WhatsApp) |
| WhatsApp webhook | Signature check; each message is tracked as in-progress / done; failures are released so Meta's retry processes them; duplicates skipped; concurrent duplicates answered once; abandoned claims reclaimed after 5 min. | Signed fake webhooks against a local server + live DB (2026-11-28) |
| History | Customer message is saved only after a successful turn, so a retried message is never acted on twice. | Live retry test: "add 1" stayed 1 |
| Code structure | `src/lib/`: `agent.ts` (turn loop), `tools.ts`, `cart.ts`, `orders.ts`, `restaurant.ts`, `prompt.ts`, `inboundEvents.ts`, `whatsapp.ts`, `db.ts`. | `npm run typecheck` passes |
| Demo UI | Local chat at http://localhost:3001 with dark mode toggle (saved, follows OS by default, no flash). | Manual |
| Guided chat | Quick options for orders, menu, configured location/hours and offers, tracking and team handoff. Delivery and takeaway share the staff order queue. Dine-in directs customers to the table QR. | Local code; SQL 011 and live Meta test pending |

### Database migrations (`sql/`, run in Supabase SQL Editor, in order)

| File | Purpose | Applied to `smartdine-dev`? |
| --- | --- | --- |
| `001_agent.sql` | Agent tables | ✅ |
| `002_orders_and_payments.sql` | Orders, delivery fee, bank details, manager phone | ✅ |
| `003_grant_order_number_sequence.sql` | Lets the server assign order numbers (without it **every** order failed) | ✅ 2026-11-28 |
| `004_inbound_event_processing.sql` | `processed_at` column for retry-safe webhooks | ✅ 2026-11-28 |
| `005_private_receipts_and_inbound_replies.sql` | Private receipt storage, payment defaults, stored replies and claim leases | Applied |
| `006_manager_queue.sql` | Manager access and order transitions | Applied in development |
| `007_shared_staff_orders.sql` | Shared WhatsApp Orders tab | Applied and tested in development |
| `008_menu_item_options.sql` | Agent extras and ingredient removals | Applied in development |
| `009_support_cases.sql` | Numbered cases and handoff | Applied in development |
| `010_ai_usage_limits.sql` | Chat throttling and restaurant Gemini allowance | User confirmed activation |
| `011_guided_chat.sql` | Guided choices, restaurant options, order type and staff queue display | Confirmed in development |
| `012_chat_sales_and_receipts.sql` | Paid WhatsApp sales, separate demo reporting, and seven-day staff receipts | Confirmed in development |
| `013_staff_chat_payment_verification.sql` | Bank transfer review in SmartDine’s shared Payments tab | Confirmed in development |
| `014_staff_chat_order_fulfillment.sql` | Approved chat orders, order history, and dispatch/delivery in SmartDine’s Orders tab | Confirmed in development |
| `015_staff_dashboard_unread.sql` | Restaurant-scoped unread activity counts across staff dashboard tabs | Confirmed in development |
| `016_staff_chat_refunds.sql` | Simulated browser refunds and records for confirmed manual WhatsApp refunds | Demo Order #5 refund confirmed in development |
| `017_step_by_step_checkout.sql` | Guided ordering, cart review and checkout confirmation | Confirmed in development |
| `018_reliable_chat_turns.sql` | Per-message replay, atomic checkout, staged drafts and shared model scheduling | Applied in development. Duplicate event replay and rapid messages passed against Supabase. |
| `019_chat_alerts_and_cancellations.sql` | COD, cancellation and refund notifications, bank transfer details and unpaid cancellation | Applied in development. Pending transfer details verified in Supabase. Alert retries and cancellation tested in isolation. |

---

## 3. Left / known issues ⚠️

**Blocking real customers**
1. **WhatsApp is not connected and has never been tested live.** No Meta app credentials, no public HTTPS URL. Meta credentials and a public webhook are required for the live run.
2. Configure manager_phone and the Meta sending credentials. Keep an agent Node process running for alert retries. Test delivery and customer notifications before rollout.
3. **Verify receipt privacy on a live Meta test number.** Migration 005 is applied. Existing restaurant rows and previously public links still need review.
4. **Verify WhatsApp progress notifications.** The browser manager queue works in development. Test customer messages for payment approval, dispatch and delivery on WhatsApp.
5. Review existing restaurant rows for inherited payment defaults before taking orders. Migration 005 preserves configured values.

**Important**
6. Voice notes, locations and other unsupported messages receive a request to type the message; native handling is still pending.
7. Support cases can be claimed and resolved from the staff dashboard. Live WhatsApp alerts and outcome delivery still need testing.
8. SQL 018 and 019 were checked against development Supabase. Free-text turns now get the menu on the first call. Transient failures retry the failing model request. A request for different options on individual portions of the same dish needs clarification because all portions share one cart line.
9. Local speed check: three separate Chrome sessions sent a typed cart addition, a two-dish price question and a sandwich with a removal simultaneously. Replies appeared in 1.72, 1.48 and 1.66 seconds. Three parallel API runs with fresh customer IDs finished in 1.38–3.10 seconds per request (median 1.72 across nine requests). These requests read the current menu directly. Menu recommendations and factual questions also have direct paths. Unrecognised or complex requests still use the paced Gemini queue and can be much slower. A local development run with three model-dependent questions took up to 41.63 seconds before adding the dish and pickup shortcuts. WhatsApp and production load remain untested.
10. Not deployed anywhere.

**Housekeeping**
11. Run the regression checks from the parent repository (see the root README). CI remains pending.
12. Single restaurant only (`AGENT_RESTAURANT_ID`). Multi-restaurant needs mapping from the WhatsApp business number to a restaurant.
13. `README.md` and `SmartDine_Agent_README.md` overlap and are partly stale; merge into one.
14. Next.js warns about multiple lockfiles (agent + root); set `turbopack.root` in an agent `next.config.ts`.
15. Customer data goes to the Gemini free tier; review data terms before real customers.

---

## 4. Next steps (in order)

1. **Decide where the agent lives**: its own repository (recommended; `git subtree split --prefix=smartdine-agent` keeps history) or a long-lived branch.
2. **Verify private receipt access** and review existing tenant payment settings.
3. **Connect WhatsApp**: create Meta app + test number, set the four env vars, expose port 3001 over HTTPS (ngrok / Cloudflare Tunnel), verify `GET /api/webhooks/whatsapp`, then test end to end: ordering, address, both payment methods, receipt image, duplicate/retry behaviour.
4. **Verify manager updates on WhatsApp.** The browser demo has been checked locally. WhatsApp manager commands remain a future feature.
5. Test the fallback reply for voice notes, locations and stickers with Meta.
6. **Tests in the repo**: add Vitest, port the order and webhook tests, run them in CI.
7. **Deploy** (e.g. Vercel) and point the Meta webhook at it; move processing to a background job if the time limit is too short.
8. **Test the support queue and return to bot** with a live WhatsApp order, then add multi-restaurant routing.

---

## 5. How to run and test

```powershell
cd smartdine-agent
npm install
npm run typecheck
npm run dev          # http://localhost:3001
```

`.env.local` needs `GEMINI_API_KEY`, `GEMINI_MODEL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `AGENT_RESTAURANT_ID` (plus the WhatsApp variables once connected). Never commit it.

- **Web chat**: order something, give an address, pick a payment method, check the row in `agent_orders`.
- **Webhook without WhatsApp**: set `META_APP_SECRET` to a test value, then POST a payload signed with HMAC-SHA256 of the raw body (`X-Hub-Signature-256: sha256=<hex>`) to `/api/webhooks/whatsapp`. Sending the same message `id` twice should produce one reply.
- **Failure path**: set `GEMINI_MODEL` to a non-existent model → webhook returns 500 and the message is retried later; restore and resend the same `id` → it is processed once.

---

## 6. Rules for anyone (human or AI agent) changing this code

- Read `AGENTS.md`: this Next.js version differs from older docs; check `node_modules/next/dist/docs/`.
- **Never tell a customer something happened unless the database confirms it** (order placed, receipt received). Tool results carry `success: true/false`; the prompt depends on that.
- Payment details come only from `agent_restaurants`. Never add hardcoded fallbacks.
- Webhook handlers must stay safe to run twice: Meta retries any non-200 for up to 7 days.
- New database changes go in a **new** numbered file in `sql/`; never edit an applied migration. Record it in the table above.
- Money: use `roundMoney` / `cartSubtotal` from `cart.ts`.
- Commit style: `type(scope): summary`, e.g. `fix(agent): …`. Test before committing.


## Manager queue

Open `http://localhost:3001/manager`. Apply `sql/006_manager_queue.sql` after 005. Set `SUPABASE_PUBLISHABLE_KEY` in the agent's `.env.local` to the publishable (or legacy anon) key from the same Supabase project and restart the agent. Use an existing Supabase Auth email/password account or create one under Authentication → Users. Grant that user's UUID access to the agent restaurant using the SQL Editor:

```sql
insert into public.agent_restaurant_managers (restaurant_id, user_id)
values ('YOUR_AGENT_RESTAURANT_UUID', 'YOUR_AUTH_USER_UUID')
on conflict do nothing;
```

Order #2 should appear in Pending payment verification if it still has status `verification_pending`. Browser demo receipts have no stored screenshot. For a test order, approve or reject it, then dispatch and deliver an approved order. Use live transfer approval only after checking the bank transaction. Manage WhatsApp orders through the main SmartDine Orders tab. When Meta sending is configured, that dashboard sends customer updates and reports delivery failures. Automatic notification retries and live WhatsApp verification remain pending.

The web demo restores recent chat messages in the same browser and automatically shows payment verification, dispatch and delivery as chat messages. A page refresh was verified locally. Conversations from before the browser began saving its demo ID remain in Supabase.

The ordering prompt now handles conversational English, Urdu and Roman Urdu, asks about ambiguous items or missing delivery details, and accepts complete orders in a single message. Menu and cart lookups reject ambiguous partial names. Successful checkout uses a confirmation in the selected language with database totals.


## WhatsApp orders in the SmartDine staff dashboard

This feature branch includes current main and the standalone agent. Run both apps against the same Supabase project. Apply agent SQL migrations 001 through 007 in numeric order, skipping files already applied. The main SmartDine schema must also be installed.

Link the agent restaurant to the main SmartDine restaurant as a Supabase administrator. Use the ID from the agent’s AGENT_RESTAURANT_ID, and the destination restaurant’s ID from public.restaurants.

```sql
insert into public.agent_staff_restaurant_links (agent_restaurant_id, restaurant_id)
values ('YOUR_AGENT_RESTAURANT_UUID', 'YOUR_SMARTDINE_RESTAURANT_UUID');
```

Open `/staff/manager` on the root SmartDine app and select **Orders**. WhatsApp receipts awaiting verification, paid transfers, and cash-on-delivery orders appear alongside QR orders as WhatsApp cards. An unpaid transfer is labeled Awaiting transfer receipt and cannot be dispatched until verified. The browser agent demo orders stay in the agent demo queue.

For customer notifications, configure the root app with the same `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and optional `WHATSAPP_GRAPH_API_VERSION` as the agent. Live delivery and a Meta test order still need verification. WhatsApp payments and delivery addresses remain in the agent tables; QR financial reports and inventory continue to use their own records.

Apply `008_menu_item_options.sql` after 007 to enable priced extras and free removals in agent ordering. The choices apply to all portions of a dish on one cart line.

## Support cases

Apply [`009_support_cases.sql`](sql/009_support_cases.sql) after 008, then sign in to the [SmartDine staff dashboard](http://localhost:3000/staff/manager) and choose **Support cases**. Try “I want to report a problem with my order” in [agent chat](http://localhost:3001/), then claim and resolve the case from the dashboard. Complaint, refund and human handoff requests create a numbered case and pause automated handling. In SmartDine, linked managers and owners can open Support cases, review messages, claim cases and write an outcome. WhatsApp alerts require configured Meta sending; refund decisions are reviewed by staff.

## AI usage controls

Apply [`010_ai_usage_limits.sql`](sql/010_ai_usage_limits.sql) after 009. Greetings, menu, tracking and support shortcuts use no Gemini calls. SQL 018 replaces the three-second cooldown with an ordered per-chat queue. The project shares a configurable Gemini request schedule. The default is 10 calls per minute. Each chat can start up to 60 AI-assisted turns per UTC day. Three recognised off-topic requests within ten minutes pause AI for fifteen minutes. Each Gemini request, including tool follow-ups, uses one unit from the restaurant’s monthly allowance, default 3,000 calls per UTC calendar month. Change `agent_restaurants.ai_monthly_call_limit` for that restaurant in Supabase. Basic shortcuts remain available if the allowance runs out. These limits count calls. Gemini bills by token usage. TypeScript, isolated PostgreSQL tests and mocked model-call checks passed. Live WhatsApp verification remains pending.
