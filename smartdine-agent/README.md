# SmartDine Agent — Independent module for home restaurants

> **Current status, remaining work and next steps: see [STATUS.md](./STATUS.md).** Detailed setup is in [SmartDine_Agent_README.md](./SmartDine_Agent_README.md).

This is a **separate Next.js application inside the existing SmartDine repository**. It has its own `src/`, `src/lib/`, `src/components/`, API routes, dependencies, env config and Supabase agent tables. Its orders and support cases appear in the shared staff dashboard after restaurant linking. See the [website setup](../README.md).

## What works

- Local conversational AI chat using Google Gemini and server-side tools.
- Restaurant-scoped menu lookup from `agent_menu_items`.
- Draft cart: add/remove items, view subtotal, hold and resume later.
- Conversation history stored in Supabase, separated per restaurant, channel and customer ID.
- Complaints, refund requests and handoffs open cases in the [SmartDine staff dashboard](http://localhost:3000/staff/manager).
- WhatsApp Cloud API GET verification, signed POST webhook and outgoing text messages once you connect Meta credentials.
- Checkout creates agent orders for cash on delivery or manual bank transfer.

## Folder layout

```text
smartdine/                       # existing QR ordering app (leave unchanged)
  src/
  smartdine-agent/               # this independent app
    src/
      app/                       # separate Next.js pages and APIs
        api/chat/
        api/webhooks/whatsapp/
      components/AgentDemo.tsx
      lib/agent.ts               # Gemini agent + tool dispatch
      lib/db.ts                  # tenant-aware Supabase connection
      lib/whatsapp.ts            # Meta verification + sending
      types/
    sql/001_agent.sql
    .env.example
    package.json
```

## Run locally (PowerShell)

```powershell
git switch feature/standalone-ai-agent
cd smartdine-agent
npm install
Copy-Item .env.example .env.local
```

Open `.env.local` and set `GEMINI_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `AGENT_RESTAURANT_ID`.

Apply `sql/001_agent.sql` through [SQL 019](sql/019_chat_alerts_and_cancellations.sql) in numeric order in your development Supabase project, skipping migrations already applied. Install the main SmartDine schema and receipt migration before the shared agent reporting updates. Create an entry in `agent_restaurants`, copy its UUID into `AGENT_RESTAURANT_ID`, then create a few `agent_menu_items` under that UUID. Start:

```powershell
npm run typecheck
npm run dev
```

Open **http://localhost:3001**. The original SmartDine app remains on **http://localhost:3000**.

## Local links

- [Agent chat](http://localhost:3001/)
- [Agent demo order manager](http://localhost:3001/manager)
- [SmartDine staff Orders and Support cases](http://localhost:3000/staff/manager)
- [Support-case setup and test](STATUS.md#support-cases)

## Reliability setup

After guided checkout 017, apply [018](sql/018_reliable_chat_turns.sql) and [019](sql/019_chat_alerts_and_cancellations.sql) in Supabase, then restart the agent. Apply the website receipt and extra-price update from the main README too. Use the same database for both apps.

- Set `GEMINI_REQUESTS_PER_MINUTE` to the project quota. The default is 10 calls per minute. Tool follow-ups and 429 retries each reserve a slot. Button-based ordering stays available when the AI budget runs out.
- Direct English and Roman Urdu cart additions, price quotes, budget browsing, and common menu questions use current restaurant data without waiting for a Gemini slot. They respect the active checkout step, available customizations, quantity limits and conversation queue. Ambiguous messages still use the conversational agent. No extra SQL or higher Gemini limit is needed for this optimization.
- Keep an agent Node server running. Its worker checks for due manager cash alerts and customer cancellations and refunds every 15 seconds when WhatsApp credentials are configured. Failed sends back off up to one hour. Check `agent_notification_queue` for unsent jobs. Meta can accept a message before the worker saves its acknowledgement, so a later send can repeat the notification.
- Browser **New chat** creates a new reference. An open support case stays with its original conversation. Customers confirm their proposed delivery address before selecting payment in guided checkout.

## Response time

Three simultaneous browser orders received replies in 1.48 to 1.72 seconds during local testing. [Test results and limits](STATUS.md#response-time-check) cover which messages take the faster path.

## AI usage controls

Greetings, menu, order tracking and human-support shortcuts work without Gemini. AI requests queue per conversation and share a project-wide rate limit. Daily limits and the off-topic pause also apply. Each restaurant also has a configurable monthly Gemini call allowance. Apply [SQL 010](sql/010_ai_usage_limits.sql) after 009 to enable AI-assisted ordering on this version. See [status and defaults](STATUS.md#ai-usage-controls).

## WhatsApp setup

### Customer chat options

1. Open **View menu** and choose a dish or type its name. Choose a quantity, then tap extras or ingredient removals to toggle them. Use **Add to cart** to save the line.
2. Browse for another dish, remove a cart line, or use **Cancel draft** to clear the cart after confirmation.
3. At checkout, pick an available fulfillment option. Type the delivery address when asked. For takeaway, the published location is used. Dine-in uses the table QR flow.
4. Choose cash or bank transfer and check the order, fees and total. Only **Place order** on the final review submits the guided order. Bank transfer orders then need a screenshot and staff verification. A second tap on the same confirmation cannot create another order.

Choose a button or reply with its number. The menu is currently text. Free-text ordering remains available alongside the guide. The menu and guided steps use saved restaurant data without calling Gemini.

The browser demo starts with quick choices. In WhatsApp, send `Hi` or `OPTIONS` to open the same menu. Customers can still type their order in English, Urdu, or Roman Urdu. Browsing the choices, tracking an order, and requesting staff help do not use Gemini.

In Supabase Table Editor, open your row in `agent_restaurants`. Set `chat_location`, `chat_hours`, and `chat_offers` to publish those details. Enable `chat_pickup_enabled` for takeaway and `chat_dine_in_enabled` if tables have working SmartDine QR codes. Delivery is enabled by default. Apply SQL 011 before starting the updated apps.

Takeaway orders have no delivery fee. WhatsApp takeaway and delivery orders appear in the same staff Orders tab. Mark a takeaway order ready to collect, then collected. Dine-in customers scan the QR at their table to place the order.

### Meta connection

For actual WhatsApp messages, configure a Meta Business app and phone number. Set `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and optionally `WHATSAPP_GRAPH_API_VERSION`.

After deployment, configure your webhook callback as `https://your-agent-host/api/webhooks/whatsapp` and use the same verification token. Subscribe to messages. Localhost is not publicly reachable by Meta.

**Warning:** A robust production integration should enqueue incoming messages, handle retries, enforce rate limits, and provide a real human inbox. This initial webhook processes synchronously and is not ready for high-volume deployment. Stay within WhatsApp's applicable messaging rules.

## For home-business restaurants

Every home restaurant should have its own `agent_restaurants` record and menu. This demo uses exactly one restaurant configured with `AGENT_RESTAURANT_ID`. For SaaS multi-tenancy, map each verified WhatsApp phone number or email receiving address to its restaurant at the webhook boundary; do not let customers supply arbitrary restaurant IDs. Each business must own or authorize its communication channel and consent practices.

## Still to implement

1. Test case handling and status notifications on a Meta test number. Add retrying for failed notifications.
2. Production-grade webhook queue, retry states, logging and rate limits.
3. Email inbound/outbound adapter (Resend) with verified signatures.
4. Checkout link bridge to SmartDine payment-first ordering, or a home-business order/payment system.
5. Opening-hours enforcement and customer-initiated order cancellation.
6. Agent observability, evaluation, safety tests and opt-in customer data retention policies.

Never expose the Supabase service role key or the Gemini API key in browser code or GitHub.
