# SmartDine AI Agent

A standalone conversational restaurant assistant for **home kitchens, home bakers, cloud kitchens, and small food businesses**. It lives inside the SmartDine repository but runs as its **own Next.js app** on port **3001**. The main SmartDine QR-ordering app runs separately on port **3000** and does not need to be running.

> **Project status:** Development prototype. Gemini chat, cart, checkout (Online Transfer / Cash on Delivery), order saving and receipt handling work locally. WhatsApp is not connected yet. **See [STATUS.md](./STATUS.md) for what is done, what is left and the next steps.**

See [the website setup](../README.md), [chat reliability settings](README.md#reliability-setup) and [response time results](STATUS.md#response-time-check). Use **New chat** to test separate conversations.

## Quick start (Windows PowerShell)

From the SmartDine repository:

```powershell
git switch feature/standalone-ai-agent
cd smartdine-agent
npm install
```

If you do not have `.env.local`, create it from the template:

```powershell
Copy-Item .env.example .env.local
```

Edit `smartdine-agent/.env.local` with your **own** credentials:

```dotenv
GEMINI_API_KEY=<your-private-value>
GEMINI_MODEL=gemini-2.5-flash
SUPABASE_URL=<your-private-value>
SUPABASE_SERVICE_ROLE_KEY=<your-private-value>
AGENT_RESTAURANT_ID=<your-private-value>
```

**Note:** The current `agent.ts` uses the `openai` npm package as a compatibility client pointed at Google's Gemini API. It does **not** use an OpenAI API key. Keep the `openai` package installed. If `.env.example` still contains `OPENAI_API_KEY`, follow the Gemini values above and update the example when convenient.

### Where to get credentials

- **Gemini key:** [Google AI Studio – API keys](https://aistudio.google.com/api-keys). Create a key in a project eligible for the free tier. Free usage has quotas; check current model eligibility and billing status before testing. Do not send live customer personal data to a free-tier model without reviewing the provider's data terms.
- **Supabase URL:** Supabase Dashboard → your project → **Integrations → Data API**. Copy the base URL, removing `/rest/v1/` if copied from the REST endpoint.
- **Supabase secret key:** Supabase Dashboard → **Settings → API Keys → Secret keys**. The server-side key typically starts with `sb_secret_`.
- **Agent restaurant ID:** Supabase SQL Editor:

```sql
SELECT id, name, is_active
FROM public.agent_restaurants;
```

Choose an **active** restaurant row, and set its UUID as `AGENT_RESTAURANT_ID`. Do not use a UUID from the main QR app's `restaurants` table unless you have also created an equivalent agent restaurant record.

### Database setup

Run the files from `001_agent.sql` through [019](sql/019_chat_alerts_and_cancellations.sql) in numeric order in the development Supabase SQL Editor, skipping any already applied. See the [database status](STATUS.md#database-migrations-sql-run-in-supabase-sql-editor-in-order) for details. Configure an agent restaurant and menu before testing. Follow the [restaurant linking instructions](STATUS.md#whatsapp-orders-in-the-smartdine-staff-dashboard) to enable the shared staff workflows.


Check that the restaurant and menu were created:

```sql
SELECT id, name, is_active FROM public.agent_restaurants;
SELECT restaurant_id, name, price, is_available FROM public.agent_menu_items ORDER BY name;
```

### Run

```powershell
npm run typecheck
npm run dev
```

Open **http://localhost:3001** to test the local chat. You do **not** need to run SmartDine on port 3000, or connect WhatsApp/email, for this test. Supabase and Google's API do require internet access.

## Important links

| Destination | URL |
| --- | --- |
| AI Agent local chat | http://localhost:3001 |
| Main SmartDine local app | [Customer menu](http://localhost:3000/) |
| Staff orders and support cases | [Staff dashboard](http://localhost:3000/staff/manager) |
| Agent demo order management | [Agent manager](http://localhost:3001/manager) |
| Supabase Dashboard | https://supabase.com/dashboard |
| Gemini API keys | https://aistudio.google.com/api-keys |
| Gemini model/API reference | https://ai.google.dev/gemini-api/docs |
| SmartDine GitHub repository | https://github.com/AreebAshraf96/smartdine |

## Project structure

```text
smartdine/
├── src/                         # Main QR ordering application
├── README.md                    # Main application setup
└── smartdine-agent/             # Independent home-restaurant agent
    ├── src/
    │   ├── app/                 # Chat page and API/webhook routes
    │   │   └── api/
    │   │       ├── chat/
    │   │       └── webhooks/whatsapp/
    │   ├── components/AgentDemo.tsx
    │   ├── lib/
    │   │   ├── agent.ts         # Gemini client and cart/menu tools
    │   │   ├── db.ts            # Supabase server connection
    │   │   └── whatsapp.ts      # Optional Meta integration
    │   └── types/
    ├── sql/001_agent.sql
    ├── .env.example
    ├── .env.local                # Private; do NOT commit
    └── package.json
```

## Current agent capabilities

- Local browser chat for development (no messaging account needed).
- Restaurant-scoped menu lookup with real prices and stock flags from Supabase.
- Draft cart: add/remove items, review quantities and subtotal.
- Save a cart **on hold** and resume later.
- Conversation history saved in Supabase.
- Open a numbered complaint, refund or handoff case and let staff claim and resolve it in SmartDine.
- English/Urdu/Roman Urdu conversational instructions (quality not yet validated).
- WhatsApp webhook code exists but requires Meta configuration and production hardening.

**Limits** — Live WhatsApp delivery still needs testing. Staff verify transfers and handle refund payments separately from support cases. Voice notes currently receive a request to type the message.

## Check the AI usage controls

After applying SQL 010, open the [local chat](http://localhost:3001/). Try `MENU`, `TRACK ORDER`, and `SUPPORT` in separate test chats. These shortcuts work without a Gemini call. See the [limits and Supabase settings](STATUS.md#ai-usage-controls).

## Example local tests

1. `Hi, what's on the menu?`
2. `Add two chicken biryanis and one fries.`
3. `What's my total?`
4. `Hold my order; I'll return later.`
5. `I'm back, add a cold coffee.`
6. `Remove the fries and show my cart.`
7. `I want to speak to the owner.`

Compare prices and availability with `agent_menu_items`; ensure no draft is presented as a paid order.

## Troubleshooting

- **`crypto.randomUUID()` / unstable value / blocking route:** Ensure `AgentDemo.tsx` creates the browser customer reference in `useEffect`, not during React's initial render.
- **`Invalid supabaseUrl` / `ENOTFOUND`:** Copy the **exact base project URL** from Supabase; verify spelling and remove `/rest/v1/`. Restart the development server after changing `.env.local`.
- **`Restaurant unavailable`:** Verify `AGENT_RESTAURANT_ID`, `agent_restaurants.is_active`, and that your secret key belongs to the same Supabase project.
- **`404` in `client.chat.completions.create`:** Verify Gemini endpoint/model compatibility. Check which models the key lists and test a direct Gemini completion before changing the 900-line agent implementation. Listing a model alone does not prove that chat-completions requests work.
- **`429` from Gemini:** You may have hit free-tier quotas or rate limits. Inspect the HTTP response and model/project limits.
- **Multiple lockfiles warning:** Next.js may select the main app's lockfile as the workspace root. Treat this separately from API errors; configure `turbopack.root` for the agent project if needed.

## Optional messaging integrations (not required locally)

WhatsApp Cloud API requires a Meta app, business number, and verification/signing credentials. The starter's webhook route is `/api/webhooks/whatsapp`. Email integration is **not implemented**. Before real customers use either channel, add authenticated tenant routing, retries, duplicate-event handling, rate limiting, human takeover, consent/data-retention rules, and error monitoring.

## Next development tasks

- Add repeatable tests for multi-turn checkout, retries and support cases.
- Improve natural order editing and handling of custom dish instructions.
- Test case alerts, customer updates and retries on a Meta test number.
- Verify bank transfer and cash-on-delivery flows end to end.
- Add email support and verify the WhatsApp Cloud API integration on a Meta test number.
- Add per-business onboarding, channel mapping, deployment, logging and automated tests.

## Security and privacy

Never commit `.env.local`, Gemini keys or Supabase secret keys. Never use the Supabase secret key in browser code or variables prefixed `NEXT_PUBLIC_`. Check `git status` before pushing. Use **synthetic customer data** while testing the Gemini free tier.
